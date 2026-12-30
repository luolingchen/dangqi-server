'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../shared/merge.js');

function baseData(extra) {
  return Object.assign({ events: [], categories: [], clients: [], projects: [], deletedIds: [], cfgMeta: null, theme: '', themeV: 2 }, extra || {});
}

test('事件级 LWW：两端各新增不同事件 → 合并后都在', () => {
  const L = baseData({ events: [{ id: 'a', amount: 100, updatedAt: 100 }] });
  const R = baseData({ events: [{ id: 'b', amount: 200, updatedAt: 100 }] });
  const r = M.mergeData(L, R);
  assert.deepEqual(r.data.events.map((e) => e.id).sort(), ['a', 'b']);
  assert.equal(r.changed, true);
});

test('事件级 LWW：同一 id 取 updatedAt 较大者，双向对称', () => {
  const L = baseData({ events: [{ id: 'a', amount: 100, updatedAt: 100 }] });
  const R = baseData({ events: [{ id: 'a', amount: 999, updatedAt: 200 }] });
  assert.equal(M.mergeData(L, R).data.events[0].amount, 999);
  assert.equal(M.mergeData(R, L).data.events[0].amount, 999);
});

test('事件级 LWW：updatedAt 支持 ISO 字符串（前端 now() 写法）与数字混用，按真实时间大者胜', () => {
  const L = baseData({ events: [{ id: 'a', amount: 100, updatedAt: '2026-12-30T10:00:00.000Z' }] });
  const R = baseData({ events: [{ id: 'a', amount: 999, updatedAt: '2026-12-30T10:00:01.000Z' }] });
  assert.equal(M.mergeData(L, R).data.events[0].amount, 999);
  assert.equal(M.mergeData(R, L).data.events[0].amount, 999);   // 对称：较新的 ISO 无论在哪一侧都胜
  const older = baseData({ events: [{ id: 'a', amount: 555, updatedAt: '2026-12-30T09:59:59.000Z' }] });
  assert.equal(M.mergeData(L, older).data.events[0].amount, 100); // 较旧 ISO 不能覆盖较新 ISO
  const numNewer = baseData({ events: [{ id: 'a', amount: 777, updatedAt: Date.parse('2026-12-30T10:00:02.000Z') }] });
  assert.equal(M.mergeData(L, numNewer).data.events[0].amount, 777); // 数字时间戳与 ISO 混用按真实时间比较
  assert.equal(M.mergeData(numNewer, L).data.events[0].amount, 777);
});

test('事件级 LWW：updatedAt 相同保留本地（稳定）', () => {
  const L = baseData({ events: [{ id: 'a', amount: 1, updatedAt: 100 }] });
  const R = baseData({ events: [{ id: 'a', amount: 2, updatedAt: 100 }] });
  assert.equal(M.mergeData(L, R).data.events[0].amount, 1);
});

test('tombstone：一端删除，另一端拉取后也删；旧端再推回同一事件不会复活', () => {
  const L = baseData({ events: [{ id: 'a', amount: 100, updatedAt: 100 }, { id: 'b', amount: 200, updatedAt: 100 }] });
  const R = baseData({ events: [{ id: 'b', amount: 200, updatedAt: 100 }], deletedIds: [{ id: 'a', deletedAt: 200 }] });
  const r = M.mergeData(L, R);
  assert.deepEqual(r.data.events.map((e) => e.id), ['b']);
  assert.deepEqual(r.data.deletedIds, [{ id: 'a', deletedAt: 200 }]);
  // 旧端（不知道已删）再推回 a
  const stale = baseData({ events: [{ id: 'a', amount: 100, updatedAt: 999 }, { id: 'b', amount: 200, updatedAt: 100 }] });
  const r2 = M.mergeData(r.data, stale);
  assert.deepEqual(r2.data.events.map((e) => e.id), ['b']);
});

test('配置类 LWW：远端删除的配置项不被并集复活；本地更新的 added 可复活', () => {
  const now = 1_700_000_000_000;
  const L = baseData({
    categories: ['拍摄', '临时类型'],
    cfgMeta: { categories: { added: { '拍摄': 1, '临时类型': now - 10000 }, deleted: {} }, clients: { added: {}, deleted: {} }, projects: { added: {}, deleted: {} } },
  });
  const R = baseData({
    categories: ['拍摄', '远端新增'],
    cfgMeta: { categories: { added: { '远端新增': now }, deleted: { '临时类型': now } }, clients: { added: {}, deleted: {} }, projects: { added: {}, deleted: {} } },
  });
  const r = M.mergeData(L, R);
  assert.deepEqual(r.data.categories, ['拍摄', '远端新增']);
  // 本地重新添加：added 时间戳更新 → 复活
  const L2 = JSON.parse(JSON.stringify(r.data));
  L2.categories.push('临时类型');
  L2.cfgMeta.categories.added['临时类型'] = now + 5000;
  const r2 = M.mergeData(L2, R);
  assert.ok(r2.data.categories.includes('临时类型'));
  assert.ok(r2.data.categories.includes('远端新增'));
});

