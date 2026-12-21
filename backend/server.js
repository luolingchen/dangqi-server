'use strict';
/**
 * 入口：node backend/server.js
 * 环境变量见 deploy/.env.example（PORT / DB_PATH / STATIC_DIR / SUPABASE_* / COOKIE_SECURE ...）
 */
const http = require('node:http');
const { loadConfig } = require('./config.js');
const { openDb } = require('./db.js');
const { createApp } = require('./app.js');

function main() {
  const config = loadConfig(process.env);
  const db = openDb(config.dbPath);
  const app = createApp({ db, config });
  const server = http.createServer(app.handler);
  app.mirror.start();
  app.backup.start();

  server.listen(config.port, config.host, () => {
    console.log('[dangqi-server] listening on http://' + config.host + ':' + config.port);
    console.log('[dangqi-server] db=' + config.dbPath + ' static=' + (config.staticDir || '(off)') + ' mirror=' + (config.supabase.enabled ? 'on → ' + config.supabase.url + '/' + config.supabase.bucket : 'off(未配置 SUPABASE_URL/SERVICE_KEY)'));
    console.log('[dangqi-server] backup=' + (config.backup.enabled ? 'on → ' + config.backup.dir + ' every ' + Math.round((config.backup.intervalMs / 3600000) * 100) / 100 + 'h keep ' + config.backup.keep : 'off'));
  });

  let closing = false;
  function shutdown(sig) {
    if (closing) return;
    closing = true;
    console.log('[dangqi-server] ' + sig + ' received, shutting down…');
    app.close();
    server.close(() => { try { db.close(); } catch (e) {} process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) main();
module.exports = { main };
