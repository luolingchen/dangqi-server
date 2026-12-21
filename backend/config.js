'use strict';
/**
 * 配置加载：全部来自环境变量（见 deploy/.env.example）。
 * 不依赖任何第三方库。
 */
const path = require('node:path');

function loadConfig(env) {
  env = env || process.env;
  const dbPath = env.DB_PATH || path.join(__dirname, '..', 'data', 'dangqi.db');
  const supabase = {
    url: String(env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    serviceKey: String(env.SUPABASE_SERVICE_KEY || '').trim(),
    bucket: String(env.SUPABASE_BUCKET || 'dangqi-data').trim(),
    prefix: String(env.SUPABASE_PREFIX || 'users').trim().replace(/^\/+|\/+$/g, ''),
  };
  supabase.enabled = !!(supabase.url && supabase.serviceKey);

  let cookieSecureMode = 'auto';
  if (env.COOKIE_SECURE !== undefined && env.COOKIE_SECURE !== '') {
    const v = String(env.COOKIE_SECURE).toLowerCase();
    cookieSecureMode = (v === '1' || v === 'true' || v === 'always') ? 'always'
      : (v === '0' || v === 'false' || v === 'never') ? 'never' : 'auto';
  }

  // 自动备份：BACKUP_INTERVAL_HOURS=0 关闭；:memory: 库自动不启用
  const backupHours = env.BACKUP_INTERVAL_HOURS === undefined || env.BACKUP_INTERVAL_HOURS === ''
    ? 24 : Number(env.BACKUP_INTERVAL_HOURS);
  const backup = {
    enabled: backupHours > 0 && dbPath !== ':memory:',
    intervalMs: Math.max(0, backupHours) * 3600 * 1000,
    dir: env.BACKUP_DIR || path.join(path.dirname(dbPath), 'backups'),
    keep: Number(env.BACKUP_KEEP || 14),
  };

  // Supabase 镜像延迟告警阈值（分钟）：pending 超过该时长 → mirror.delayed = true，前端红字提示
  const alertRaw = env.MIRROR_ALERT_MINUTES === undefined || env.MIRROR_ALERT_MINUTES === '' ? 5 : Number(env.MIRROR_ALERT_MINUTES);
  const mirrorAlertMinutes = Number.isFinite(alertRaw) && alertRaw > 0 ? alertRaw : 5;

  return {
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT) || 8080,
    dbPath,
    sessionTtlMs: Number(env.SESSION_TTL_HOURS || 24 * 30) * 3600 * 1000,
    supabase,
    mirrorIntervalMs: Number(env.MIRROR_INTERVAL_MS || 5000),
    mirrorAlertMinutes,
    backup,
    staticDir: env.STATIC_DIR || '',
    cookieSecureMode,
  };
}

module.exports = { loadConfig };