test('配置类 LWW：相等时间戳删除胜出', () => {
  const t = 5000;
  const L = baseData({ clients: ['甲'], cfgMeta: { clients: { added: { '甲': t }, deleted: {} } } });
  const R = baseData({ clients: ['甲'], cfgMeta: { clients: { added: { '甲': t }, deleted: { '甲': t } } } });
  assert.deepEqual(M.mergeData(L, R).data.clients, []);
});

test('配置类 LWW：重命名 = 旧名 deleted + 新名 added', () => {
  const now = 1_700_000_000_000;
  const L = baseData({ projects: ['旧项目名', '新项目名'], cfgMeta: { projects: { added: { '旧项目名': 1, '新项目名': now }, deleted: { '旧项目名': now } } } });
  const R = baseData({ projects: ['旧项目名'] });
  const r = M.mergeData(L, R);
  assert.deepEqual(r.data.projects, ['新项目名']);
});

test('旧版快照（无 cfgMeta）向后兼容：并集合并、不丢本地、不报错', () => {
  const L = baseData({ categories: ['拍摄'] });
  const R = baseData({ categories: ['旧快照类型'], cfgMeta: null });
  const r = M.mergeData(L, R);
  assert.deepEqual(r.data.categories, ['拍摄', '旧快照类型']);
});

test('主题归一：无 themeV 的旧 dark → warm；带 v2 的 dark 保留；远端有效主题覆盖本地', () => {
  assert.equal(M.remoteTheme({ theme: 'dark' }), 'warm');
  assert.equal(M.remoteTheme({ theme: 'dark', themeV: 2 }), 'dark');
  assert.equal(M.remoteTheme({ theme: 'light', themeV: 2 }), 'light');
  assert.equal(M.remoteTheme({ theme: 'xxx', themeV: 2 }), '');
  const L = baseData({ theme: 'warm' });
  assert.equal(M.mergeData(L, baseData({ theme: 'light', themeV: 2 })).data.theme, 'light');
  assert.equal(M.mergeData(L, baseData({ theme: '' })).data.theme, 'warm');
});

test('幂等与交换律：merge(merge(A,B),B) 不再变化；merge(A,B) 与 merge(B,A) 事件集合一致', () => {
  const A = baseData({ events: [{ id: 'a', amount: 1, updatedAt: 10 }, { id: 'c', amount: 3, updatedAt: 5 }], categories: ['x'], cfgMeta: { categories: { added: { x: 1 }, deleted: {} } } });
  const B = baseData({ events: [{ id: 'b', amount: 2, updatedAt: 20 }, { id: 'c', amount: 33, updatedAt: 6 }], deletedIds: [], categories: ['y'], cfgMeta: { categories: { added: { y: 2 }, deleted: {} } } });
  const ab = M.mergeData(A, B).data;
  const again = M.mergeData(ab, B);
  assert.equal(again.changed, false);
  assert.equal(JSON.stringify(again.data), JSON.stringify(ab));
  const ids = (d) => d.events.map((e) => e.id + ':' + e.amount).sort();
  assert.deepEqual(ids(M.mergeData(A, B).data), ids(M.mergeData(B, A).data));
});

test('键名安全：id/名字为 __proto__ / constructor 不污染原型', () => {
  const L = baseData({ events: JSON.parse('[{"id":"__proto__","amount":1,"updatedAt":1}]'), categories: JSON.parse('["__proto__","constructor"]') });
  const R = baseData({ events: JSON.parse('[{"id":"constructor","amount":2,"updatedAt":1}]'), categories: JSON.parse('["__proto__"]') });
  const r = M.mergeData(L, R);
  assert.equal(r.data.events.length, 2);
  assert.deepEqual(r.data.categories, ['__proto__', 'constructor']);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.amount, undefined);
});

test('migrateEvent：补齐 payments / isSettled / dueDate（旧数据回退拍摄日）', () => {
  const e = { id: 'x', date: '2026-08-01', amount: 12000, isSettled: false };
  M.migrateEvent(e);
  assert.deepEqual(e.payments, []);
  assert.equal(e.isSettled, false);
  assert.equal(e.dueDate, '2026-08-01');
  const e2 = { id: 'y', date: '2026-08-01', dueDate: '2026-08-20', amount: 0, isSettled: true, settleAmount: 500, settleDate: '2026-08-02' };
  M.migrateEvent(e2);
  assert.deepEqual(e2.payments, [{ amount: 500, date: '2026-08-02' }]);
  assert.equal(e2.isSettled, true);
  assert.equal(e2.dueDate, '2026-08-20');
});

