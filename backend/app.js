'use strict';
/**
 * 档期记录工作台 · 自建后端 HTTP 应用（Node 内置 http + node:sqlite，零第三方依赖）
 *
 * API（除 /api/healthz 外都需要登录会话 Cookie dq_sid；非 GET 请求需带 X-DQ-Client: web 头防 CSRF）：
 *   POST /api/auth/register {email,password}  → 注册并自动登录
 *   POST /api/auth/login    {email,password}  → 登录
 *   POST /api/auth/logout                     → 退出
 *   GET  /api/me                              → 当前用户
 *   GET  /api/snapshot                        → {snapshot:{schemaVersion,revision,updatedAt,data}, mirror}
 *   PUT  /api/snapshot  {schemaVersion,data}  → 服务端事件级 LWW 合并入库，返回权威快照与镜像状态
 *   GET  /api/sync/status                     → Supabase 镜像状态
 *   POST /api/sync/retry                      → 立即重试镜像
 *   GET  /api/export.json                     → 导出旧版兼容的 JSON 备份
 *   GET  /api/healthz                         → 健康检查
 */
const fs = require('node:fs');
const path = require('node:path');
const DQMerge = require('../shared/merge.js');
const { hashPassword, verifyPassword, newToken, sha256, newUserId } = require('./auth.js');
const { Mirror } = require('./mirror.js');
const { BackupScheduler } = require('./backup.js');

