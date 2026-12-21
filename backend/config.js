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

  return {
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT) || 8080,
    dbPath,
    sessionTtlMs: Number(env.SESSION_TTL_HOURS || 24 * 30) * 3600 * 1000,
    supabase,
    mirrorIntervalMs: Number(env.MIRROR_INTERVAL_MS || 5000),
    staticDir: env.STATIC_DIR || '',
    cookieSecureMode,
  };
}

module.exports = { loadConfig };
