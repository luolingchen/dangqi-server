#!/usr/bin/env node
/**
 * 第四批收尾端到端测试
 *  1 ¥ 符号缩小（HTML 金额带 .cur 且字号更小；文本上下文仍为纯文本，无字面量标签）
 *  2 柱状图口径切换（合同额 ⇄ 实收：标题/图例/柱子/aria-label/悬停提示/记忆选择）
 *  3 触控热区统一 ≥ 40px（月历 / 统计 / 台账 / 抽屉 / 表单 / 滚轮 / 资料库 / 回收站 / 提示条）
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
    const pmd = (() => { const d = new Date(Y, M - 2, 5); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); })();
    const mk = (id, date, due, client, project, cat, amount, pay, note) => ({ id, date, dueDate: due, client, project, category: cat, amount, payments: pay ? [{ amount: pay, date }] : [], note: note || '', createdAt: iso, updatedAt: iso });
    // 同月安全锚点：本月最后一天放 2 条待收（f2/f3），本月 2 号放已收齐（f1），避免 rel(2) 在月末跨到下月
    const anchorDay = Y + '-' + M + '-' + pad(new Date(Y, M, 0).getDate());
    const settledDay = Y + '-' + M + '-02';
    const evs = [
      mk('f1', settledDay, settledDay, '王女士', '婚礼跟拍', '拍摄', 12000, 12000, ''),
      mk('f2', anchorDay, rel(-5), '星河文化传媒', '品牌发布会', '会议', 8000, 0, ''),
      mk('f3', anchorDay, anchorDay, '李先生', '宝宝宴', '拍摄', 3000, 0, ''),
      mk('f4', pmd, pmd, '晨溪宴', '寿宴', '拍摄', 5000, 5000, ''),
    ];
    const trashSeed = [Object.assign({}, mk('f9', rel(-9), rel(-9), '旧客户', '已删档期', '拍摄', 900, 0, ''), { deletedAt: Date.now() })];
    await page.evaluate((evs, cat, trashSeed) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
      localStorage.setItem('wb_dangqi_trash', JSON.stringify(trashSeed));
    }, evs, ['拍摄', '会议', '商演'], trashSeed);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);

    // ================= 1 · ¥ 符号缩小 =================
    console.log('\n【1 · 金额 ¥ 符号缩小一号】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(350);
    const m1 = await page.evaluate(() => {
      const amt = document.querySelector('#ledger-cards .lg-amt');
      const cur = amt ? amt.querySelector('.cur') : null;
      const fs = (el) => parseFloat(getComputedStyle(el).fontSize);
      const cnt = document.getElementById('ledger-count');
      return {
        hasCur: !!cur, curTxt: cur ? cur.textContent : '', amtTxt: amt ? amt.textContent : '',
        amtFs: amt ? fs(amt) : 0, curFs: cur ? fs(cur) : 0,
        cntCur: cnt.querySelectorAll('.cur').length, cntTxt: cnt.textContent,
        rawTags: /<span|<\/span>/.test(cnt.textContent) || /<span/.test(amt ? amt.textContent : ''),
      };
    });
    check(m1.hasCur && m1.curTxt === '¥' && /^¥[\d,]+$/.test(m1.amtTxt) && !m1.rawTags, '台账金额：¥ 用 .cur 包裹，textContent 仍为完整金额（如 ¥5,000）且无字面量标签', JSON.stringify({ cur: m1.curTxt, amt: m1.amtTxt }));
    check(m1.curFs < m1.amtFs && m1.curFs / m1.amtFs <= 0.85, '¥ 字号小于数字（约 0.8 倍）', `¥=${m1.curFs}px / 数字=${m1.amtFs}px`);
    check(m1.cntCur === 3 && /合同 ¥28,000/.test(m1.cntTxt) && /已收 ¥17,000/.test(m1.cntTxt) && /待收 ¥11,000/.test(m1.cntTxt) && !/<span/.test(m1.cntTxt), '台账合计行：合同/已收/待收 3 个 ¥ 均缩小，文本读取正常（合同 ¥28,000 · 已收 ¥17,000 · 待收 ¥11,000）', m1.cntTxt);
    // 桌面端：备份区按钮热区（展开备份区 + 切到统计面板后测量；手机端备份区隐藏）
    await page.evaluate(() => { const b = document.querySelector('.backup'); if (b) b.classList.remove('collapsed'); document.querySelector('.nav button[data-tab="stat"]').click(); }); await sleep(300);
    const bk = await page.evaluate(() => { const sel = ['#btn-export', '#btn-csv', '#btn-clear', '#btn-trash', '#btn-manage-cat', '.cloud-toggle']; const out = {}; sel.forEach((s) => { const e = document.querySelector(s); out[s] = e && e.getClientRects().length ? Math.round(e.getBoundingClientRect().height) : null; }); return out; });
    check(Object.keys(bk).every((k) => bk[k] !== null && bk[k] >= 40), '桌面端备份区 / 云按钮 / 类型管理按钮高度均 ≥ 40px', JSON.stringify(bk));
    // 纯文本场景：抽屉头部汇总 / 图表 aria-label 不带标签
    await page.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(300);
    await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.cell:not(.other)')).find((x) => /2 条档期/.test(x.getAttribute('aria-label') || '')); c.click(); }); await sleep(450);
    const m2 = await page.evaluate(() => { const s = document.getElementById('drawer-sum'); return { txt: s.textContent, cur: s.querySelectorAll('.cur').length, html: s.innerHTML }; });
    check(m2.cur === 0 && m2.txt === '2 场 · 合同 ¥11,000 · 待收 ¥11,000' && !/<span/.test(m2.html), '纯文本场景（抽屉头部 textContent）：保持纯文本无标签', m2.txt);
    await page.evaluate(() => document.getElementById('drawer-close').click()); await sleep(350);
    // 统计主卡大数字
    await page.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
    const m3 = await page.evaluate(() => { const v = document.querySelector('.stat.stat-main .s-val'); const cur = v.querySelector('.cur'); return { txt: v.textContent, cur: !!cur, fs: cur ? parseFloat(getComputedStyle(cur).fontSize) : 0, vfs: parseFloat(getComputedStyle(v).fontSize) }; });
    check(m3.cur && m3.txt === '¥12,000' && m3.fs < m3.vfs, '统计主卡大数字：¥ 缩小、textContent 不变（¥12,000）', `¥=${m3.fs}px / 数字=${m3.vfs}px`);
    const ariaHasTag = await page.evaluate(() => /<span/.test(document.querySelector('#chart svg').getAttribute('aria-label') || ''));
    check(ariaHasTag === false, '图表 aria-label 不含 HTML 标签（纯文本金额）', '');

    // ================= 2 · 柱状图口径切换 =================
    console.log('\n【2 · 柱状图「合同额 / 实收」口径切换】');
    const c0 = await page.evaluate((M) => {
      const svg = document.querySelector('#chart svg');
      const btnC = document.querySelector('#chart-mode button[data-cm="contract"]'), btnR = document.querySelector('#chart-mode button[data-cm="real"]');
      return { title: document.getElementById('chart-title').textContent, cOn: btnC.classList.contains('on'), cPress: btnC.getAttribute('aria-pressed'), rPress: btnR.getAttribute('aria-pressed'), legendUn: getComputedStyle(document.getElementById('legend-un')).display, amber: svg.querySelectorAll('rect[fill="#fbbf24"]').length, green: svg.querySelectorAll('rect[fill="#34d399"]').length, aria: svg.getAttribute('aria-label'), tip: Array.from(svg.querySelectorAll('[data-tip]'))[M - 1].getAttribute('data-tip') };
    }, M);
    check(/按月合同额（已收\/未收）/.test(c0.title) && c0.cOn && c0.cPress === 'true' && c0.rPress === 'false', '默认「合同额」口径：标题注明（已收/未收），合同额 chip 选中', c0.title);
    check(c0.legendUn !== 'none' && c0.amber >= 1 && c0.green >= 1 && /按月合同额柱状图，全年合同 ¥28,000，已收 ¥17,000/.test(c0.aria) && new RegExp(M + '月 · 合同 ¥23,000 · 已收 ¥12,000 · 未收 ¥11,000').test(c0.tip), '合同额口径：图例含未收、绿+琥珀柱、aria 与悬停提示为合同口径', c0.tip);
    await page.evaluate(() => document.querySelector('#chart-mode button[data-cm="real"]').click()); await sleep(300);
    const c1 = await page.evaluate((M) => {
      const svg = document.querySelector('#chart svg');
      const btnC = document.querySelector('#chart-mode button[data-cm="contract"]'), btnR = document.querySelector('#chart-mode button[data-cm="real"]');
      const bars = Array.from(svg.querySelectorAll('rect[fill="#34d399"]')).map((r) => Math.round(parseFloat(r.getAttribute('height'))));
      const texts = Array.from(svg.querySelectorAll('text')).map((t) => t.textContent);
      return { title: document.getElementById('chart-title').textContent, rOn: btnR.classList.contains('on'), rPress: btnR.getAttribute('aria-pressed'), cPress: btnC.getAttribute('aria-pressed'), legendUn: getComputedStyle(document.getElementById('legend-un')).display, amber: svg.querySelectorAll('rect[fill="#fbbf24"]').length, green: svg.querySelectorAll('rect[fill="#34d399"]').length, bars, texts, aria: svg.getAttribute('aria-label'), tip: Array.from(svg.querySelectorAll('[data-tip]'))[M - 1].getAttribute('data-tip'), saved: localStorage.getItem('wb_dangqi_chart_mode') };
    }, M);
    check(/按月实收$/.test(c1.title) && c1.rOn && c1.rPress === 'true' && c1.cPress === 'false', '切到「实收」：标题变为「' + Y + '年 按月实收」，实收 chip 选中', c1.title);
    check(c1.legendUn === 'none' && c1.amber === 0 && c1.green >= 1, '实收口径：隐藏「未收」图例、只画已收单色绿柱', `绿柱=${c1.green} 琥珀=${c1.amber}`);
    check(/按月实收柱状图，全年实收 ¥17,000/.test(c1.aria) && new RegExp(M + '月 · 实收 ¥12,000（合同 ¥23,000 · 未收 ¥11,000）').test(c1.tip), '实收口径：aria-label 与悬停提示改为实收', c1.aria + ' | ' + c1.tip);
    check(c1.texts.includes('12,000') && !c1.texts.includes('23,000'), '柱顶标注为当月实收额（12,000）而非合同额（23,000）', '');
    check(c1.saved === 'real', '口径选择写入 localStorage（wb_dangqi_chart_mode=real）', c1.saved);
    const maxBar = Math.max.apply(null, c1.bars.concat([1]));
    check(c1.bars.length >= 2 && maxBar <= 200, '实收柱高按当年最大月实收重新缩放（不沿用合同额比例）', 'bars=' + JSON.stringify(c1.bars));
    // 悬停提示跟随口径
    await page.evaluate(() => document.getElementById('chart').scrollIntoView({ block: 'center' })); await sleep(250);
    const hr = await page.evaluate((M) => { const all = Array.from(document.querySelectorAll('#chart [data-tip]')); const r = all[M - 1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 40 }; }, M);
    await page.mouse.move(hr.x, hr.y); await sleep(200);
    const tipTxt = await page.evaluate(() => { const t = document.getElementById('chart-tip'); return { hidden: t.hidden, txt: t.textContent }; });
    check(!tipTxt.hidden && /实收 ¥/.test(tipTxt.txt) && /（合同 ¥/.test(tipTxt.txt), '实收口径下悬停提示同步为「实收 ¥…（合同 … · 未收 …）」', tipTxt.txt);
    await page.mouse.move(5, 5); await sleep(120);
    // 刷新后记住选择
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
    const c2 = await page.evaluate(() => ({ title: document.getElementById('chart-title').textContent, rOn: document.querySelector('#chart-mode button[data-cm="real"]').classList.contains('on') }));
    check(/按月实收$/.test(c2.title) && c2.rOn, '刷新后记住「实收」口径', c2.title);
    await page.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(300);
    await page.evaluate(() => document.querySelector('#chart-mode button[data-cm="contract"]').click()); await sleep(250);
    const c3 = await page.evaluate(() => ({ title: document.getElementById('chart-title').textContent, saved: localStorage.getItem('wb_dangqi_chart_mode'), legendUn: getComputedStyle(document.getElementById('legend-un')).display }));
    check(/按月合同额（已收\/未收）/.test(c3.title) && c3.saved === 'contract' && c3.legendUn !== 'none', '切回「合同额」：标题/图例恢复并记住选择', c3.title);

    // ================= 3 · 触控热区统一 ≥ 40px =================
    console.log('\n【3 · 触控热区统一 ≥ 40px（手机 390×844）】');
    const ctxM = await browser.createBrowserContext(); const mp = await ctxM.newPage(); await mp.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const merrs = []; mp.on('pageerror', (e) => merrs.push(e.message));
    await mp.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250);
    await mp.evaluate((evs, cat, trashSeed) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
      localStorage.setItem('wb_dangqi_trash', JSON.stringify(trashSeed));
    }, evs, ['拍摄', '会议', '商演'], trashSeed);
    await mp.reload({ waitUntil: 'domcontentloaded' }); await sleep(500);
    const measure = async (selectors) => mp.evaluate((sels) => {
      const out = {};
      for (const s of sels) {
        const els = Array.from(document.querySelectorAll(s)).filter((e) => e.getClientRects().length > 0);
        out[s] = els.length ? Math.min.apply(null, els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10)) : null;
      }
      return out;
    }, selectors);
    const all = {};
    const cell = await mp.evaluate(() => Math.round(document.querySelector('.cell:not(.other)').getBoundingClientRect().height * 10) / 10);
    Object.assign(all, await measure(['.cal-head button', '.cal-head .ym']));
    // 台账展开 → 操作按钮 + 筛选 chips
    await mp.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(300);
    await mp.evaluate(() => { document.querySelector('#ledger-cards .lg-head').click(); }); await sleep(300);
    Object.assign(all, await measure(['.f-chips button', '.lg-acts button', '.lg-head']));
    // 统计
    await mp.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(300);
    Object.assign(all, await measure(['.stat-year button', '#chart-mode button']));
    // 抽屉
    await mp.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(250);
    await mp.evaluate(() => { const c = Array.from(document.querySelectorAll('.cell:not(.other)')).find((x) => /2 条档期/.test(x.getAttribute('aria-label') || '')); c.click(); }); await sleep(500);
    Object.assign(all, await measure(['.drawer .dh .close', '.de-acts button']));
    await mp.evaluate(() => document.getElementById('drawer-close').click()); await sleep(350);
    // 表单 + 日期滚轮
    await mp.evaluate(() => document.querySelector('.cell.today:not(.other)').click()); await sleep(450);
    await mp.evaluate(() => document.getElementById('drawer-new').click()); await sleep(500);
    Object.assign(all, await measure(['.modal .mh .close', '.modal .mb .btn', '#f-date-btn', '#f-due-btn', '#btn-add-payment']));
    await mp.evaluate(() => document.getElementById('btn-add-payment').click()); await sleep(250);
    Object.assign(all, await measure(['.pay-del']));
    await mp.evaluate(() => document.getElementById('f-date-btn').click()); await sleep(500);
    Object.assign(all, await measure(['.wheel-quick button', '.wheel-head button', '#wheel-ok', '#wheel-cancel']));
    await mp.evaluate(() => document.getElementById('wheel-cancel').click()); await sleep(450);
    await mp.evaluate(() => document.getElementById('form-close').click()); await sleep(450);
    // 资料库管理：分类行操作按钮
    await mp.evaluate(() => { document.querySelector('.nav button[data-tab="ledger"]').click(); }); await sleep(250);
    await mp.evaluate(() => document.getElementById('btn-manage-cat').click()); await sleep(450);
    Object.assign(all, await measure(['.cat-list .cat-row button', '#cat-new', '#cat-close']));
    await mp.evaluate(() => document.querySelector('#cat-mask .close').click()); await sleep(400);
    // 回收站 + 备份按钮 + 提示条（强制显示以测量）
    await mp.evaluate(() => document.getElementById('btn-trash').click()); await sleep(450);
    Object.assign(all, await measure(['.trash-item .ti-acts button']));
    await mp.evaluate(() => document.getElementById('trash-close').click()); await sleep(350);
    await mp.evaluate(() => { document.getElementById('pwa-install').hidden = false; document.getElementById('update-bar').hidden = false; }); await sleep(150);
    Object.assign(all, await measure(['.pwa-primary', '.pwa-ghost', '.update-bar .ub-btn', '.update-bar .ub-close']));
    const bad = Object.keys(all).filter((k) => all[k] !== null && all[k] < 40);
    const nulls = Object.keys(all).filter((k) => all[k] === null);
    check(bad.length === 0 && nulls.length === 0, '全部 ' + Object.keys(all).length + ' 组可点控件高度均 ≥ 40px（无缺失选择器）', JSON.stringify(all));
    check(cell >= 44, '日历格高度 ≥ 44px（' + cell + 'px）', '');

    check(errs.length === 0 && merrs.length === 0, '全流程无未捕获 JS 异常', (errs.concat(merrs)).slice(0, 3).join(' | ') || '0 条');
    await ctxM.close();
    await ctx.close();
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n第四批收尾结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 运行异常：', e); process.exit(2); });
