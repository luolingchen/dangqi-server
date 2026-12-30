#!/usr/bin/env node
/**
 * 缺陷修复回归验证（自建服务器版 e2e，移植自原项目 _probe_fix_verify.cjs）
 * 覆盖：收入口径(实收) / 统计切年份 / 同日冲突软提示 / 编辑改日期+回款日跟随 / 约定回款日逾期 /
 *       0 金额逾期假阳性 / 配置类删除 tombstone 不复活 / 自建后端同步（注册/推送/双端合并/退出）
 * 用法：NODE_PATH 指向含 puppeteer-core 的 node_modules，宿主环境运行（需系统 Chrome）
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const { startTestServer } = require('../helpers.js');
const BACKEND_ROOT = path.join(__dirname, '..', '..');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let BASE = '';
let SRV = null;

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const pad = n => (n < 10 ? '0' : '') + n;
const fmt = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return fmt(d); };
const TODAY = fmt(new Date());
const YEAR = new Date().getFullYear();

function fixtures() {
  const now = new Date().toISOString();
  const ev = (id, date, dueDate, client, project, category, amount, payments, note) => {
    const o = { id, date, client, project, category, amount, payments: payments || [], note: note || '', createdAt: now, updatedAt: now };
    if (dueDate) o.dueDate = dueDate;
    return o;
  };
  return [
    ev('o1', addDays(-3), addDays(-3), '逾期客户', '寿宴跟拍', '拍摄', 6000),
    ev('z1', addDays(-5), addDays(-5), '搭班客户', '搭班帮忙', '拍摄', 0, [], '纯备注型，不收款'),
    ev('f1', addDays(-10), addDays(5), '远期客户', '商演', '商演', 8000),
    ev('t1', TODAY, TODAY, '今日客户', '婚礼跟拍', '拍摄', 1000),
    ev('p1', addDays(-1), addDays(3), '定金客户', '跟拍', '拍摄', 12000, [{ amount: 3000, date: TODAY }]),
    ev('r1', addDays(-2), addDays(-2), '只收款客户', '快剪', '拍摄', 0, [{ amount: 1200, date: TODAY }]),
    ev('l1', addDays(-4), null, '旧数据客户', '旧单', '会议', 2000),   // 旧数据：无 dueDate，应回退拍摄日 → 逾期
  ];
}

async function seed(page, events, extra) {
  await page.evaluate((evs, extra) => {
    localStorage.clear();
    localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    localStorage.setItem('wb_dangqi_categories', JSON.stringify(['拍摄', '商演', '会议', '租赁']));
    localStorage.setItem('wb_dangqi_clients', JSON.stringify(['逾期客户', '今日客户']));
    localStorage.setItem('wb_dangqi_projects', JSON.stringify(['婚礼跟拍', '商演']));
    Object.keys(extra || {}).forEach(k => localStorage.setItem(k, extra[k]));
  }, events, extra || {});
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(500);
}

async function scenarioCore(browser) {
  console.log('\n【场景 1 · 收入口径 / 逾期口径 / 统计切年 / 同日冲突 / 改日期+回款日】');
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1100, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE+'/', { waitUntil: 'domcontentloaded' });
  await seed(page, fixtures());

  // --- 今日待办 / 逾期假阳性 / 回款日 ---
  const today = await page.evaluate(() => ({
    sum: document.getElementById('today-sum-text').textContent,
    amt: document.getElementById('today-sum-amt').textContent,
    groups: Array.from(document.querySelectorAll('#today-list .tlabel')).map(e => e.textContent.trim()),
    list: document.getElementById('today-list').textContent,
    remind: document.getElementById('remind-box').textContent,
  }));
  check(/逾期\s*2/.test(today.sum), '逾期计数=2（o1 到期未收 + 旧数据 l1 回退拍摄日）', today.sum);
  check(/今日\s*1/.test(today.sum), '今日待办=1（t1 约定回款日=今天）', today.sum);
  check(/7日内\s*2/.test(today.sum), '7日内待结=2（f1 +5天 / p1 +3天）', today.sum);
  check(/待收\s*¥26,000/.test(today.amt), '待办待收合计 ¥26,000', today.amt);
  check(!/搭班帮忙/.test(today.list), '0 金额且无收款的档期（z1）不出现在待办', '');
  check(/逾期未结2 笔未收回¥8,000/.test(today.remind.replace(/\s+/g, '')) || (/逾期未结/.test(today.remind) && /2 笔未收回/.test(today.remind) && /¥8,000/.test(today.remind)), '提醒区：逾期 2 笔 ¥8,000（不含 z1）', today.remind.replace(/\s+/g, ' ').slice(0, 80));
  check(/30天内待结/.test(today.remind) && /3 笔将到期/.test(today.remind) && /¥18,000/.test(today.remind), '提醒区：30天内待结 3 笔 ¥18,000（按 dueDate：f1 8000 + p1 9000 + 今日到期 t1 1000）', '');

  // --- 颜色口径：合同金额为 0 的 / 没有结款的 → 橙色；真正收齐 → 绿色 ---
  const colorCls = await page.evaluate((ds) => {
    const get = (d) => { const c = document.querySelector(`.cell[data-date="${d}"]:not(.other)`); if (!c) return 'no-cell'; if (c.classList.contains('all-settled')) return 'all-settled'; if (c.classList.contains('has-events')) return 'has-events'; return ''; };
    return { zero: get(ds.z1), unpaid: get(ds.l1), paid: get(ds.r1) };
  }, { z1: addDays(-5), l1: addDays(-4), r1: addDays(-2) });
  check(colorCls.zero === 'has-events', '月历：合同金额为 0 的档期 → 橙色（has-events）', JSON.stringify(colorCls.zero));
  check(colorCls.unpaid === 'has-events', '月历：没有结款的档期 → 橙色（has-events）', JSON.stringify(colorCls.unpaid));
  check(colorCls.paid === 'all-settled', '月历：真正收齐（0 金额但已收款）→ 绿色（all-settled）', JSON.stringify(colorCls.paid));

  // --- 统计口径 ---
  await page.click('[data-tab="stat"]');
  await sleep(300);
  const stat = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('#stats-grid .stat')).map(s => ({
      label: s.querySelector('.s-label').textContent.trim(),
      val: s.querySelector('.s-val').textContent.trim(),
      sub: s.querySelector('.s-sub').textContent.trim(),
    }));
    return { cards, yearLabel: document.getElementById('stat-year-label').textContent, chartTitle: document.getElementById('chart-title').textContent };
  });
  const cMonth = stat.cards.find(c => c.label === '当月实收');
  const cYear = stat.cards.find(c => c.label === YEAR + '年实收');
  const cAll = stat.cards.find(c => c.label === '累计实收');
  check(!!cMonth && cMonth.val === '¥4,200', '当月实收 headline = 实收 ¥4,200（3000+1200；不再显示合同额）', cMonth && cMonth.val);
  check(!!cMonth && /合同\s*¥30,200/.test(cMonth.sub) && /未结\s*¥26,000/.test(cMonth.sub), '当月实收副行 = 合同 ¥30,200 · 未结 ¥26,000', cMonth && cMonth.sub);
  check(!!cYear && cYear.val === '¥4,200', '年实收 = ¥4,200', cYear && cYear.val);
  check(!!cAll && cAll.val === '¥4,200', '累计实收 = ¥4,200', cAll && cAll.val);
  check(/合同额/.test(stat.chartTitle), '柱状图标题写明「合同额」，不再混称收入', stat.chartTitle);
  check(stat.yearLabel === YEAR + '年', '统计年份标签 = ' + YEAR + '年', stat.yearLabel);

  // --- 统计切年份 ---
  await page.click('#stat-next-year');
  await sleep(250);
  const y2 = await page.evaluate(() => ({
    label: document.getElementById('stat-year-label').textContent,
    cards: Array.from(document.querySelectorAll('#stats-grid .stat')).map(s => s.querySelector('.s-label').textContent.trim() + '=' + s.querySelector('.s-val').textContent.trim()),
  }));
  check(y2.label === (YEAR + 1) + '年', '点「下一年」→ 标签 ' + (YEAR + 1) + '年', y2.label);
  check(y2.cards.some(t => t === (YEAR + 1) + '年实收=¥0'), '切到 ' + (YEAR + 1) + ' 年后年实收卡显示 ¥0', y2.cards.join(' | '));
  await page.click('#stat-prev-year');
  await sleep(250);
  const y1 = await page.evaluate(() => ({ label: document.getElementById('stat-year-label').textContent, val: (Array.from(document.querySelectorAll('#stats-grid .stat')).find(s => s.querySelector('.s-label').textContent.trim() === (new Date().getFullYear()) + '年实收') || {}).textContent }));
  check(y1.label === YEAR + '年', '点「上一年」→ 回到 ' + YEAR + '年', y1.label);

  // --- 同日冲突软提示 ---
  await page.click('[data-tab="cal"]');
  await sleep(300);
  const o1Date = addDays(-3);
  // o1 可能在非本月格（取决于今天日期），用滚轮/直接点可见的同月格：这里把日期设到本月内
  const targetDate = (() => { const t = new Date(); const d = new Date(t.getFullYear(), t.getMonth(), Math.max(1, t.getDate() - 3)); return fmt(d); })();
  // o1 的日期若跨月，改为使用同月日期测试冲突：直接用本月已有档期的日期（z1/t1 等同月），优先选 t1 今天
  const conflictDate = TODAY;
  await page.evaluate(() => { const ta = document.getElementById('today-box'); if (ta && !ta.classList.contains('open')) document.getElementById('today-toggle').click(); });
  await sleep(200);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('wb_dangqi_events')).length);
  await page.click(`.cell[data-date="${conflictDate}"]:not(.other)`);
  await sleep(400);
  await page.click('#drawer-new');
  await sleep(300);
  const formState = await page.evaluate(() => ({
    open: getComputedStyle(document.getElementById('form-mask')).display,
    date: document.getElementById('f-date').value, due: document.getElementById('f-due').value,
  }));
  check(formState.open !== 'none' && formState.date === conflictDate, '从日历格打开新建表单：日期预填 ' + conflictDate, JSON.stringify(formState));
  check(formState.due === conflictDate, '新建时约定回款日默认=档期日期', formState.due);
  await page.type('#f-client', '冲突客户');
  await page.evaluate(() => { document.getElementById('f-project').value = '测试晚宴'; document.getElementById('f-amount').value = '500'; });
  await page.click('#form-save');
  await sleep(300);
  const confirm1 = await page.evaluate(() => ({
    shown: getComputedStyle(document.getElementById('confirm-mask')).display,
    title: document.getElementById('confirm-title').textContent,
    text: document.getElementById('confirm-text').textContent,
    ok: document.getElementById('confirm-ok').textContent,
  }));
  check(confirm1.shown !== 'none' && confirm1.title === '同日已有档期' && /已有 1 条档期/.test(confirm1.text) && /今日客户/.test(confirm1.text), '同日保存 → 弹出冲突确认并列出当天已有档期', confirm1.text.replace(/\n/g, ' ⏎ ').slice(0, 80));
  check(confirm1.ok === '仍然保存', '确认按钮文案 = 仍然保存', confirm1.ok);
  await page.click('#confirm-cancel');
  await sleep(250);
  const afterCancel = await page.evaluate(() => ({ n: JSON.parse(localStorage.getItem('wb_dangqi_events')).length, form: getComputedStyle(document.getElementById('form-mask')).display }));
  check(afterCancel.n === before && afterCancel.form !== 'none', '取消冲突确认 → 不写入，表单保留', 'n=' + afterCancel.n);
  await page.click('#form-save');
  await sleep(250);
  await page.click('#confirm-ok');
  await sleep(400);
  const afterOk = await page.evaluate((d) => {
    const evs = JSON.parse(localStorage.getItem('wb_dangqi_events'));
    const ne = evs.find(e => e.client === '冲突客户');
    const cell = document.querySelector(`.cell[data-date="${d}"]:not(.other)`);
    return { n: evs.length, ne: ne && { date: ne.date, dueDate: ne.dueDate, amount: ne.amount }, tag: cell ? (cell.querySelector('.cust-tag') || {}).textContent : null, tagTitle: cell && cell.querySelector('.cust-tag') ? cell.querySelector('.cust-tag').getAttribute('title') : null, form: getComputedStyle(document.getElementById('form-mask')).display };
  }, conflictDate);
  check(afterOk.n === before + 1 && afterOk.ne && afterOk.ne.date === conflictDate && afterOk.ne.dueDate === conflictDate, '确认后照常保存（1 条新档期，日期/回款日正确）', JSON.stringify(afterOk.ne));
  check(afterOk.tag === '今日客/冲突客', '日历该日角标显示客户缩略名（取前 3 字）「今日客/冲突客」（不显示档期数字）', afterOk.tag);
  check(/今日客户/.test(afterOk.tagTitle || '') && /冲突客户/.test(afterOk.tagTitle || ''), '角标 title 含完整客户名单', afterOk.tagTitle);

  // --- 编辑改日期：回款日自动跟随 + 手动改回款日 ---
  await page.click('[data-tab="ledger"]');
  await sleep(300);
  const lgBadges = await page.evaluate(() => Array.from(document.querySelectorAll('#ledger-cards .lg-card')).map(c => ({ t: c.querySelector('.lg-sub').textContent, b: c.querySelector('.badge-st').textContent, cls: c.querySelector('.badge-st').className, amt: c.querySelector('.lg-amt').className, sub: c.querySelector('.lg-amt-sub').className })));
  const lgFind = (name) => lgBadges.find(x => x.t.indexOf(name) >= 0) || {};
  check(lgFind('搭班客户').b === '待收款' && /\bu\b/.test(lgFind('搭班客户').cls || '') && /c-amber/.test(lgFind('搭班客户').amt || '') && /c-amber/.test(lgFind('搭班客户').sub || ''), '台账：合同金额 0 的档期 → 「待收款」橙色（徽标/金额/副行）', JSON.stringify(lgFind('搭班客户')));
  check(lgFind('今日客户').b === '待收款' && /\bu\b/.test(lgFind('今日客户').cls || '') && /c-amber/.test(lgFind('今日客户').amt || ''), '台账：没有结款的档期 → 「待收款」橙色（徽标/金额）', JSON.stringify(lgFind('今日客户')));
  check(lgFind('只收款客户').b === '已收齐' && /\bs\b/.test(lgFind('只收款客户').cls || '') && !/c-amber/.test(lgFind('只收款客户').amt || ''), '台账：已收齐档期仍为绿色（金额默认色）', JSON.stringify(lgFind('只收款客户')));
  // 台账行是折叠卡片：先展开对应卡片，再点编辑
  await page.evaluate(() => { const b = document.querySelector('#ledger-cards [data-edit="o1"]'); b.closest('.lg-card').querySelector('.lg-head').click(); });
  await sleep(250);
  await page.evaluate(() => document.querySelector('#ledger-cards [data-edit="o1"]').click());
  await sleep(300);
  const editOpen = await page.evaluate(() => ({ title: document.getElementById('form-title').textContent, date: document.getElementById('f-date').value, due: document.getElementById('f-due').value }));
  check(editOpen.title === '编辑档期' && editOpen.date === o1Date && editOpen.due === o1Date, '编辑表单带出档期日期与约定回款日', JSON.stringify(editOpen));
  const newDate = addDays(40), newDue = addDays(50);
  await page.evaluate((nd) => { const el = document.getElementById('f-date'); el.value = nd; el.dispatchEvent(new Event('input', { bubbles: true })); }, newDate);
  const follow = await page.evaluate(() => document.getElementById('f-due').value);
  check(follow === newDate, '改档期日期且回款日未单独改过 → 回款日自动跟随', follow);
  await page.evaluate((nd) => { const el = document.getElementById('f-due'); el.value = nd; el.dispatchEvent(new Event('input', { bubbles: true })); }, newDue);
  await page.click('#form-save');
  await sleep(400);
  const edited = await page.evaluate((id) => {
    const evs = JSON.parse(localStorage.getItem('wb_dangqi_events'));
    const e = evs.find(x => x.id === id);
    const legacy = evs.find(x => x.id === 'l1');
    return { date: e && e.date, dueDate: e && e.dueDate, updatedAt: e && e.updatedAt, legacyDue: legacy && legacy.dueDate, confirm: getComputedStyle(document.getElementById('confirm-mask')).display };
  }, 'o1');
  check(edited.confirm === 'none' && edited.date === newDate && edited.dueDate === newDue, '编辑保存：日期改为 ' + newDate + '、回款日改为 ' + newDue, JSON.stringify(edited));
  const cellAfter = await page.evaluate((d, td) => {
    const c = document.querySelector(`.cell[data-date="${d}"]:not(.other)`);
    const t = document.querySelector(`.cell[data-date="${td}"]:not(.other)`);
    return { oldTag: c ? ((c.querySelector('.cust-tag') || {}).textContent || null) : 'no-cell', todayTag: t ? (t.querySelector('.cust-tag') || {}).textContent : null };
  }, o1Date, TODAY);
  check(cellAfter.oldTag === null, '旧日期格角标消失（该日已无档期，改期后日历同步）', JSON.stringify(cellAfter));
  check(cellAfter.todayTag === '今日客/冲突客', '今天格角标仍为「今日客/冲突客」（原 t1 + 冲突新建，各取前 3 字）', cellAfter.todayTag);

  // --- 编辑已有档期（该日只有它自己）不自我误报冲突 ---
  await page.evaluate(() => { const b = document.querySelector('#ledger-cards [data-edit="f1"]'); b.closest('.lg-card').querySelector('.lg-head').click(); });
  await sleep(200);
  await page.evaluate(() => document.querySelector('#ledger-cards [data-edit="f1"]').click());
  await sleep(300);
  await page.click('#form-save');
  await sleep(350);
  const selfEdit = await page.evaluate(() => ({ confirm: getComputedStyle(document.getElementById('confirm-mask')).display, form: getComputedStyle(document.getElementById('form-mask')).display }));
  check(selfEdit.confirm === 'none' && selfEdit.form === 'none', '编辑已有档期（该日仅它自己）不自我误报冲突，直接保存', JSON.stringify(selfEdit));

  check(errors.length === 0, '全程无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
  await ctx.close();
}

async function scenarioCfgMerge(browser) {
  console.log('\n【场景 2 · 配置类删除 tombstone（mergeApply 真实实现）】');
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE+'/', { waitUntil: 'domcontentloaded' });
  await sleep(300);
  const r = await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem('wb_dangqi_events', '[]');
    localStorage.setItem('wb_dangqi_deleted_ids', '[]');
    localStorage.setItem('wb_dangqi_categories', JSON.stringify(['拍摄', '临时类型']));
    localStorage.setItem('wb_dangqi_clients', JSON.stringify(['本地客户']));
    localStorage.setItem('wb_dangqi_projects', JSON.stringify(['本地项目']));
    localStorage.setItem('wb_dangqi_cfg_lww', JSON.stringify({
      categories: { added: { '拍摄': 1, '临时类型': now - 10000 }, deleted: {} },
      clients: { added: {}, deleted: {} }, projects: { added: {}, deleted: {} },
    }));
    const remote = {
      schemaVersion: 1, updatedAt: now, data: {
        events: [], deletedIds: [],
        categories: ['拍摄', '临时类型', '远端新增'], clients: ['远端客户'], projects: [],
        cfgMeta: {
          categories: { added: { '远端新增': now }, deleted: { '临时类型': now } },
          clients: { added: { '远端客户': now }, deleted: {} },
          projects: { added: {}, deleted: {} },
        },
        theme: '', themeV: 2,
      },
    };
    const ok = window.__dangqi_cloud.store.mergeApply(remote);
    const after1 = JSON.parse(localStorage.getItem('wb_dangqi_categories'));
    const clients1 = JSON.parse(localStorage.getItem('wb_dangqi_clients'));
    const meta1 = JSON.parse(localStorage.getItem('wb_dangqi_cfg_lww'));
    // 重新添加「临时类型」：added 时间戳更新 → 合并后应复活
    meta1.categories.added['临时类型'] = now + 5000;
    localStorage.setItem('wb_dangqi_cfg_lww', JSON.stringify(meta1));
    const c2 = JSON.parse(localStorage.getItem('wb_dangqi_categories')); c2.push('临时类型');
    localStorage.setItem('wb_dangqi_categories', JSON.stringify(c2));
    window.__dangqi_cloud.store.mergeApply(remote);
    const after2 = JSON.parse(localStorage.getItem('wb_dangqi_categories'));
    const clients2 = JSON.parse(localStorage.getItem('wb_dangqi_clients'));
    // 旧版快照（无 cfgMeta）仍按并集合并、不报错
    const legacyRemote = { schemaVersion: 1, data: { events: [], deletedIds: [], categories: ['旧快照类型'], clients: [], projects: [] } };
    const okLegacy = window.__dangqi_cloud.store.mergeApply(legacyRemote);
    const after3 = JSON.parse(localStorage.getItem('wb_dangqi_categories'));
    return { ok, after1, clients1, after2, clients2, okLegacy, after3 };
  });
  check(r.ok === true && r.after1.includes('拍摄') && r.after1.includes('远端新增'), '合并后保留本地/远端在册项（拍摄、远端新增）', r.after1.join(','));
  check(!r.after1.includes('临时类型'), '远端已删除的配置项「临时类型」不再被并集复活（tombstone 生效）', r.after1.join(','));
  check(r.clients1.includes('本地客户') && r.clients1.includes('远端客户'), '客户库并集合并正常', r.clients1.join(','));
  check(r.after2.includes('临时类型'), '本地重新添加（更新的 added 时间戳）→ 再次合并可复活', r.after2.join(','));
  check(r.okLegacy === true && r.after3.includes('旧快照类型') && r.after3.includes('临时类型'), '旧版无 cfgMeta 快照向后兼容（并集合并且不丢本地）', r.after3.join(','));
  check(errors.length === 0, '无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
  await ctx.close();
}

async function scenarioServerSync(browser) {
  console.log('\n【场景 3 · 自建后端同步：注册/推送/双端合并/退出/隔离】');
  const ctxA = await browser.createBrowserContext();
  const ctxB = await browser.createBrowserContext();
  const A = await ctxA.newPage(); const B = await ctxB.newPage();
  const errs = [];
  A.on('pageerror', e => errs.push('A:' + e.message)); B.on('pageerror', e => errs.push('B:' + e.message));
  for (const p of [A, B]) await p.setViewport({ width: 1000, height: 900 });
  const localEv = { id: 'loc', date: TODAY, dueDate: TODAY, client: '本机客户', project: '本机单', category: '拍摄', amount: 1000, payments: [], note: '', createdAt: new Date().toISOString(), updatedAt: '2026-01-01T00:00:00.000Z' };
  // 跨端同步用「本月内的另一天」做远端档期日期（保证当前月历里能点到它）：上半月取月末，下半月取 1 号，必不等于今天
  const _todayD = new Date();
  const _dim = new Date(_todayD.getFullYear(), _todayD.getMonth() + 1, 0).getDate();
  const remoteDate = fmt(new Date(_todayD.getFullYear(), _todayD.getMonth(), _todayD.getDate() <= 15 ? _dim : 1));
  const remoteEv = { id: 'rem', date: remoteDate, dueDate: remoteDate, client: '远端客户', project: '远端单', category: '拍摄', amount: 2000, payments: [], note: '', createdAt: new Date().toISOString(), updatedAt: '2026-12-31T00:00:00.000Z' };

  await A.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);
  await A.evaluate((ev) => {
    localStorage.clear();
    localStorage.setItem('wb_dangqi_events', JSON.stringify([ev]));
    localStorage.setItem('wb_dangqi_categories', JSON.stringify(['拍摄', '本机类型']));
    localStorage.setItem('wb_dangqi_clients', JSON.stringify(['本机客户']));
    localStorage.setItem('wb_dangqi_projects', JSON.stringify(['本机单']));
    localStorage.setItem('wb_dangqi_cloud_mode', 'cloud');
  }, localEv);
  await A.reload({ waitUntil: 'domcontentloaded' }); await sleep(600);

  await A.click('#btn-cloud'); await sleep(300);
  const regVisible = await A.evaluate(() => ({ auth: getComputedStyle(document.getElementById('cloud-auth')).display, mode: document.getElementById('cloud-mode-text').textContent }));
  check(regVisible.auth !== 'none' && /自建服务器/.test(regVisible.mode), '云端模式未登录 → 弹窗显示登录/注册表单（自建服务器）', JSON.stringify(regVisible));
  await A.type('#cloud-email', 'sync@example.com'); await A.type('#cloud-pwd', 'secret1');
  await A.click('#cloud-register'); await sleep(1300);
  const afterReg = await A.evaluate(() => ({
    email: document.getElementById('cloud-user-email').textContent,
    logged: getComputedStyle(document.getElementById('cloud-logged')).display,
    status: document.getElementById('cloud-status').textContent,
    mirrorInfo: document.getElementById('cloud-mirror-info').textContent,
  }));
  check(afterReg.email === 'sync@example.com' && afterReg.logged !== 'none', '注册成功并自动登录（弹窗显示邮箱）', JSON.stringify(afterReg));
  const srvC = SRV.client();
  const login = await srvC.post('/api/auth/login', { email: 'sync@example.com', password: 'secret1' });
  check(login.status === 200, '服务端可独立用同一账号登录（自建账号已落库）', 'uid=' + (login.data.user && login.data.user.id));
  const snap1 = await srvC.get('/api/snapshot');
  check(snap1.data.snapshot.data.events.some(e => e.id === 'loc'), '注册后本机档期已合并上服务器', snap1.data.snapshot.data.events.map(e => e.id).join(','));
  check(snap1.data.snapshot.data.categories.includes('本机类型'), '本机配置类（类型库）一并上服务器', snap1.data.snapshot.data.categories.join(','));
  check(snap1.data.mirror.enabled === false && snap1.data.mirror.pending === true, 'Supabase 未配置时：enabled=false、pending=true（数据已存本服务器）', JSON.stringify(snap1.data.mirror));
  check(/未配置/.test(afterReg.mirrorInfo), '弹窗提示 Supabase 镜像未配置、数据已存本服务器', afterReg.mirrorInfo);

  // 设备 B：干净浏览器上下文，登录同一账号 → 拉到 A 的数据
  await B.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);
  await B.evaluate(() => { localStorage.clear(); localStorage.setItem('wb_dangqi_cloud_mode', 'cloud'); });
  await B.reload({ waitUntil: 'domcontentloaded' }); await sleep(500);
  await B.click('#btn-cloud'); await sleep(250);
  await B.type('#cloud-email', 'sync@example.com'); await B.type('#cloud-pwd', 'secret1');
  await B.click('#cloud-login'); await sleep(1300);
  const bGot = await B.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), user: document.getElementById('cloud-user-email').textContent }));
  check(bGot.ids.includes('loc') && bGot.user === 'sync@example.com', '设备 B 登录后拉取并合并到 A 的档期（跨端同步）', JSON.stringify(bGot));

  // 设备 B 新增一条并推送
  await B.evaluate((ev) => {
    const arr = JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]'); arr.push(ev);
    localStorage.setItem('wb_dangqi_events', JSON.stringify(arr));
    return window.__dangqi_cloud.syncNow();
  }, remoteEv);
  await sleep(500);
  const srv2 = await srvC.get('/api/snapshot');
  check(srv2.data.snapshot.data.events.map(e => e.id).sort().join(',') === 'loc,rem', 'B 端推送后服务端合并为 loc+rem（两端数据都在）', srv2.data.snapshot.data.events.map(e => e.id).join(','));
  // B 的 rem 是直接写 localStorage 模拟的，刷新一次界面让月历画出来（后面要在 B 的界面上点开这一天删除它）
  await B.evaluate(() => window.__dangqi_cloud.hooks.onPull()); await sleep(400);

  // 设备 A 点「立即同步」→ 拉到 B 的新增档期并刷新界面
  await A.evaluate(() => document.querySelector('#cloud-close').click()); await sleep(200);
  await A.click('#btn-cloud'); await sleep(200);
  await A.click('#cloud-sync-now'); await sleep(1000);
  const aAfter = await A.evaluate((d) => {
    const cell = document.querySelector(`.cell[data-date="${d}"]:not(.other)`);
    return { ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), tag: cell ? (cell.querySelector('.cust-tag') || {}).textContent : null, status: document.getElementById('cloud-status').textContent };
  }, remoteDate);
  check(aAfter.ids.includes('rem') && aAfter.tag === '远端客', 'A 端「立即同步」后拿到 B 的档期并刷新界面（角标显示「远端客」，取前 3 字）', JSON.stringify(aAfter));

  // --- 回收站跨端：B 删除 rem → A 同步后在自己回收站看到 → A 恢复 → 两端都恢复 ---
  await A.evaluate(() => document.querySelector('#cloud-close').click()); await sleep(200);
  await B.evaluate(() => document.querySelector('#cloud-close').click()); await sleep(200);
  await B.click(`.cell[data-date="${remoteDate}"]:not(.other)`); await sleep(400);
  await B.evaluate(() => document.querySelector('#drawer-body [data-del="rem"]').click()); await sleep(300);
  await B.click('#confirm-ok'); await sleep(450);
  const bTrashed = await B.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), trash: JSON.parse(localStorage.getItem('wb_dangqi_trash') || '[]').map(t => t.id) }));
  check(!bTrashed.ids.includes('rem') && bTrashed.trash.includes('rem'), '设备 B 删除档期 rem → 进入 B 的回收站（tombstone + trash）', JSON.stringify(bTrashed));
  await B.evaluate(() => window.__dangqi_cloud.syncNow()); await sleep(500);
  const srvTrash = await srvC.get('/api/snapshot');
  check(srvTrash.data.snapshot.data.trash.some(t => t.id === 'rem') && srvTrash.data.snapshot.data.events.map(e => e.id).join(',') === 'loc', '服务端收到回收站条目（trash 含 rem，events 仅剩 loc）', 'events=' + srvTrash.data.snapshot.data.events.map(e => e.id).join(','));

  await A.evaluate(() => window.__dangqi_cloud.syncNow()); await sleep(700);
  const aTrashView = await A.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), trash: JSON.parse(localStorage.getItem('wb_dangqi_trash') || '[]').map(t => t.id), badge: document.getElementById('trash-badge').textContent }));
  check(!aTrashView.ids.includes('rem') && aTrashView.trash.includes('rem') && aTrashView.badge === '1', '设备 A 同步后：rem 从月历消失并出现在 A 的回收站（跨端回收站，角标 1）', JSON.stringify(aTrashView));
  await A.click('#btn-trash'); await sleep(300);
  const trashList = await A.evaluate(() => document.getElementById('trash-list').textContent);
  check(/远端客户/.test(trashList) && /远端单/.test(trashList), 'A 的回收站弹窗列出 B 删除的档期（远端客户 · 远端单）', trashList.replace(/\s+/g, ' ').slice(0, 60));
  await A.evaluate(() => document.querySelector('#trash-list [data-restore="rem"]').click()); await sleep(450);
  await A.evaluate(() => document.querySelector('#trash-close').click()); await sleep(200);
  const aRestored = await A.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), trash: JSON.parse(localStorage.getItem('wb_dangqi_trash') || '[]').map(t => t.id), restored: JSON.parse(localStorage.getItem('wb_dangqi_restored_ids') || '[]').map(x => x.id) }));
  check(aRestored.ids.includes('rem') && aRestored.trash.length === 0 && aRestored.restored.includes('rem'), 'A 在回收站点「恢复」→ 档期回到月历，写 restoredIds 覆盖 tombstone', JSON.stringify(aRestored));
  await A.evaluate(() => window.__dangqi_cloud.syncNow()); await sleep(600);
  const srvRestored = await srvC.get('/api/snapshot');
  const srd = srvRestored.data.snapshot.data;
  check(srd.events.map(e => e.id).sort().join(',') === 'loc,rem' && srd.trash.length === 0 && srd.restoredIds.some(x => x.id === 'rem'), '服务端合并恢复：events=loc,rem、trash 空、restoredIds 记 rem', JSON.stringify({ ids: srd.events.map(e => e.id), trash: srd.trash.length, restored: srd.restoredIds.map(x => x.id) }));
  await B.evaluate(() => window.__dangqi_cloud.syncNow()); await sleep(700);
  const bAfter = await B.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map(e => e.id), trash: JSON.parse(localStorage.getItem('wb_dangqi_trash') || '[]').map(t => t.id) }));
  check(bAfter.ids.includes('rem') && bAfter.trash.length === 0, '设备 B 同步后：rem 复活回到月历、回收站清空（恢复跨端生效）', JSON.stringify(bAfter));
  await A.click('#btn-cloud'); await sleep(250);

  // --- 镜像延迟告警（前端）：把 _mirror 模拟成已 pending 10 分钟（超过 5 分钟阈值）→ 徽标红字「镜像延迟」+ 弹窗文案 + 一次 toast ---
  const delayedUi = await A.evaluate(() => {
    const c = window.__dangqi_cloud, s = c.store;
    const m = Object.assign({}, s._mirror || {}, { enabled: true, pending: true, alertAfterMs: 5 * 60 * 1000, pendingSince: Date.now() - 10 * 60 * 1000, lastError: 'HTTP 500 simulated', attempts: 3 });
    delete m.delayed;
    s._mirror = m;
    c.updateCloudUI();
    const el = document.getElementById('cloud-status');
    return { text: el.textContent, type: el.getAttribute('data-type'), info: document.getElementById('cloud-mirror-info').textContent, retry: getComputedStyle(document.getElementById('cloud-retry-mirror')).display, toast: Array.from(document.querySelectorAll('#toast-root .toast')).map(e => e.textContent.trim()).join(' | ') };
  });
  check(delayedUi.text === '镜像延迟' && delayedUi.type === 'error', '镜像延迟告警：pending 超阈值 → 顶部徽标红字「镜像延迟」', JSON.stringify({ text: delayedUi.text, type: delayedUi.type }));
  check(/已延迟 \d+ 分钟/.test(delayedUi.info) && /HTTP 500/.test(delayedUi.info) && delayedUi.retry !== 'none', '弹窗提示「已延迟 N 分钟（上次失败原因）」并显示重试镜像按钮', delayedUi.info);
  check(/镜像已延迟超过/.test(delayedUi.toast), '延迟告警弹出一次 toast', delayedUi.toast.slice(0, 60));

  // 退出登录
  await A.evaluate(() => document.querySelector('#cloud-logout').click()); await sleep(500);
  const aOut = await A.evaluate(() => ({ status: document.getElementById('cloud-status').textContent, auth: getComputedStyle(document.getElementById('cloud-auth')).display }));
  check(/未登录|已退出/.test(aOut.status) && aOut.auth !== 'none', '退出登录 → 状态回未登录，显示登录表单', JSON.stringify(aOut));
  check((await SRV.client().get('/api/me')).status === 401, '无会话访问 /api/me → 401', '');
  check(errs.length === 0, '无未捕获 JS 异常', errs.slice(0, 2).join(' | ') || '0 条');
  await ctxA.close(); await ctxB.close();
}

(async () => {
  SRV = await startTestServer({ DB_PATH: ':memory:', MIRROR_INTERVAL_MS: '20' }, { staticDir: path.join(BACKEND_ROOT, 'frontend') });
  BASE = SRV.base;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    await scenarioCore(browser);
    await scenarioCfgMerge(browser);
    await scenarioServerSync(browser);
  } finally {
    await browser.close();
    await SRV.close();
  }
  console.log(`\n缺陷修复回归：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('脚本异常：', e); try { if (SRV) await SRV.close(); } catch (_) {} process.exit(2); });
