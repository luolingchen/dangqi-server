'use strict';
/**
 * Supabase 镜像（outbox 最终一致）：
 *  - 每次主库快照写入，同一时刻把 mirror.revision 提到新版本号（待镜像）。
 *  - 定时器扫描 revision > synced_revision 且到期的行，把 {schemaVersion:1, updatedAt, data} 以
 *    JSON 上传到 Supabase Storage：<prefix>/<userId>/data.json（默认 users/<uid>/data.json，与旧版格式一致）。
 *  - 失败按指数退避重试（2s 起，封顶 5 分钟），last_error/attempts 落库，供 /api/sync/status 查询。
 *  - 未配置 SUPABASE_URL / SUPABASE_SERVICE_KEY 时整体禁用（主库保存不受影响，行保持 pending）。
 */
function mirrorObjectPath(cfg, userId) {
  const prefix = cfg.prefix || 'users';
  return prefix + '/' + userId + '/data.json';
}

function buildObjectUrl(cfg, userId) {
  const segs = mirrorObjectPath(cfg, userId).split('/').map(encodeURIComponent).join('/');
  return cfg.url + '/storage/v1/object/' + encodeURIComponent(cfg.bucket) + '/' + segs;
}

class Mirror {
  constructor(opts) {
    this.db = opts.db;
    this.cfg = opts.config.supabase;
    this.intervalMs = opts.config.mirrorIntervalMs || 5000;
    this.fetch = opts.fetchImpl || ((...a) => globalThis.fetch(...a));
    this.logger = opts.logger || console;
    this.alertAfterMs = Math.max(0, Number(opts.config.mirrorAlertMinutes || 5) * 60000);
    this._timer = null;
    this._running = false;
    this._again = false;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => { this.tick().catch(() => {}); }, this.intervalMs);
    if (this._timer.unref) this._timer.unref();
    // 启动即补跑一次（处理上次进程退出时遗留的 pending）
    this.kick();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  /** 尽快跑一轮（不阻塞调用方） */
  kick() {
    const self = this;
    setImmediate(() => {
      if (self._running) { self._again = true; return; }
      self.tick().catch(() => {});
    });
  }

  status(userId) {
    const enabled = !!this.cfg.enabled;
    const alertAfterMs = this.alertAfterMs;
    const row = this.db.prepare('SELECT * FROM mirror WHERE user_id=?').get(userId);
    if (!row) {
      return { enabled, configured: enabled, revision: 0, syncedRevision: 0, pending: false, attempts: 0, lastError: null, lastSyncedAt: null, pendingSince: null, pendingMs: 0, alertAfterMs, delayed: false };
    }
    const pending = row.revision > row.synced_revision;
    let pendingSince = null;
    if (pending) {
      pendingSince = row.pending_since || null;
      if (!pendingSince) {
        // 旧库升级上来的 pending 行没有 pending_since：退回用快照最后写入时间估算
        const snap = this.db.prepare('SELECT updated_at FROM snapshots WHERE user_id=?').get(userId);
        pendingSince = (snap && snap.updated_at) || null;
      }
    }
    const pendingMs = pending && pendingSince ? Math.max(0, Date.now() - pendingSince) : 0;
    const delayed = !!(pending && enabled && pendingSince && pendingMs >= alertAfterMs);
    return {
      enabled,
      configured: enabled,
      revision: row.revision,
      syncedRevision: row.synced_revision,
      pending,
      attempts: row.attempts,
      lastError: row.last_error || null,
      lastSyncedAt: row.last_synced_at || null,
      pendingSince,
      pendingMs,
      alertAfterMs,
      delayed,
    };
  }

  async tick() {
    if (!this.cfg.enabled || this._running) return;
    this._running = true;
    try {
      const now = Date.now();
      const rows = this.db.prepare(
        'SELECT user_id FROM mirror WHERE revision > synced_revision AND next_attempt_at <= ? ORDER BY next_attempt_at ASC LIMIT 20'
      ).all(now);
      for (const row of rows) await this.pushRow(row.user_id);
    } finally {
      this._running = false;
      if (this._again) { this._again = false; this.kick(); }
    }
  }

  async pushRow(userId) {
    const snap = this.db.prepare('SELECT revision, updated_at, data FROM snapshots WHERE user_id=?').get(userId);
    const m = this.db.prepare('SELECT revision, synced_revision, attempts FROM mirror WHERE user_id=?').get(userId);
    if (!snap || !m || m.revision <= m.synced_revision) return true;
    const targetRev = snap.revision;
    const payload = { schemaVersion: 1, updatedAt: snap.updated_at, data: JSON.parse(snap.data) };
    const url = buildObjectUrl(this.cfg, userId);
    const now = Date.now();
    try {
      const res = await this.fetch(url, {
        method: 'POST',
        headers: {
          'apikey': this.cfg.serviceKey,
          'Authorization': 'Bearer ' + this.cfg.serviceKey,
          'Content-Type': 'application/json',
          'cache-control': 'no-cache',
          'x-upsert': 'true',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error('HTTP ' + res.status + ' ' + String(t).replace(/\s+/g, ' ').slice(0, 200));
      }
      this.db.prepare(
        'UPDATE mirror SET synced_revision=?, attempts=0, last_error=NULL, last_attempt_at=?, last_synced_at=?, next_attempt_at=0, pending_since=NULL WHERE user_id=?'
      ).run(targetRev, now, now, userId);
      this.logger.log('[mirror] 已同步 userId=' + userId + ' revision=' + targetRev + ' → ' + this.cfg.bucket + '/' + mirrorObjectPath(this.cfg, userId));
      return true;
    } catch (e) {
      const attempts = (m.attempts || 0) + 1;
      const backoff = Math.min(5 * 60 * 1000, 1000 * Math.pow(2, Math.min(attempts, 8)));
      const msg = String((e && e.message) || e).slice(0, 300);
      this.db.prepare(
        'UPDATE mirror SET attempts=?, last_error=?, last_attempt_at=?, next_attempt_at=? WHERE user_id=?'
      ).run(attempts, msg, now, now + backoff, userId);
      this.logger.warn('[mirror] 上传失败 userId=' + userId + ' attempts=' + attempts + ' ' + msg);
      return false;
    }
  }
}

module.exports = { Mirror, mirrorObjectPath, buildObjectUrl };
