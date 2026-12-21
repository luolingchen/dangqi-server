'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { startTestServer } = require('./helpers.js');

const execFileP = promisify(execFile);
const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'backend', 'scripts', 'migrate-supabase.js');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dangqi-migrate-'));

const ev = (id, extra) => Object.assign({ id, date: '2026-12-10', dueDate: '2026-12-10', client: '客户' + id, project: '项目', category: '拍摄', amount: 1000, payments: [], note: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: 100 }, extra || {});
const runScript = (args, env) => execFileP(process.execPath, [SCRIPT].concat(args), { env, encoding: 'utf8', timeout: 15000 });

test('迁移脚本：--file 导入旧版导出 JSON，幂等可重复执行', async () => {
  const dbPath = path.join(tmpDir, 'a.db');
  const S = await startTestServer({ DB_PATH: dbPath });
  try {
    const c = S.client();
    await c.post('/api/auth/register', { email: 'mig@example.com', password: 'secret1' });
    const exportFile = path.join(tmpDir, 'export.json');
    fs.writeFileSync(exportFile, JSON.stringify({ app: 'dangqi-workbench', version: 1, events: [ev('m1'), ev('m2', { updatedAt: 200 })], categories: ['拍摄', '迁移类型'] }));
    const env = Object.assign({}, process.env, { SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '' });
    const out1 = (await runScript(['--email', 'mig@example.com', '--file', exportFile, '--db', dbPath], env)).stdout;
    assert.match(out1, /已合入并生成新 revision/);
    assert.match(out1, /档期 2 条/);
    const snap = await c.get('/api/snapshot');
    assert.deepEqual(snap.data.snapshot.data.events.map((e) => e.id).sort(), ['m1', 'm2']);
    assert.ok(snap.data.snapshot.data.categories.includes('迁移类型'));
    // 幂等：再次执行无变化
    const out2 = (await runScript(['--email', 'mig@example.com', '--file', exportFile, '--db', dbPath], env)).stdout;
    assert.match(out2, /无变化/);
    // 目标账号不存在 → 报错退出
    await assert.rejects(() => runScript(['--email', 'nobody@example.com', '--file', exportFile, '--db', dbPath], env));
  } finally { await S.close(); }
});

test('迁移脚本：--old-uid 从旧 Supabase 拉取 users/<uid>/data.json 并合并', async () => {
  const dbPath = path.join(tmpDir, 'b.db');
  // 假 Supabase：GET /storage/v1/object/dangqi-data/users/<uid>/data.json
  const oldSnapshot = { schemaVersion: 1, updatedAt: 1760000000000, data: { events: [ev('old1'), ev('old2', { updatedAt: 300 })], categories: ['拍摄', '旧类型'], clients: ['旧客户'], projects: ['旧项目'], deletedIds: [], theme: 'light', themeV: 2 } };
  const fake = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/storage/v1/object/dangqi-data/users/old-uid-123/data.json' && req.headers.apikey === 'sk-mig') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(oldSnapshot));
    } else { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"not found"}'); }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const fakeBase = 'http://127.0.0.1:' + fake.address().port;
  const S = await startTestServer({ DB_PATH: dbPath });
  try {
    const c = S.client();
    await c.post('/api/auth/register', { email: 'old@example.com', password: 'secret1' });
    await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('new1')] } });
    const env = Object.assign({}, process.env, { SUPABASE_URL: fakeBase, SUPABASE_SERVICE_KEY: 'sk-mig', SUPABASE_BUCKET: 'dangqi-data' });
    const out = (await runScript(['--email', 'old@example.com', '--old-uid', 'old-uid-123', '--db', dbPath], env)).stdout;
    assert.match(out, /已合入并生成新 revision/);
    const snap = await c.get('/api/snapshot');
    assert.deepEqual(snap.data.snapshot.data.events.map((e) => e.id).sort(), ['new1', 'old1', 'old2']);
    assert.ok(snap.data.snapshot.data.categories.includes('旧类型'));
    assert.ok(snap.data.snapshot.data.categories.includes('拍摄'));
    assert.equal(snap.data.snapshot.data.theme, 'light');
    assert.ok(snap.data.mirror.pending, '迁移后应排队等待镜像回 Supabase');
  } finally { await S.close(); await new Promise((r) => fake.close(r)); }
});
