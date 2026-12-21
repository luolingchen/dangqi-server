'use strict';
/**
 * 自动备份（进程内定时）：
 *  - 每隔 BACKUP_INTERVAL_HOURS（默认 24h）用 VACUUM INTO 生成一致性快照到 BACKUP_DIR（默认 <db目录>/backups）；
 *  - 文件名 dangqi-YYYYMMDD-HHMMSS.db；保留最近 BACKUP_KEEP 份（默认 14），更旧的自动清理；
 *  - 启动时扫描已有备份文件：距上次备份已超过间隔 → 启动 2 秒后立即补一次；
 *  - 状态（lastBackupAt / lastFile / lastError）经 /api/healthz 暴露；失败只记日志，不影响主服务。
 */
const fs = require('node:fs');
const path = require('node:path');

const FILE_RE = /^dangqi-\d{8}-\d{6}(?:-\d+)?\.db$/;

class BackupScheduler {
  constructor(opts) {
    const cfg = opts.config.backup || {};
    this.db = opts.db;
    this.dbPath = opts.dbPath || opts.config.dbPath || '';
    this.enabled = !!cfg.enabled && !!this.db && this.dbPath !== ':memory:';
    this.dir = cfg.dir || path.join(path.dirname(this.dbPath || '.'), 'backups');
    this.intervalMs = Math.max(1000, Number(cfg.intervalMs) || 24 * 3600 * 1000);
    this.keep = Math.max(1, Number(cfg.keep) || 14);
    this.logger = opts.logger || console;
    this.lastBackupAt = 0;
    this.lastFile = null;
    this.lastError = null;
    this._timer = null;
    this._kick = null;
    this._running = false;
  }

  status() {
    return {
      enabled: this.enabled,
      intervalHours: Math.round((this.intervalMs / 3600000) * 100) / 100,
      keep: this.keep,
      lastBackupAt: this.lastBackupAt || null,
      lastFile: this.lastFile || null,
      lastError: this.lastError || null,
    };
  }

  _scanExisting() {
    try {
      const names = fs.readdirSync(this.dir).filter((n) => FILE_RE.test(n));
      let newest = 0, newestName = null;
      for (const n of names) {
        const st = fs.statSync(path.join(this.dir, n));
        if (st.mtimeMs > newest) { newest = st.mtimeMs; newestName = path.join(this.dir, n); }
      }
      if (newest) { this.lastBackupAt = Math.round(newest); this.lastFile = newestName; }
    } catch (e) { /* 目录不存在：还没有任何备份 */ }
  }

  start() {
    if (!this.enabled || this._timer) return;
    this._scanExisting();
    this._timer = setInterval(() => { this._tick(); }, 60 * 1000);
    if (this._timer.unref) this._timer.unref();
    this._kick = setTimeout(() => { this._tick(); }, 2000);
    if (this._kick.unref) this._kick.unref();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    if (this._kick) clearTimeout(this._kick);
    this._timer = null; this._kick = null;
  }

  _tick() {
    if (!this.enabled || this._running) return;
    if (Date.now() - this.lastBackupAt < this.intervalMs) return;
    this.runOnce();
  }

  _newFileName() {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' : '') + n;
    const base = 'dangqi-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    let name = base + '.db';
    let i = 1;
    while (fs.existsSync(path.join(this.dir, name))) { name = base + '-' + i + '.db'; i++; }
    return name;
  }

  _prune() {
    let names;
    try { names = fs.readdirSync(this.dir).filter((n) => FILE_RE.test(n)).sort(); } catch (e) { return; }
    const remove = names.slice(0, Math.max(0, names.length - this.keep));
    for (const n of remove) {
      try { fs.unlinkSync(path.join(this.dir, n)); this.logger.log('[backup] 清理旧备份 ' + n); } catch (e) { this.logger.warn('[backup] 清理旧备份失败 ' + n + '：' + e.message); }
    }
  }

  /** 立即生成一份备份（供定时任务与测试调用），成功返回文件路径，失败返回 null */
  runOnce() {
    if (!this.enabled || this._running) return null;
    if (this.dbPath === ':memory:') return null;
    this._running = true;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const target = path.join(this.dir, this._newFileName());
      this.db.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
      this.lastBackupAt = Date.now();
      this.lastFile = target;
      this.lastError = null;
      this.logger.log('[backup] 已生成备份 ' + target + ' (' + fs.statSync(target).size + ' B)');
      this._prune();
      return target;
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      this.logger.warn('[backup] 备份失败：' + this.lastError);
      return null;
    } finally {
      this._running = false;
    }
  }
}

module.exports = { BackupScheduler };