const MAX_BODY = 2 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function createApp(options) {
  const db = options.db;
  const config = options.config;
  const logger = options.logger || console;
  const mirror = options.mirror || new Mirror({ db, config, fetchImpl: options.fetchImpl, logger });
  const backup = options.backup || new BackupScheduler({ db, dbPath: config.dbPath, config, logger });
  const staticDir = options.staticDir != null ? options.staticDir : config.staticDir;
  const staticRoot = staticDir ? path.resolve(staticDir) : '';

  // ---------- 小工具 ----------
  function send(res, status, obj, extraHeaders) {
    const body = JSON.stringify(obj);
    res.writeHead(status, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }, extraHeaders || {}));
    res.end(body);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0, over = false;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { over = true; return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (over) { const e = new Error('请求体过大'); e.status = 413; reject(e); return; }
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', reject);
    });
  }
  async function readJson(req) {
    const raw = await readBody(req);
    if (!raw) return {};
    try { return JSON.parse(raw); } catch (e) { const err = new Error('请求体不是合法 JSON'); err.status = 400; throw err; }
  }
  function parseCookies(req) {
    const out = Object.create(null);
    String(req.headers.cookie || '').split(';').forEach((part) => {
      const i = part.indexOf('=');
      if (i < 0) return;
      const k = part.slice(0, i).trim();
      if (!k) return;
      try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { out[k] = part.slice(i + 1).trim(); }
    });
    return out;
  }
  function isSecure(req) {
    const xf = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (xf) return xf === 'https';
    return !!(req.socket && req.socket.encrypted);
  }
  function sessionCookie(req, token, maxAgeSec) {
    const mode = config.cookieSecureMode || 'auto';
    const sec = (mode === 'always' || (mode === 'auto' && isSecure(req))) ? '; Secure' : '';
    return 'dq_sid=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec + sec;
  }
  function clearCookie(req) {
    const mode = config.cookieSecureMode || 'auto';
    const sec = (mode === 'always' || (mode === 'auto' && isSecure(req))) ? '; Secure' : '';
    return 'dq_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + sec;
  }

  // ---------- 账号 / 会话 ----------
  function getSession(req) {
    const token = parseCookies(req)['dq_sid'];
    if (!token) return null;
    const th = sha256(token);
    const row = db.prepare('SELECT s.token_hash, s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(th);
    if (!row) return null;
    if (row.expires_at < Date.now()) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(th); return null; }
    return { userId: row.user_id, email: row.email, tokenHash: row.token_hash };
  }
  function createSession(userId) {
    const token = newToken();
    const now = Date.now();
    db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES(?,?,?,?)').run(sha256(token), userId, now, now + config.sessionTtlMs);
    return { token, maxAgeSec: Math.max(1, Math.floor(config.sessionTtlMs / 1000)) };
  }
  function ensureUserRecords(userId) {
    db.prepare('INSERT OR IGNORE INTO snapshots(user_id, revision, updated_at, data) VALUES(?,?,?,?)').run(userId, 0, 0, JSON.stringify(DQMerge.emptyData()));
    db.prepare('INSERT OR IGNORE INTO mirror(user_id) VALUES(?)').run(userId);
  }

  // ---------- 快照 ----------
  function snapshotResponse(userId) {
    const row = db.prepare('SELECT revision, updated_at, data FROM snapshots WHERE user_id=?').get(userId);
    let data;
    try { data = JSON.parse(row ? row.data : 'null'); } catch (e) { data = null; }
    return {
      schemaVersion: DQMerge.SCHEMA_VERSION,
      revision: row ? row.revision : 0,
      updatedAt: row ? row.updated_at : 0,
      data: data || DQMerge.emptyData(),
    };
  }

  // ---------- 处理器 ----------
  async function handleRegister(req, res) {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!EMAIL_RE.test(email)) return send(res, 400, { error: '邮箱格式不正确' });
    if (password.length < 6) return send(res, 400, { error: '密码至少 6 位' });
    if (password.length > 200) return send(res, 400, { error: '密码过长' });
    const exists = db.prepare('SELECT id FROM users WHERE email=?').get(email);
    if (exists) return send(res, 409, { error: '该邮箱已注册，请直接登录' });
    const id = newUserId();
    try {
      db.prepare('INSERT INTO users(id, email, pwd_hash, created_at) VALUES(?,?,?,?)').run(id, email, hashPassword(password), Date.now());
    } catch (e) {
      return send(res, 409, { error: '该邮箱已注册，请直接登录' });
    }
    ensureUserRecords(id);
    const s = createSession(id);
    return send(res, 200, { ok: true, user: { id, email }, mirror: mirror.status(id) }, { 'Set-Cookie': sessionCookie(req, s.token, s.maxAgeSec) });
  }

  async function handleLogin(req, res) {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = db.prepare('SELECT id, email, pwd_hash FROM users WHERE email=?').get(email);
    if (!user || !verifyPassword(password, user.pwd_hash)) return send(res, 401, { error: '邮箱或密码错误' });
    ensureUserRecords(user.id);
    const s = createSession(user.id);
    return send(res, 200, { ok: true, user: { id: user.id, email: user.email }, mirror: mirror.status(user.id) }, { 'Set-Cookie': sessionCookie(req, s.token, s.maxAgeSec) });
  }

  function handleLogout(req, res, sess) {
    if (sess) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sess.tokenHash);
    return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(req) });
  }

  async function handlePutSnapshot(req, res, sess) {
    const payload = await readJson(req);
    if (!payload || payload.schemaVersion !== DQMerge.SCHEMA_VERSION) {
      return send(res, 409, { error: 'schemaVersion 不兼容（本服务只接受 ' + DQMerge.SCHEMA_VERSION + '）' });
    }
    if (!payload.data || typeof payload.data !== 'object') return send(res, 400, { error: '缺少 data' });
    const userId = sess.userId;
    const row = db.prepare('SELECT revision, updated_at, data FROM snapshots WHERE user_id=?').get(userId);
    let prevData;
    try { prevData = JSON.parse(row.data); } catch (e) { prevData = DQMerge.emptyData(); }
    const prev = DQMerge.normalizeData(prevData);
    const incoming = DQMerge.normalizeData(payload.data);
    const merged = DQMerge.mergeData(prev, incoming);
    const changed = JSON.stringify(prev) !== JSON.stringify(merged.data);
    let revision = row.revision, updatedAt = row.updated_at;
    if (changed) {
      revision = row.revision + 1;
      updatedAt = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE snapshots SET revision=?, updated_at=?, data=? WHERE user_id=?').run(revision, updatedAt, JSON.stringify(merged.data), userId);
        // pending_since：首次进入待同步时记下时间（已有 pending 则保留最早时间），用于「镜像延迟告警」
        db.prepare('UPDATE mirror SET revision=?, next_attempt_at=0, pending_since=COALESCE(pending_since, ?) WHERE user_id=?').run(revision, updatedAt, userId);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      mirror.kick();
    }
    return send(res, 200, {
      ok: true,
      changed,
      snapshot: { schemaVersion: DQMerge.SCHEMA_VERSION, revision, updatedAt, data: merged.data },
      mirror: mirror.status(userId),
    });
  }

  function handleExport(req, res, sess) {
    const snap = snapshotResponse(sess.userId);
    const d = snap.data;
    const body = JSON.stringify({
      app: 'dangqi-workbench', version: 1, exportedAt: new Date().toISOString(),
      categories: d.categories, clients: d.clients, projects: d.projects, events: d.events,
    }, null, 2);
    const day = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="dangqi-export-' + day + '.json"',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  // ---------- 静态文件（可选；生产由 Caddy/nginx 托管，本地开发/测试用） ----------
  function serveStatic(req, res, pathname) {
    if (!staticRoot) return send(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    let rel;
    try { rel = decodeURIComponent(pathname); } catch (e) { return send(res, 400, { error: 'bad path' }); }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.resolve(staticRoot, '.' + rel);
    if (file !== staticRoot && !file.startsWith(staticRoot + path.sep)) return send(res, 403, { error: 'forbidden' });
    let stat;
    try { stat = fs.statSync(file); } catch (e) { stat = null; }
    if (!stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    // index.html 与 sw.js 不缓存（保证 PWA 壳能及时更新），其余静态资源短缓存
    const noCache = ext === '.html' || path.basename(file) === 'sw.js';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  }

  // ---------- 主路由 ----------
  async function handler(req, res) {
    try {
      const u = new URL(req.url, 'http://localhost');
      const pathname = u.pathname;
      const method = req.method || 'GET';

      if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

      if (method !== 'GET' && method !== 'HEAD' && req.headers['x-dq-client'] !== 'web') {
        return send(res, 403, { error: '缺少客户端标识（X-DQ-Client）' });
      }

      if (pathname === '/api/healthz' && method === 'GET') {
        let dbOk = false;
        try { db.prepare('SELECT 1 AS x').get(); dbOk = true; } catch (e) { dbOk = false; }
        return send(res, 200, { ok: dbOk, service: 'dangqi-server', time: Date.now(), mirror: { enabled: !!mirror.cfg.enabled, configured: !!mirror.cfg.enabled, alertAfterMs: mirror.alertAfterMs }, backup: backup.status() });
      }
      if (pathname === '/api/auth/register' && method === 'POST') return await handleRegister(req, res);
      if (pathname === '/api/auth/login' && method === 'POST') return await handleLogin(req, res);

      const sess = getSession(req);
      if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(req, res, sess);

      if (!sess) return send(res, 401, { error: '未登录' });
      const userId = sess.userId;

      if (pathname === '/api/me' && method === 'GET') return send(res, 200, { ok: true, user: { id: userId, email: sess.email } });
      if (pathname === '/api/snapshot' && method === 'GET') {
        return send(res, 200, { ok: true, snapshot: snapshotResponse(userId), mirror: mirror.status(userId) });
      }
      if (pathname === '/api/snapshot' && method === 'PUT') return await handlePutSnapshot(req, res, sess);
      if (pathname === '/api/sync/status' && method === 'GET') return send(res, 200, { ok: true, mirror: mirror.status(userId) });
      if (pathname === '/api/sync/retry' && method === 'POST') {
        db.prepare('UPDATE mirror SET next_attempt_at=0, attempts=0 WHERE user_id=?').run(userId);
        mirror.kick();
        return send(res, 200, { ok: true, mirror: mirror.status(userId) });
      }
      if (pathname === '/api/export.json' && method === 'GET') return handleExport(req, res, sess);

      return send(res, 404, { error: '接口不存在' });
    } catch (e) {
      const status = e && e.status ? e.status : 500;
      if (status >= 500) logger.error('[api] 未处理异常', e);
      if (!res.headersSent) send(res, status, { error: status >= 500 ? '服务器内部错误' : String((e && e.message) || e) });
      else { try { res.end(); } catch (e2) {} }
    }
  }

  return {
    handler,
    mirror,
    backup,
    db,
    close() { mirror.stop(); backup.stop(); },
    // 供测试/脚本直接调用
    _internals: { getSession, snapshotResponse },
  };
}

module.exports = { createApp };
