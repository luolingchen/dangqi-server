'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers.js');

let S;
test.before(async () => { S = await startTestServer({}); });
test.after(async () => { await S.close(); });

const ev = (id, extra) => Object.assign({ id, date: '2026-12-10', dueDate: '2026-12-10', client: '客户' + id, project: '项目', category: '拍摄', amount: 1000, payments: [], note: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: 100 }, extra || {});

test('健康检查', async () => {
  const c = S.client();
  const r = await c.get('/api/healthz');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.mirror.enabled, false);
});

test('注册校验：邮箱格式 / 密码长度', async () => {
  const c = S.client();
  assert.equal((await c.post('/api/auth/register', { email: 'bad', password: '123456' })).status, 400);
  assert.equal((await c.post('/api/auth/register', { email: 'a@b.com', password: '123' })).status, 400);
});

test('注册即登录（下发 HttpOnly SameSite=Lax Cookie），重复注册 409', async () => {
  const c = S.client();
  const r = await c.post('/api/auth/register', { email: 'Alice@Example.com', password: 'secret1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, 'alice@example.com');
  assert.deepEqual(Object.keys(r.data.user).sort(), ['email', 'id']);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /dq_sid=/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Lax/);
  const me = await c.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, 'alice@example.com');
  const dup = await S.client().post('/api/auth/register', { email: 'alice@example.com', password: 'secret1' });
  assert.equal(dup.status, 409);
});

test('未登录访问受保护接口 401；不存在用户/错密码 401', async () => {
  const anon = S.client();
  assert.equal((await anon.get('/api/me')).status, 401);
  assert.equal((await anon.get('/api/snapshot')).status, 401);
  assert.equal((await anon.put('/api/snapshot', { schemaVersion: 1, data: {} })).status, 401);
  assert.equal((await anon.post('/api/auth/login', { email: 'nobody@example.com', password: 'secret1' })).status, 401);
  await anon.post('/api/auth/register', { email: 'bob@example.com', password: 'secret1' });
  const wrong = await S.client().post('/api/auth/login', { email: 'bob@example.com', password: 'wrong-pass' });
  assert.equal(wrong.status, 401);
});

test('CSRF 防御：非 GET 的 /api 请求缺少 X-DQ-Client 头 → 403', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'csrf@example.com', password: 'secret1' });
  const r = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [] } }, { noClientHeader: true });
  assert.equal(r.status, 403);
});

test('PUT 合并：新账号首次推送、两端各推各的不丢失、revision 递增', async () => {
  const a = S.client();
  await a.post('/api/auth/register', { email: 'merge@example.com', password: 'secret1' });
  const p1 = await a.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('a', { updatedAt: 100 })] } });
  assert.equal(p1.status, 200);
  assert.equal(p1.data.changed, true);
  assert.equal(p1.data.snapshot.revision, 1);
  assert.deepEqual(p1.data.snapshot.data.events.map((e) => e.id), ['a']);
  // 设备 B 登录后只带自己的 b 推上来 → 服务端合并保留 a
  const b = S.client();
  await b.post('/api/auth/login', { email: 'merge@example.com', password: 'secret1' });
  const pull = await b.get('/api/snapshot');
  assert.deepEqual(pull.data.snapshot.data.events.map((e) => e.id), ['a']);
  const p2 = await b.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('b', { updatedAt: 100 })] } });
  assert.equal(p2.data.snapshot.revision, 2);
  assert.deepEqual(p2.data.snapshot.data.events.map((e) => e.id).sort(), ['a', 'b']);
  // 幂等：同样内容再推 → changed=false，不涨 revision
  const p3 = await b.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('b', { updatedAt: 100 })] } });
  assert.equal(p3.data.changed, false);
  assert.equal(p3.data.snapshot.revision, 2);
});

test('PUT 合并：updatedAt 较大者胜；tombstone 跨端生效且旧端推回不复活', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'lww@example.com', password: 'secret1' });
  await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('x', { amount: 100, updatedAt: 100 })] } });
  const upd = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('x', { amount: 999, updatedAt: 200 })] } });
  assert.equal(upd.data.snapshot.data.events[0].amount, 999);
  // 旧值（updatedAt 更小）不能覆盖新值
  const old = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('x', { amount: 1, updatedAt: 150 })] } });
  assert.equal(old.data.snapshot.data.events[0].amount, 999);
  // 删除
  const del = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [], deletedIds: [{ id: 'x', deletedAt: 300 }] } });
  assert.equal(del.data.snapshot.data.events.length, 0);
  assert.deepEqual(del.data.snapshot.data.deletedIds, [{ id: 'x', deletedAt: 300 }]);
  // 旧端再次推回 x（即使 updatedAt 更大）
  const stale = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('x', { amount: 100, updatedAt: 9999 })] } });
  assert.equal(stale.data.snapshot.data.events.length, 0);
});

test('配置类 LWW 经 HTTP：删除不复活、重加复活、旧结构快照兼容', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'cfg@example.com', password: 'secret1' });
  const now = Date.now();
  await c.put('/api/snapshot', { schemaVersion: 1, data: { categories: ['拍摄', '临时'], cfgMeta: { categories: { added: { '拍摄': 1, '临时': now }, deleted: {} } } } });
  // 另一端删除「临时」
  const del = await c.put('/api/snapshot', { schemaVersion: 1, data: { categories: ['拍摄', '临时'], cfgMeta: { categories: { added: { '拍摄': 1, '临时': now }, deleted: { '临时': now + 10 } } } } });
  assert.deepEqual(del.data.snapshot.data.categories, ['拍摄']);
  // 旧端（无 cfgMeta，列表含「临时」）再推 → 仍被 tombstone 压住
  const legacy = await c.put('/api/snapshot', { schemaVersion: 1, data: { categories: ['拍摄', '临时'], clients: ['老客户'] } });
  assert.deepEqual(legacy.data.snapshot.data.categories, ['拍摄']);
  assert.deepEqual(legacy.data.snapshot.data.clients, ['老客户']);
  // 重新添加「临时」（更新的 added）→ 复活
  const re = await c.put('/api/snapshot', { schemaVersion: 1, data: { categories: ['临时'], cfgMeta: { categories: { added: { '临时': now + 100000 }, deleted: {} } } } });
  assert.ok(re.data.snapshot.data.categories.includes('临时'));
});

