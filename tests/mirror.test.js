'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startTestServer, waitFor } = require('./helpers.js');

/** 本地假 Supabase Storage：只实现 PUT/upsert 对象上传（POST /storage/v1/object/<bucket>/<path>） */
async function startFakeSupabase(expectKey) {
  const state = { objects: new Map(), requests: [], failNext: 0, failStatus: 500, expectKey };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const m = req.url.match(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/);
      if (state.failNext > 0) {
        state.failNext--;
        res.writeHead(state.failStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ statusCode: String(state.failStatus), error: 'Internal', message: 'simulated failure' }));
        return;
      }
      if (m && req.method === 'POST') {
        if (req.headers.apikey !== state.expectKey || req.headers.authorization !== 'Bearer ' + state.expectKey) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end('{"error":"unauthorized"}');
          return;
        }
        const bucket = decodeURIComponent(m[1]);
        const objPath = m[2].split('/').map(decodeURIComponent).join('/');
        state.objects.set(bucket + '/' + objPath, JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ Key: bucket + '/' + objPath, Id: 'obj-id' }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"not found"}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  state.base = 'http://127.0.0.1:' + server.address().port;
  state.close = () => new Promise((r) => server.close(r));
  return state;
}

const ev = (id, extra) => Object.assign({ id, date: '2026-12-10', dueDate: '2026-12-10', client: '客户' + id, project: '项目', category: '拍摄', amount: 1000, payments: [], note: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: 100 }, extra || {});

test('镜像开启：写入后上传到 Supabase Storage（同旧版结构 users/<uid>/data.json）', async () => {
  const fake = await startFakeSupabase('sk-test');
  const S = await startTestServer({ SUPABASE_URL: fake.base, SUPABASE_SERVICE_KEY: 'sk-test', SUPABASE_BUCKET: 'dangqi-data', SUPABASE_PREFIX: 'users' });
  try {
    const c = S.client();
    const reg = await c.post('/api/auth/register', { email: 'm@example.com', password: 'secret1' });
    const uid = reg.data.user.id;
    const put = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e1')], categories: ['拍摄'] } });
    assert.equal(put.data.mirror.enabled, true);
    assert.equal(put.data.mirror.pending, true);

    const ok = await waitFor(async () => {
      const st = await c.get('/api/sync/status');
      return st.data.mirror.pending === false && st.data.mirror.syncedRevision === 1;
    }, 4000);
    assert.ok(ok, '镜像应在轮询后完成');
    const obj = fake.objects.get('dangqi-data/users/' + uid + '/data.json');
    assert.ok(obj, '应上传到 users/<uid>/data.json');
    assert.equal(obj.schemaVersion, 1);
    assert.equal(typeof obj.updatedAt, 'number');
    assert.deepEqual(obj.data.events.map((e) => e.id), ['e1']);
    assert.deepEqual(obj.data.categories, ['拍摄']);
    const last = fake.requests[fake.requests.length - 1];
    assert.equal(last.headers['x-upsert'], 'true');
    assert.equal(last.headers['content-type'], 'application/json');
    const st = await c.get('/api/sync/status');
    assert.equal(st.data.mirror.lastError, null);
    assert.ok(st.data.mirror.lastSyncedAt > 0);
  } finally { await S.close(); await fake.close(); }
});

