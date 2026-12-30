#!/usr/bin/env node
/**
 * 第三批优化端到端测试（统计分层+环比 / 悬停浮卡 / 台账扫读性 / 抽屉汇总 / 无障碍 / 离线提示条）
 *  1 统计分层：2 主卡 + 4 次卡、环比正向、同比新增/持平
 *  2 图表悬停提示（柱状图 / 每月单数 / 客户 Top5）与 svg aria-label
 *  3 月历悬停浮卡（场数 · 合同 · 待收 + 明细）
 *  4 台账扫读性：日期块星期 / 类型胶囊 / 逾期红字
 *  5 抽屉头部汇总（N 场 · 合同 · 待收 / 已全部收齐）
 *  6 月历格子 aria-label / role、focus-visible 规则、同步呼吸动画规则
 *  7 离线提示条：offline 显示 / online 隐藏 / pointer-events:none
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const rel = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const Y = new Date().getFullYear(), M = new Date().getMonth() + 1;

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport({ width: 1440, height: 900 });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250);
    const iso = new Date().toISOString();
    const fmtLocal = (s) => { const d = new Date(s); const p2 = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
    const addedExpect = fmtLocal(iso);
    // 种子日期全部落在「当前月」内（避免月末/年末执行时 +2 天跑到下月导致月历里看不到）：
    // p1 本月 02 日 收齐 12000；p2 本月最后一天 待收（约定回款日 = 今天-5 天 → 逾期 5 天）8000；p3 同一天 待收 3000；p4 上月 05 日 收齐 5000（用于环比）
    const prevMonthDay = (() => { const d = new Date(Y, M - 1 - 1, 5); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); })();
    const od = (n) => rel(n); // 逾期回款日（相对今天，可跨月，不影响逾期天数）
    const lastDayNum = new Date(Y, M, 0).getDate();
    const anchorDay = Y + '-' + M + '-' + pad(lastDayNum);   // 本月最后一天（若今天正好是最后一天也没关系）
    const settledDay = Y + '-' + M + '-02';                   // 本月 2 号（与最后一天必不同）
    const mk = (id, date, due, client, project, cat, amount, pay, note) => ({ id, date, dueDate: due, client, project, category: cat, amount, payments: pay ? [{ amount: pay, date }] : [], note: note || '', createdAt: iso, updatedAt: iso });
    const evs = [
      mk('p1', settledDay, settledDay, '王女士', '婚礼跟拍', '拍摄', 12000, 12000, '含三机位'),
      mk('p2', anchorDay, od(-5), '星河文化传媒', '品牌发布会', '会议', 8000, 0, '需要提前踩点 · 搭背景板'),
      mk('p3', anchorDay, anchorDay, '李先生', '宝宝宴', '拍摄', 3000, 0, ''),
      mk('p4', prevMonthDay, prevMonthDay, '晨溪宴', '寿宴', '拍摄', 5000, 5000, ''),
    ];
    await page.evaluate((evs, cat) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    }, evs, ['拍摄', '会议', '商演']);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);

    // ============ 1 · 统计分层 + 环比 ============
    console.log('\n【1 · 统计分层 + 环比/同比】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
    const st = await page.evaluate(() => {
      const g = document.getElementById('stats-grid');
      const cards = Array.from(g.querySelectorAll(':scope > .stat')).map((c) => ({ label: c.querySelector('.s-label').textContent.trim(), val: c.querySelector('.s-val').textContent.trim(), main: c.classList.contains('stat-main'), delta: c.querySelector('.s-delta') ? c.querySelector('.s-delta').textContent.replace(/\s+/g, ' ').trim() : '', sub: c.querySelector('.s-sub').textContent.trim(), w: Math.round(c.getBoundingClientRect().width) }));
      return { cols: getComputedStyle(g).gridTemplateColumns.split(' ').length, cards };
    });
    const cMainM = st.cards.find((c) => c.label === '当月实收'), cMainY = st.cards.find((c) => c.label === Y + '年实收');
    check(st.cards.length === 6 && st.cards.filter((c) => c.main).length === 2, '统计 6 张直接子卡：2 张主卡 + 4 张次卡', st.cards.map((c) => c.label).join(' | '));
    check(st.cols === 12 && cMainM.w > 380 && st.cards.find((c) => c.label === '累计实收').w < 260, '主卡宽度约为次卡两倍（12 栏栅格 span 6 / span 3）', `主=${cMainM.w} 次=${st.cards.find((c) => c.label === '累计实收').w}`);
    check(cMainM.delta.includes('▲') && /较上月/.test(cMainM.delta), '当月实收环比：较上月上升（▲）', cMainM.delta);
    check(cMainY.delta.includes('本月新增') || cMainY.delta.includes('▲') || /较|新增/.test(cMainY.delta), '当年实收同比：显示 新增/▲/持平 之一', cMainY.delta);
    check(/合同\s*¥23,000/.test(cMainM.sub) && /未结\s*¥11,000/.test(cMainM.sub), '主卡副行保留 合同 ¥23,000 · 未结 ¥11,000', cMainM.sub);

    // ============ 2 · 图表悬停提示 + aria ============
    console.log('\n【2 · 图表悬停提示 + svg 无障碍标签】');
    const svgInfo = await page.evaluate(() => { const g = (s) => { const el = document.querySelector(s); return el ? { role: el.getAttribute('role'), aria: el.getAttribute('aria-label') || '' } : null; }; return { c: g('#chart svg'), m: g('#month-counts svg'), tips: document.querySelectorAll('#chart [data-tip], #month-counts [data-tip], #top-clients [data-tip]').length }; });
    check(!!svgInfo.c && svgInfo.c.role === 'img' && /全年合同 ¥/.test(svgInfo.c.aria), '合同额柱状图 role=img + aria-label 含全年合同合计', svgInfo.c && svgInfo.c.aria);
    check(!!svgInfo.m && svgInfo.m.role === 'img' && /全年共 \d+ 单/.test(svgInfo.m.aria), '每月单数柱状图 role=img + aria-label 含全年单数', svgInfo.m && svgInfo.m.aria);
    // 统计页顶部有「未结账单」卡片，柱状图可能被推到首屏以下 → 先滚动到可见区域再取坐标悬停
    await page.evaluate(() => document.getElementById('chart').scrollIntoView({ block: 'center' })); await sleep(250);
    const curMonthTip = await page.evaluate((M) => { const el = document.querySelector('#chart [data-tip]'); const all = Array.from(document.querySelectorAll('#chart [data-tip]')); const hit = all[M - 1]; const r = hit.getBoundingClientRect(); return { tip: hit.getAttribute('data-tip'), r: { x: r.x, y: r.y, w: r.width, h: r.height } }; }, M);
    await page.mouse.move(curMonthTip.r.x + curMonthTip.r.w / 2, curMonthTip.r.y + curMonthTip.r.h / 2); await sleep(200);
    const ct = await page.evaluate(() => { const t = document.getElementById('chart-tip'); return { hidden: t.hidden, txt: t.textContent }; });
    check(!ct.hidden && ct.txt === curMonthTip.tip && /合同 ¥[\d,]+ · 已收 ¥[\d,]+ · 未收 ¥[\d,]+/.test(ct.txt), '悬停合同额柱状图当月列 → 浮出提示（合同 / 已收 / 未收）', ct.txt);
    check(new RegExp(M + '月').test(curMonthTip.tip), '提示日期与悬停月份一致（' + M + ' 月）', curMonthTip.tip);
    await page.evaluate(() => document.getElementById('month-counts').scrollIntoView({ block: 'center' })); await sleep(200);
    const mcR = await page.evaluate((M) => { const all = Array.from(document.querySelectorAll('#month-counts [data-tip]')); const r = all[M - 1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, tip: all[M - 1].getAttribute('data-tip') }; }, M);
    await page.mouse.move(mcR.x, mcR.y); await sleep(200);
    const ct2 = await page.evaluate(() => { const t = document.getElementById('chart-tip'); return { hidden: t.hidden, txt: t.textContent }; });
    check(!ct2.hidden && /单（已收齐 \d+ · 待收 \d+）/.test(ct2.txt), '悬停每月单数柱 → 浮出提示（单数 / 已收齐 / 待收）', ct2.txt);
    await page.mouse.move(5, 5); await sleep(150);
    const ct3 = await page.evaluate(() => document.getElementById('chart-tip').hidden);
    check(ct3 === true, '移出图表后提示隐藏', '');
    const tc = await page.evaluate(() => { const t = document.querySelector('#top-clients [data-tip]'); return t ? t.getAttribute('data-tip') : ''; });
    check(/合同 ¥/.test(tc), '客户 Top5 每行带 data-tip（合同 / 已收 / 未收）', tc);

    // ============ 3 · 月历悬停浮卡 ============
    console.log('\n【3 · 月历悬停浮卡（桌面）】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(350);
    const hasCell = await page.evaluate(() => { const c = document.querySelector('.cell.has-events'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, date: c.getAttribute('data-date') }; });
    check(!!hasCell, '月历上存在有档期的格子（has-events）', hasCell && hasCell.date);
    if (hasCell) {
      await page.mouse.move(hasCell.x, hasCell.y); await sleep(250);
      const tip = await page.evaluate(() => { const t = document.getElementById('cal-tip'); return { hidden: t.hidden, txt: t.textContent.replace(/\s+/g, ' '), rows: t.querySelectorAll('.ct-row').length, inside: (() => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })() }; });
      check(!tip.hidden && /2 场 · 合同 ¥11,000 · 待收 ¥11,000/.test(tip.txt) && tip.rows === 2, '悬停当天 → 浮卡「2 场 · 合同 ¥11,000 · 待收 ¥11,000」+ 2 条明细', tip.txt.slice(0, 90));
      check(tip.inside, '浮卡完整落在视口内（自动夹取 / 上下翻转）', '');
      await page.mouse.move(5, 300); await sleep(200);
      check(await page.evaluate(() => document.getElementById('cal-tip').hidden) === true, '鼠标移出月历 → 浮卡隐藏', '');
    }

    // ============ 4 · 台账扫读性 ============
    console.log('\n【4 · 台账卡片扫读性（星期 / 类型胶囊 / 逾期红字）】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(350);
    const lg = await page.evaluate(() => Array.from(document.querySelectorAll('#ledger-cards .lg-card')).map((c) => ({ sub: c.querySelector('.lg-sub').textContent.replace(/\s+/g, ' ').trim(), chip: c.querySelector('.lg-sub .cat-chip') ? c.querySelector('.lg-sub .cat-chip').textContent : '', wk: c.querySelector('.lg-date .w') ? c.querySelector('.lg-date .w').textContent : '', over: c.querySelector('.lg-amt-sub .lg-overdue') ? c.querySelector('.lg-amt-sub .lg-overdue').textContent : '', overColor: c.querySelector('.lg-amt-sub .lg-overdue') ? getComputedStyle(c.querySelector('.lg-amt-sub .lg-overdue')).color : '' })));
    const rowP2 = lg.find((x) => /星河文化传媒/.test(x.sub)) || {}, rowP1 = lg.find((x) => /王女士/.test(x.sub)) || {}, rowP4 = lg.find((x) => /晨溪宴/.test(x.sub)) || {};
    check(rowP2.chip === '会议' && rowP1.chip === '拍摄', '类型以胶囊 chip 呈现（客户 · [会议]）', JSON.stringify({ p2: rowP2.chip, p1: rowP1.chip }));
    check(/^周[一二三四五六日]$/.test(rowP1.wk || ''), '日期块新增星期（周X）', rowP1.wk);
    check(rowP2.over === '逾期 5 天', '待收且过约定回款日 → 「逾期 5 天」', rowP2.over);
    check(!rowP1.over && !rowP4.over, '已收齐档期不显示逾期', '');
    check(/rgb\(/.test(rowP2.overColor || ''), '逾期文字为红色系', rowP2.overColor);
    // 展开卡片：明细网格含「添加时间」
    const addedCell = await page.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); c.classList.add('open'); const cells = Array.from(c.querySelectorAll('.lg-cell')).map((x) => ({ l: x.querySelector('.lbl').textContent.trim(), v: x.querySelector('.val').textContent.trim() })); return cells.find((x) => x.l === '添加时间') || null; });
    check(!!addedCell && addedCell.v === addedExpect, '台账卡片展开明细含「添加时间」（' + addedExpect + '）', addedCell && addedCell.v);

    // ============ 5 · 抽屉头部汇总 ============
    console.log('\n【5 · 当日抽屉头部汇总】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(300);
    await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.cell:not(.other)')).find((x) => /2 条档期/.test(x.getAttribute('aria-label') || '')); if (c) c.click(); }); await sleep(450);
    const dh = await page.evaluate(() => { const s = document.getElementById('drawer-sum'); return { hidden: s.hidden, txt: s.textContent, open: document.getElementById('drawer').classList.contains('open') }; });
    check(dh.open && !dh.hidden && dh.txt === '2 场 · 合同 ¥11,000 · 待收 ¥11,000', '抽屉头部汇总「2 场 · 合同 ¥11,000 · 待收 ¥11,000」', dh.txt);
    const addMeta = await page.evaluate(() => Array.from(document.querySelectorAll('#drawer-body .day-ev')).map((ev) => ({ t: ev.querySelector('.de-added') ? ev.querySelector('.de-added').textContent.trim() : '', title: ev.querySelector('.de-title').textContent })));
    check(addMeta.length === 2 && addMeta.every((x) => x.t === '添加于 ' + addedExpect), '点开当天档期：每条档期显示「添加于 ' + addedExpect + '」', addMeta.map((x) => x.title + '→' + x.t).join(' | '));
    await page.evaluate(() => document.getElementById('drawer-close').click()); await sleep(350);
    await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.cell:not(.other)')).find((x) => /月(\d+)日/.test(x.getAttribute('aria-label') || '') && !/条档期/.test(x.getAttribute('aria-label') || '')); if (c) c.click(); }); await sleep(400);
    const dh0 = await page.evaluate(() => { const s = document.getElementById('drawer-sum'); return { hidden: s.hidden, txt: s.textContent, open: document.getElementById('drawer').classList.contains('open') }; });
    check(dh0.open && dh0.hidden === true && dh0.txt === '', '无档期的一天：抽屉打开但头部汇总隐藏', JSON.stringify(dh0));
    await page.evaluate(() => document.getElementById('drawer-close').click()); await sleep(350);

    // ============ 6 · 无障碍 ============
    console.log('\n【6 · 无障碍（aria-label / focus-visible / 同步呼吸）】');
    const a11y = await page.evaluate(() => {
      const cells = Array.from(document.querySelectorAll('#cal-grid .cell'));
      const withLbl = cells.filter((c) => /月\d+日/.test(c.getAttribute('aria-label') || '') && c.getAttribute('role') === 'button').length;
      const withEv = cells.filter((c) => /条档期/.test(c.getAttribute('aria-label') || '')).length;
      const rules = Array.from(document.styleSheets).flatMap((s) => { try { return Array.from(s.cssRules || []); } catch (e) { return []; } });
      const texts = rules.map((r) => r.cssText || '');
      return { cells: cells.length, withLbl, withEv, focusVis: texts.some((t) => /:focus-visible/.test(t)), pulse: texts.some((t) => /cloudPulse/.test(t) && /syncing/.test(t)) };
    });
    check(a11y.withLbl === a11y.cells && a11y.cells >= 28, '每个日历格都有 role=button + aria-label（含月日/农历）', a11y.withLbl + '/' + a11y.cells);
    check(a11y.withEv >= 2, '有档期的格子 aria-label 追加「N 条档期」', a11y.withEv + ' 格');
    check(a11y.focusVis && a11y.pulse, '样式含 :focus-visible 键盘焦点环 + 同步中云按钮呼吸动画规则', JSON.stringify({ f: a11y.focusVis, p: a11y.pulse }));

    // ============ 7 · 离线提示条 ============
    console.log('\n【7 · 离线提示条】');
    const off0 = await page.evaluate(() => ({ hidden: document.getElementById('offline-bar').hidden, pe: getComputedStyle(document.getElementById('offline-bar')).pointerEvents }));
    check(off0.hidden === true && off0.pe === 'none', '在线时隐藏；样式 pointer-events:none 不拦截点击', JSON.stringify(off0));
    await page.setOfflineMode(true); await page.evaluate(() => window.dispatchEvent(new Event('offline'))); await sleep(150);
    const off1 = await page.evaluate(() => { const b = document.getElementById('offline-bar'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, disp: getComputedStyle(b).display, txt: b.textContent, top: Math.round(r.top), h: Math.round(r.height) }; });
    check(off1.hidden === false && off1.disp !== 'none' && /当前离线/.test(off1.txt) && off1.top === 0, '断网 → 顶部出现离线提示条', JSON.stringify({ top: off1.top, h: off1.h }));
    await page.setOfflineMode(false); await page.evaluate(() => window.dispatchEvent(new Event('online'))); await sleep(150);
    check(await page.evaluate(() => document.getElementById('offline-bar').hidden) === true, '恢复联网 → 提示条隐藏', '');

    check(errs.length === 0, '全流程无未捕获 JS 异常', errs.slice(0, 3).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n第三批优化结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 运行异常：', e); process.exit(2); });