test('schemaVersion 不兼容 → 409；缺 data → 400', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'ver@example.com', password: 'secret1' });
  assert.equal((await c.put('/api/snapshot', { schemaVersion: 2, data: { events: [] } })).status, 409);
  assert.equal((await c.put('/api/snapshot', { schemaVersion: 1 })).status, 400);
});

test('用户隔离：B 读不到也改不到 A 的数据', async () => {
  const a = S.client(); await a.post('/api/auth/register', { email: 'iso-a@example.com', password: 'secret1' });
  const b = S.client(); await b.post('/api/auth/register', { email: 'iso-b@example.com', password: 'secret1' });
  await a.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('secret-a')] } });
  const sb = await b.get('/api/snapshot');
  assert.equal(sb.data.snapshot.data.events.length, 0);
  await b.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('b-own')] } });
  const sa = await a.get('/api/snapshot');
  assert.deepEqual(sa.data.snapshot.data.events.map((e) => e.id), ['secret-a']);
});

test('并发推送 10 个不同事件不丢数据', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'conc@example.com', password: 'secret1' });
  await Promise.all(Array.from({ length: 10 }, (_, i) => c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('c' + i, { updatedAt: 100 + i })] } })));
  const final = await c.get('/api/snapshot');
  assert.equal(final.data.snapshot.data.events.length, 10);
});

test('退出登录后 Cookie 失效；旧密码登录仍然可用', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'out@example.com', password: 'secret1' });
  const oldCookie = c.getCookie();
  const out = await c.post('/api/auth/logout', {});
  assert.equal(out.status, 200);
  c.setCookie(oldCookie);                 // 即使旧 Cookie 被重放，也已从服务端删除
  assert.equal((await c.get('/api/me')).status, 401);
  const c2 = S.client();
  assert.equal((await c2.post('/api/auth/login', { email: 'out@example.com', password: 'secret1' })).status, 200);
  assert.equal((await c2.get('/api/me')).status, 200);
});

test('导出 JSON 与旧版导入格式兼容', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'exp@example.com', password: 'secret1' });
  await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('e1')], categories: ['拍摄'] } });
  const r = await c.get('/api/export.json');
  assert.equal(r.status, 200);
  assert.match(String(r.headers.get('content-disposition')), /attachment/);
  assert.equal(r.data.app, 'dangqi-workbench');
  assert.equal(r.data.events.length, 1);
  assert.deepEqual(r.data.categories, ['拍摄']);
});

test('回收站与恢复记录随快照持久化并跨端返回（trash / restoredIds）', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'trash@example.com', password: 'secret1' });
  // 删除进回收站：deletedIds + trash 一起推
  const p1 = await c.put('/api/snapshot', { schemaVersion: 1, data: { deletedIds: [{ id: 'x', deletedAt: 100 }], trash: [{ id: 'x', client: '甲客户', project: '旧单', date: '2026-12-01', amount: 500, deletedAt: 100 }] } });
  assert.equal(p1.data.snapshot.data.trash.length, 1);
  assert.equal(p1.data.snapshot.data.trash[0].client, '甲客户');
  const g1 = await c.get('/api/snapshot');
  assert.equal(g1.data.snapshot.data.trash.length, 1);
  // 另一端恢复：events 放回 x、trash 清空、restoredIds 写恢复时间（tombstone 保留）
  const p2 = await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('x', { updatedAt: 500, client: '甲客户' })], trash: [], restoredIds: [{ id: 'x', restoredAt: 500 }] } });
  const d2 = p2.data.snapshot.data;
  assert.deepEqual(d2.events.map((e) => e.id), ['x']);
  assert.equal(d2.trash.length, 0);
  assert.deepEqual(d2.restoredIds, [{ id: 'x', restoredAt: 500 }]);
  assert.ok(d2.deletedIds.some((d) => d.id === 'x'), '旧 tombstone 保留，供以后再次删除时推新');
  // 旧端再推回「x 在回收站里」的旧状态 → 不会把已恢复的 x 重新删掉
  const p3 = await c.put('/api/snapshot', { schemaVersion: 1, data: { deletedIds: [{ id: 'x', deletedAt: 100 }], trash: [{ id: 'x', client: '甲客户', deletedAt: 100 }] } });
  assert.deepEqual(p3.data.snapshot.data.events.map((e) => e.id), ['x']);
  assert.equal(p3.data.snapshot.data.trash.length, 0);
});

test('sync/status：未配置 Supabase 时 enabled=false，写入后 pending=true 且不报错', async () => {
  const c = S.client();
  await c.post('/api/auth/register', { email: 'st@example.com', password: 'secret1' });
  await c.put('/api/snapshot', { schemaVersion: 1, data: { events: [ev('s1')] } });
  const st = await c.get('/api/sync/status');
  assert.equal(st.status, 200);
  assert.equal(st.data.mirror.enabled, false);
  assert.equal(st.data.mirror.pending, true);
  assert.equal(st.data.mirror.revision, 1);
  assert.equal(st.data.mirror.syncedRevision, 0);
  const retry = await c.post('/api/sync/retry', {});
  assert.equal(retry.status, 200);
});
