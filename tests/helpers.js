'use strict';
const http = require('node:http');
const { loadConfig } = require('../backend/config.js');
const { openDb } = require('../backend/db.js');
const { createApp } = require('../backend/app.js');

const quietLogger = { log() {}, warn() {}, error() {} };

async function startTestServer(env, opts) {
  env = env || {}; opts = opts || {};
  const config = loadConfig(Object.assign({ DB_PATH: ':memory:', MIRROR_INTERVAL_MS: '30' }, env));
  const db = openDb(config.dbPath);
  const app = createApp({
    db, config,
    staticDir: opts.staticDir != null ? opts.staticDir : '',
    fetchImpl: opts.fetchImpl,
    logger: quietLogger,
  });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;

  // 极简 cookie jar 客户端（模拟浏览器同源 fetch）
  function client() {
    let cookie = '';
    async function call(method, p, body, o) {
      o = o || {};
      const headers = Object.assign({}, o.headers || {});
      if (cookie) headers['Cookie'] = cookie;
      if (method !== 'GET' && !('X-DQ-Client' in headers) && !o.noClientHeader) headers['X-DQ-Client'] = 'web';
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie');
      if (sc) {
        const m = sc.match(/dq_sid=([^;]*)/);
        if (m) cookie = m[1] ? 'dq_sid=' + m[1] : '';
      }
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('json') ? await res.json() : await res.text();
      return { status: res.status, data, headers: res.headers };
    }
    return {
      get: (p, o) => call('GET', p, undefined, o),
      post: (p, b, o) => call('POST', p, b, o),
      put: (p, b, o) => call('PUT', p, b, o),
      call, getCookie: () => cookie, setCookie: (c) => { cookie = c; },
    };
  }

  return {
    base, port, server, db, app, client,
    close: async () => { app.close(); await new Promise((r) => server.close(r)); try { db.close(); } catch (e) {} },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, stepMs) {
  timeoutMs = timeoutMs || 3000; stepMs = stepMs || 25;
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
}

module.exports = { startTestServer, sleep, waitFor };