test('镜像失败退避重试 → 手动 retry 成功；失败期间主库保存不受影响', async () => {
  const fake = await startFakeSupabase('sk-test');
  fake.failNext = 5;
  const S = await startTestServer({ SUPABASE_URL: fake.base, SUPABASE_SERVICE_KEY: 'sk-test', MIRROR_INTERVAL_MS: '20' });
  try {
    const c = S.client();
    const reg = await c.post('/api/auth/register', { email: 'retry@example.com', password: 'secret1' });
    const uid = reg.data.user.id;
    const put = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e1')] } });
    assert.equal(put.status, 200);                 // 主库保存成功
    assert.equal(put.data.changed, true);

    const failed = await waitFor(async () => {
      const st = await c.get('/api/sync/status');
      return st.data.mirror.attempts >= 1 && st.data.mirror.pending && st.data.mirror.lastError;
    }, 3000);
    assert.ok(failed, '应记录一次失败');
    const st1 = await c.get('/api/sync/status');
    assert.equal(st1.data.mirror.pending, true);
    assert.match(st1.data.mirror.lastError, /HTTP 500/);
    assert.equal(fake.objects.size, 0);

    // 失败期间继续保存：主库 revision 继续递增
    const put2 = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e2', { updatedAt: 200 })] } });
    assert.equal(put2.data.snapshot.revision, 2);

    fake.failNext = 0;
    const retry = await c.post('/api/sync/retry', {});
    assert.equal(retry.status, 200);
    const ok = await waitFor(async () => {
      const st = await c.get('/api/sync/status');
      return st.data.mirror.pending === false && st.data.mirror.syncedRevision === 2;
    }, 4000);
    assert.ok(ok, '重试后应同步到最新 revision');
    const obj = fake.objects.get('dangqi-data/users/' + uid + '/data.json');
    assert.deepEqual(obj.data.events.map((e) => e.id).sort(), ['e1', 'e2']);
    const st2 = await c.get('/api/sync/status');
    assert.equal(st2.data.mirror.attempts, 0);
    assert.equal(st2.data.mirror.lastError, null);
  } finally { await S.close(); await fake.close(); }
});

test('镜像延迟告警：pending 超过阈值 → delayed=true（带 pendingSince/alertAfterMs/pendingMs）；同步成功后清除', async () => {
  const fake = await startFakeSupabase('sk-test');
  fake.failNext = 100;
  const S = await startTestServer({ SUPABASE_URL: fake.base, SUPABASE_SERVICE_KEY: 'sk-test', MIRROR_INTERVAL_MS: '20', MIRROR_ALERT_MINUTES: '0.005' }); // 0.005 分钟 = 300ms
  try {
    const c = S.client();
    await c.post('/api/auth/register', { email: 'delay@example.com', password: 'secret1' });
    const put = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e1')] } });
    assert.equal(put.data.mirror.delayed, false);
    assert.ok(put.data.mirror.pendingSince > 0, '写入后应记录 pendingSince');
    assert.equal(put.data.mirror.alertAfterMs, 300);

    const delayed = await waitFor(async () => {
      const st = await c.get('/api/sync/status');
      return st.data.mirror.delayed === true && st.data.mirror.pending === true && st.data.mirror.lastError;
    }, 3000);
    assert.ok(delayed, '超过阈值应标记 delayed');
    const st = await c.get('/api/sync/status');
    assert.ok(st.data.mirror.pendingMs >= 300);
    assert.equal(typeof st.data.mirror.pendingSince, 'number');

    fake.failNext = 0;
    await c.post('/api/sync/retry', {});
    const ok = await waitFor(async () => {
      const s = await c.get('/api/sync/status');
      return s.data.mirror.pending === false && s.data.mirror.delayed === false;
    }, 4000);
    assert.ok(ok, '同步成功后 pending/delayed 应清零');
    const st2 = await c.get('/api/sync/status');
    assert.equal(st2.data.mirror.pendingSince, null);
    assert.equal(st2.data.mirror.pendingMs, 0);
  } finally { await S.close(); await fake.close(); }
});

test('Supabase 凭据错误（401）→ 记为失败并保留错误信息', async () => {
  const fake = await startFakeSupabase('right-key');
  const S = await startTestServer({ SUPABASE_URL: fake.base, SUPABASE_SERVICE_KEY: 'wrong-key', MIRROR_INTERVAL_MS: '20' });
  try {
    const c = S.client();
    await c.post('/api/auth/register', { email: 'badauth@example.com', password: 'secret1' });
    await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e1')] } });
    const failed = await waitFor(async () => {
      const st = await c.get('/api/sync/status');
      return st.data.mirror.lastError && /HTTP 401/.test(st.data.mirror.lastError);
    }, 3000);
    assert.ok(failed, '应记录 HTTP 401');
    assert.equal(fake.objects.size, 0);
  } finally { await S.close(); await fake.close(); }
});
