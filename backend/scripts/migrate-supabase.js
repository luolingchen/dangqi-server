#!/usr/bin/env node
'use strict';
/**
 * 把旧版数据迁移进自建服务器数据库（幂等：走共享合并内核，重复执行不会丢/重复）。
 *
 * 用法：
 *   # 1) 从旧 Supabase Storage 直拉（需要 SUPABASE_URL + SUPABASE_SERVICE_KEY）
 *   node backend/scripts/migrate-supabase.js --email new@example.com --old-uid <旧 Supabase user uid>
 *
 *   # 2) 从导出文件导入（旧页面「导出 JSON」或 Supabase 下载的 users/<uid>/data.json 均可）
 *   node backend/scripts/migrate-supabase.js --email new@example.com --file ./data.json
 *
 * 环境变量：DB_PATH（默认 data/dangqi.db）、SUPABASE_URL、SUPABASE_SERVICE_KEY、SUPABASE_BUCKET（默认 dangqi-data）
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../config.js');
const { openDb } = require('../db.js');
const DQMerge = require('../../shared/merge.js');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = (i + 1 < argv.length && !argv[i + 1].startsWith('--')) ? argv[++i] : 'true';
      out[k] = v;
    }
  }
  return out;
}

async function fetchFromSupabase(cfg, oldUid) {
  if (!cfg.supabase.enabled) throw new Error('未配置 SUPABASE_URL / SUPABASE_SERVICE_KEY，无法直拉；可改用 --file 导入');
  const p = ['users', oldUid, 'data.json'].map(encodeURIComponent).join('/');
  const url = cfg.supabase.url + '/storage/v1/object/' + encodeURIComponent(cfg.supabase.bucket) + '/' + p;
  const res = await fetch(url, { headers: { apikey: cfg.supabase.serviceKey, Authorization: 'Bearer ' + cfg.supabase.serviceKey } });
  const text = await res.text();
  if (!res.ok) throw new Error('下载旧数据失败 HTTP ' + res.status + '：' + text.slice(0, 200));
  return JSON.parse(text);
}

function extractData(parsed) {
  if (!parsed || typeof parsed !== 'object') throw new Error('数据格式不正确');
  // 新快照结构 {schemaVersion, data:{...}}；旧导出结构 {events, categories...}；裸事件数组
  if (parsed.data && typeof parsed.data === 'object') return parsed.data;
  if (Array.isArray(parsed.events)) return parsed;
  throw new Error('未找到档期数据（既没有 data.events 也没有 events）');
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(process.env);
  if (args.db) config.dbPath = args.db;
  if (!args.email) { console.error('缺少 --email <自建账号邮箱>'); process.exit(2); }
  if (!args['old-uid'] && !args.file) { console.error('需要 --old-uid <旧 Supabase uid> 或 --file <JSON 文件>'); process.exit(2); }

  const raw = args.file ? JSON.parse(fs.readFileSync(path.resolve(args.file), 'utf8')) : await fetchFromSupabase(config, args['old-uid']);
  const remoteData = extractData(raw);

  const db = openDb(config.dbPath);
  const email = String(args.email).trim().toLowerCase();
  const user = db.prepare('SELECT id, email FROM users WHERE email=?').get(email);
  if (!user) { console.error('目标账号不存在：' + email + '（请先在网页上注册该账号）'); db.close(); process.exit(2); }

  const row = db.prepare('SELECT revision, updated_at, data FROM snapshots WHERE user_id=?').get(user.id);
  let prev;
  try { prev = JSON.parse(row.data); } catch (e) { prev = DQMerge.emptyData(); }
  const prevN = DQMerge.normalizeData(prev);
  const merged = DQMerge.mergeData(prevN, remoteData);
  const changed = JSON.stringify(prevN) !== JSON.stringify(merged.data);
  if (changed) {
    const revision = row.revision + 1;
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE snapshots SET revision=?, updated_at=?, data=? WHERE user_id=?').run(revision, now, JSON.stringify(merged.data), user.id);
      db.prepare('UPDATE mirror SET revision=?, next_attempt_at=0 WHERE user_id=?').run(revision, user.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const d = merged.data;
  console.log('[migrate] 目标账号：' + user.email + '（' + user.id + '）');
  console.log('[migrate] ' + (changed ? '已合入并生成新 revision' : '目标库已包含该数据，无变化'));
  console.log('[migrate] 档期 ' + d.events.length + ' 条 · 类型 ' + d.categories.length + ' · 客户 ' + d.clients.length + ' · 项目 ' + d.projects.length + ' · 删除标记 ' + d.deletedIds.length);
  console.log('[migrate] 下次服务轮询时会把合并结果镜像回 Supabase（' + config.supabase.bucket + '/users/' + user.id + '/data.json）');
  db.close();
})().catch((e) => { console.error('[migrate] 失败：' + (e && e.message ? e.message : e)); process.exit(1); });
