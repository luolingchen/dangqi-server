/*!
 * 档期记录工作台 · 共享合并内核（前后端同构，无任何依赖）
 *
 * 规则：
 *  - 事件：按 id 对齐，updatedAt 大者胜；同时间保留本地（稳定）。
 *  - 删除：deletedIds 作为 tombstone 取并集（deletedAt 取最大），被 tombstone 的 id 永久不可见。
 *  - 配置类（类型/客户库/项目库）：LWW-Element-Set——每个名字带 added/deleted 时间戳，逐键取 max，
 *    活跃条件 added > deleted（相等时删除胜出）；旧快照没有时间戳时按「列表里出现过 = 早已存在」处理。
 *  - 主题：remote 值按 themeV 归一后若有效则采用，否则保留本地。
 *
 * 浏览器：<script src="js/merge.js"></script> → window.DQMerge
 * Node：const DQMerge = require('../shared/merge.js')
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DQMerge = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA_VERSION = 1;
  var CFG_KEYS = ['categories', 'clients', 'projects'];

  // ---------- 基础工具（与前端 app.js 同义） ----------
  function asArr(v) { return Array.isArray(v) ? v : []; }

  // 时间戳统一成毫秒数：兼容数字（Date.now()）与 ISO 字符串（前端事件 updatedAt 用 new Date().toISOString()）
  function tsNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'string') {
      var s = v.trim(); if (!s) return 0;
      var n = Number(s); if (isFinite(n)) return n;
      var t = Date.parse(s); if (!isNaN(t)) return t;
    }
    return 0;
  }
  function normDate(v) {
    if (v == null) return '';
    var m = String(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return '';
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
    return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayStr() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function paymentsOf(e) { return Array.isArray(e && e.payments) ? e.payments : []; }
  function received(e) { var s = 0; paymentsOf(e).forEach(function (p) { s += Number(p && p.amount) || 0; }); return s; }
  function remaining(e) { var a = Number(e && e.amount) || 0; return Math.max(0, a - received(e)); }
  function isFullySettled(e) { var a = Number(e && e.amount) || 0; if (a > 0) return received(e) >= a; return received(e) > 0; }
  // 待收款口径：未收齐都算待收款（合同金额为 0 的新档期也按待收款，收到任意金额后即视为已收齐）
  function needsCollect(e) { return !isFullySettled(e); }
  function lastPay(e) { var p = paymentsOf(e); return p.length ? p[p.length - 1] : null; }

  function migrateEvent(e) {
    if (!e || typeof e !== 'object') return e;
    if (!Array.isArray(e.payments)) {
      if (e.isSettled) e.payments = [{ amount: Number(e.settleAmount != null ? e.settleAmount : e.amount) || 0, date: e.settleDate || e.date || todayStr() }];
      else e.payments = [];
    }
    e.isSettled = isFullySettled(e);
    if (e.isSettled && !e.settleDate) { var lp = lastPay(e); if (lp) e.settleDate = lp.date; }
    if (!normDate(e.dueDate)) e.dueDate = normDate(e.date) || '';
    return e;
  }

  // ---------- 主题归一：旧版快照没有 themeV 标记时，其 'dark' 实际渲染的是护眼米黄 ----------
  function remoteTheme(data) {
    if (!data) return '';
    var t = data.theme;
    if (!t) return '';
    if (data.themeV !== 2 && t === 'dark') t = 'warm';
    if (t !== 'warm' && t !== 'light' && t !== 'dark') return '';
    return t;
  }

  // ---------- 配置类 LWW-Element-Set ----------
  function normalizeCfgMeta(meta) {
    meta = (meta && typeof meta === 'object') ? meta : {};
    var out = {};
    CFG_KEYS.forEach(function (k) {
      var src = (meta[k] && typeof meta[k] === 'object') ? meta[k] : {};
      out[k] = {
        added: (src.added && typeof src.added === 'object' && !Array.isArray(src.added)) ? src.added : {},
        deleted: (src.deleted && typeof src.deleted === 'object' && !Array.isArray(src.deleted)) ? src.deleted : {},
      };
    });
    return out;
  }

  function mergeCfgType(localArr, remoteArr, localMeta, remoteMeta) {
    localArr = asArr(localArr); remoteArr = asArr(remoteArr);
    localMeta = localMeta || {}; remoteMeta = remoteMeta || {};
    var lAdd = localMeta.added || {}, lDel = localMeta.deleted || {};
    var rAdd = remoteMeta.added || {}, rDel = remoteMeta.deleted || {};
    var present = Object.create(null);
    localArr.forEach(function (n) { if (typeof n === 'string' && n) present[n] = 1; });
    remoteArr.forEach(function (n) { if (typeof n === 'string' && n) present[n] = 1; });
    var names = Object.create(null);
    Object.keys(present).forEach(function (n) { names[n] = 1; });
    Object.keys(lAdd).forEach(function (n) { names[n] = 1; });
    Object.keys(rAdd).forEach(function (n) { names[n] = 1; });
    var added = Object.create(null), deleted = Object.create(null), visible = Object.create(null);
    Object.keys(names).forEach(function (n) {
      var a = Math.max(tsNum(lAdd[n]), tsNum(rAdd[n]));
      if (!a && present[n]) a = 1;   // 旧版快照没有时间戳：列表里出现过的名字按「早已存在」处理
      var d = Math.max(tsNum(lDel[n]), tsNum(rDel[n]));
      if (a) added[n] = a;
      if (d) deleted[n] = d;
      if (a > d) visible[n] = 1;
    });
    var out = [];
    localArr.forEach(function (n) { if (visible[n] && out.indexOf(n) < 0) out.push(n); });
    remoteArr.forEach(function (n) { if (visible[n] && out.indexOf(n) < 0) out.push(n); });
    return { list: out, meta: { added: added, deleted: deleted } };
  }

  // ---------- 规整 ----------
  function normalizeDeleted(arr) {
    var map = Object.create(null);
    asArr(arr).forEach(function (d) {
      var id = (d && typeof d === 'object') ? d.id : d;
      if (!id) return;
      id = String(id);
      var ts = (d && typeof d === 'object') ? tsNum(d.deletedAt) : 0;
      if (!map[id] || ts > map[id].deletedAt) map[id] = { id: id, deletedAt: ts };
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  // 恢复记录：从回收站恢复时写入 {id, restoredAt}；restoredAt >= deletedAt 即覆盖对应 tombstone
  function normalizeRestored(arr) {
    var map = Object.create(null);
    asArr(arr).forEach(function (d) {
      var id = (d && typeof d === 'object') ? d.id : d;
      if (!id) return;
      id = String(id);
      var ts = (d && typeof d === 'object') ? tsNum(d.restoredAt) : 0;
      if (!map[id] || ts > map[id].restoredAt) map[id] = { id: id, restoredAt: ts };
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  // 回收站条目：{...event, deletedAt}，按 id 去重（deletedAt 取最大）
  function normalizeTrash(arr) {
    var map = Object.create(null);
    asArr(arr).forEach(function (t) {
      if (!t || typeof t !== 'object' || t.id == null || t.id === '') return;
      var id = String(t.id);
      var ts = tsNum(t.deletedAt);
      if (!map[id] || ts > tsNum(map[id].deletedAt)) map[id] = t;
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function emptyData() {
    return {
      events: [], categories: [], clients: [], projects: [], deletedIds: [], trash: [], restoredIds: [],
      cfgMeta: normalizeCfgMeta(null), theme: '', themeV: 2,
    };
  }

  function normalizeData(d) {
    d = (d && typeof d === 'object') ? d : {};
    var out = emptyData();
    out.events = asArr(d.events).filter(function (e) { return e && typeof e === 'object' && e.id != null && e.id !== ''; });
    out.categories = asArr(d.categories).filter(function (x) { return typeof x === 'string' && x; });
    out.clients = asArr(d.clients).filter(function (x) { return typeof x === 'string' && x; });
    out.projects = asArr(d.projects).filter(function (x) { return typeof x === 'string' && x; });
    out.deletedIds = normalizeDeleted(d.deletedIds);
    out.trash = normalizeTrash(d.trash);
    out.restoredIds = normalizeRestored(d.restoredIds);
    out.cfgMeta = normalizeCfgMeta(d.cfgMeta);
    out.theme = (typeof d.theme === 'string') ? d.theme : '';
    out.themeV = 2;
    return out;
  }

  /**
   * 合并两个数据快照（纯函数，不修改入参）。
   * @returns {{data: object, changed: boolean}} changed 表示本地规整后与合并结果不一致（有内容变化）
   */
  function mergeData(localData, remoteData) {
    var L = normalizeData(localData), R = normalizeData(remoteData);
    var out = emptyData();

    // --- 事件级 LWW ---（Object.create(null)：防止 id 为 "__proto__" 等键名时污染原型）
    var map = Object.create(null), order = [];
    L.events.forEach(function (e) { if (!(e.id in map)) order.push(e.id); map[e.id] = e; });
    R.events.forEach(function (e) {
      var cur = map[e.id];
      if (!cur) { map[e.id] = e; order.push(e.id); }
      else if (tsNum(e.updatedAt) > tsNum(cur.updatedAt)) map[e.id] = e;
    });
    // --- tombstone 并集 ---
    var delMap = Object.create(null);
    L.deletedIds.concat(R.deletedIds).forEach(function (d) {
      if (!delMap[d.id] || d.deletedAt > delMap[d.id].deletedAt) delMap[d.id] = d;
    });
    // --- 回收站恢复记录并集：restoredAt >= deletedAt 时覆盖 tombstone（事件复活） ---
    var resMap = Object.create(null);
    L.restoredIds.concat(R.restoredIds).forEach(function (d) {
      if (!resMap[d.id] || d.restoredAt > resMap[d.id].restoredAt) resMap[d.id] = d;
    });
    function isDeleted(id) {
      var d = delMap[id];
      if (!d) return false;
      var r = resMap[id];
      return !(r && r.restoredAt >= d.deletedAt);   // 恢复时间不早于删除时间 → 不再算删除
    }
    out.events = [];
    order.forEach(function (id) { if (!isDeleted(id) && map[id]) out.events.push(map[id]); });
    // deletedIds 保留全部 tombstone（含已被恢复覆盖的），这样「恢复后再删除」能写更新的 deletedAt 重新生效
    out.deletedIds = Object.keys(delMap).map(function (id) { return delMap[id]; });
    out.restoredIds = Object.keys(resMap).map(function (id) { return resMap[id]; });

    // --- 回收站跨端同步：按 id 并集（deletedAt 取最大），剔除已恢复 / 已在另一端「彻底删除」的条目 ---
    var trashMap = Object.create(null), trashOrder = [];
    function addTrash(t) {
      var id = String(t.id);
      if (!(id in trashMap)) trashOrder.push(id);
      var cur = trashMap[id];
      if (!cur || (Number(t.deletedAt) || 0) > (Number(cur.deletedAt) || 0)) trashMap[id] = t;
    }
    L.trash.forEach(addTrash); R.trash.forEach(addTrash);
    out.trash = [];
    trashOrder.forEach(function (id) {
      var t = trashMap[id], d = delMap[id], r = resMap[id];
      if (!d) return;                                       // 没有删除记录的孤儿条目不进回收站
      var dDel = tsNum(d.deletedAt), tDel = tsNum(t.deletedAt);
      if (dDel - tDel > 1500) return;                       // tombstone 时间被更新过 = 另一端已「彻底删除」
      if (r && r.restoredAt >= dDel) return;                // 已恢复
      out.trash.push(t);
    });

    // --- 配置类 LWW ---
    CFG_KEYS.forEach(function (key) {
      var r = mergeCfgType(L[key], R[key], L.cfgMeta[key], R.cfgMeta[key]);
      out[key] = r.list;
      out.cfgMeta[key] = r.meta;
    });

    // --- 主题 ---
    var rt = remoteTheme(R);
    out.theme = rt || L.theme || '';
    out.themeV = 2;

    var changed = JSON.stringify(L) !== JSON.stringify(out);
    return { data: out, changed: changed };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    CFG_KEYS: CFG_KEYS,
    asArr: asArr,
    normDate: normDate,
    paymentsOf: paymentsOf,
    received: received,
    remaining: remaining,
    isFullySettled: isFullySettled,
    needsCollect: needsCollect,
    migrateEvent: migrateEvent,
    remoteTheme: remoteTheme,
    normalizeCfgMeta: normalizeCfgMeta,
    normalizeRestored: normalizeRestored,
    normalizeTrash: normalizeTrash,
    normalizeData: normalizeData,
    emptyData: emptyData,
    mergeCfgType: mergeCfgType,
    mergeData: mergeData,
  };
});