test('收款口径谓词：0 金额且无收款 → 待收款（needsCollect）；收到任意金额 → 已收齐；noCollect 已移除', () => {
  const z = { amount: 0, payments: [] };
  assert.equal(M.noCollect, undefined);
  assert.equal(M.needsCollect(z), true);      // 合同金额 0 的新档期按「待收款」处理
  assert.equal(M.isFullySettled(z), false);
  const z2 = { amount: 0, payments: [{ amount: 1200, date: '2026-01-01' }] };
  assert.equal(M.isFullySettled(z2), true);
  assert.equal(M.needsCollect(z2), false);
  assert.equal(M.needsCollect({ amount: 6000, payments: [] }), true);
  assert.equal(M.needsCollect({ amount: 6000, payments: [{ amount: 6000 }] }), false);
  assert.equal(M.needsCollect({ amount: 6000, payments: [{ amount: 2000 }] }), true);
});

test('schemaVersion 常量保持 1（云端存量都是 1，禁止升版）', () => {
  assert.equal(M.SCHEMA_VERSION, 1);
});

test('回收站跨端：A 删除进回收站 → B 合并后也看到回收站条目；B 恢复 → A 合并后事件复活且回收站清空', () => {
  const now = 1_700_000_000_000;
  const ev = { id: 'x', date: '2026-12-10', client: '甲', amount: 1000, updatedAt: 100 };
  // A 把 x 移入回收站：事件不在 events，deletedIds 有 x，trash 有 x
  const A = baseData({ deletedIds: [{ id: 'x', deletedAt: now }], trash: [Object.assign({}, ev, { deletedAt: now })] });
  const B0 = baseData({ events: [ev] });
  const atB = M.mergeData(B0, A);
  assert.equal(atB.data.events.length, 0);
  assert.equal(atB.data.trash.length, 1);
  assert.equal(atB.data.trash[0].id, 'x');
  // B 在回收站点恢复：事件放回 events、回收站清空、写 restoredIds（deletedIds 旧 tombstone 保留）
  const B1 = JSON.parse(JSON.stringify(atB.data));
  const restored = B1.trash[0]; delete restored.deletedAt; restored.updatedAt = new Date(now + 5000).toISOString();
  B1.trash = []; B1.events = [restored]; B1.restoredIds = [{ id: 'x', restoredAt: now + 5000 }];
  // 服务端（持有 A 的状态 + tombstone）合并 B 的恢复
  const atServer = M.mergeData(A, B1);
  assert.deepEqual(atServer.data.events.map((e) => e.id), ['x']);
  assert.equal(atServer.data.trash.length, 0);
  assert.ok(atServer.data.deletedIds.some((d) => d.id === 'x'));
  assert.deepEqual(atServer.data.restoredIds, [{ id: 'x', restoredAt: now + 5000 }]);
  // A 拉取服务端快照：事件恢复、回收站清空
  const atA = M.mergeData(A, atServer.data);
  assert.deepEqual(atA.data.events.map((e) => e.id), ['x']);
  assert.equal(atA.data.trash.length, 0);
});

test('恢复后再删除：新的 deletedAt > restoredAt → 事件再次隐藏（不会因为 restoredIds 残留而复活）', () => {
  const L = baseData({ deletedIds: [{ id: 'x', deletedAt: 10000 }], restoredIds: [{ id: 'x', restoredAt: 1000 }], events: [{ id: 'x', updatedAt: 9000 }] });
  const r = M.mergeData(L, baseData({}));
  assert.equal(r.data.events.length, 0);
  assert.ok(r.data.restoredIds.some((x) => x.id === 'x'));
});

test('彻底删除跨端：另一端回收站里的同一条在 tombstone 被推新后一并剔除', () => {
  const A = baseData({ deletedIds: [{ id: 'x', deletedAt: 6000 }], trash: [] });   // A 在回收站里点了彻底删除
  const B = baseData({ deletedIds: [{ id: 'x', deletedAt: 1000 }], trash: [{ id: 'x', client: '甲', deletedAt: 1000 }] });
  const r = M.mergeData(B, A);
  assert.equal(r.data.trash.length, 0);
  assert.equal(r.data.deletedIds[0].deletedAt, 6000);
});

test('旧版快照没有 trash/restoredIds 字段：向后兼容，本地回收站保留', () => {
  const A = baseData({ deletedIds: [{ id: 'x', deletedAt: 100 }], trash: [{ id: 'x', client: '甲', deletedAt: 100 }] });
  const legacy = { events: [], categories: [], clients: [], projects: [], deletedIds: [], theme: '' };
  const r = M.mergeData(A, legacy);
  assert.equal(r.data.trash.length, 1);
  assert.equal(r.data.restoredIds.length, 0);
});
