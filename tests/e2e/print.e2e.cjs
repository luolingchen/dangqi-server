#!/usr/bin/env node
/**
 * 打印日程端到端测试（打印预览弹层 / 打印 / 导出 PNG 图片）
 *  1 点「打印日程」→ 打开打印预览弹层（标题、7 列月历、当日档期、本月明细、汇总、页脚）
 *  2 点「打印 / 另存为 PDF」→ 调用 window.print 且打印期间 body 带 print-preview-open
 *  3 打印媒体下只输出预览里的 .print-sheet（应用主体/弹窗按钮隐藏）
 *  4 点「导出图片」→ Canvas 生成 1240 宽 PNG（blob URL、download 文件名）
 *  5 关闭流程 & Esc；空月份提示；手机端底部抽屉样式
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const D = new Date(); const Y = D.getFullYear(), M = D.getMonth() + 1;
const dm = (day) => Y + '-' + pad(M) + '-' + pad(day);
const rel = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const prevMonthDay = (() => { const d = new Date(Y, M - 2, 5); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); })();

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const iso = new Date().toISOString();
    const mk = (id, date, client, project, cat, amount, pay, note) => ({ id, date, dueDate: date, client, project, category: cat, amount, payments: pay ? [{ amount: pay, date }] : [], note: note || '', createdAt: iso, updatedAt: iso });
    const events = [
      mk('q1', dm(24), '星河文化传媒', '品牌发布会', '会议', 8000, 0, '需要提前踩点'),
      mk('q2', dm(24), '李先生', '宝宝宴', '拍摄', 3000, 0, ''),
      mk('q3', dm(10), '王女士', '婚礼跟拍', '拍摄', 12000, 12000, ''),
      mk('q4', rel(-40), '晨溪宴', '寿宴', '拍摄', 5000, 5000, ''),
      mk('q5', prevMonthDay, '旧月客户', '上月档期', '拍摄', 2000, 2000, ''),
    ];

    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport({ width: 1440, height: 900 });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250);
    await page.evaluate((evs, cat) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    }, events, ['拍摄', '会议', '商演']);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(500);

    // ============ 1 · 打开打印预览 ============
    console.log('\n【1 · 点「打印日程」→ 打印预览弹层】');
    const r = await page.evaluate(() => { const b = document.getElementById('ss-print'); const q = b.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; });
    await page.mouse.click(r.x, r.y); await sleep(450);
    const pv = await page.evaluate((Y, M) => {
      const mask = document.getElementById('print-mask'); const sh = document.getElementById('print-sheet');
      const day24 = Array.from(sh.querySelectorAll('.ps-day')).find((d) => d.querySelector('.ps-d span') && d.querySelector('.ps-d span').textContent === '24');
      const active = Array.from(sh.querySelectorAll('.ps-day')).filter((d) => !d.classList.contains('other') && d.querySelector('.ps-ev'));
      return {
        disp: getComputedStyle(mask).display, title: document.getElementById('print-mtitle').textContent,
        wd: Array.from(sh.querySelectorAll('.ps-wd')).map((x) => x.textContent).join(''),
        days: sh.querySelectorAll('.ps-day').length, day24Ev: day24 ? day24.querySelectorAll('.ps-ev').length : -1,
        day24Txt: day24 ? day24.textContent.replace(/\s+/g, ' ').trim() : '',
        rows: sh.querySelectorAll('.ps-row').length, sub: (sh.querySelector('.ps-sub') || {}).textContent || '',
        head: (sh.querySelector('.ps-title') || {}).textContent || '', foot: (sh.querySelector('.ps-foot') || {}).textContent || '',
        activeDays: active.length, lunarIn24: day24 && day24.querySelector('.ps-l') ? day24.querySelector('.ps-l').textContent : '',
        btnH: Math.round(document.getElementById('print-go').getBoundingClientRect().height), btnImgH: Math.round(document.getElementById('print-img').getBoundingClientRect().height),
      };
    }, Y, M);
    check(pv.disp === 'flex' && pv.title === '打印预览 · ' + Y + '年' + M + '月 日程表', '点击后立即弹出打印预览（不再直接调用可能无效的 window.print）', pv.title);
    check(pv.head === Y + '年' + M + '月 日程表' && pv.wd.replace(/\s+/g, '') === '周一周二周三周四周五周六周日', '预览包含标题与 7 列星期表头', pv.head + ' / ' + pv.wd.replace(/\s+/g, ''));
    check(pv.days >= 28 && pv.days % 7 === 0 && pv.day24Ev === 2, '月历网格完整；24 日格子里显示 2 条档期', `格子=${pv.days} 24日档期=${pv.day24Ev}`);
    check(/星河文化传媒/.test(pv.day24Txt) && /¥8,000/.test(pv.day24Txt) && /李先生/.test(pv.day24Txt), '格子内档期含 客户 + 项目 + 金额', pv.day24Txt.slice(0, 60));
    check(pv.rows === 3 && new RegExp('本月档期明细（3 条）').test(await page.evaluate(() => document.getElementById('print-sheet').textContent.replace(/\s+/g, ' '))), '本月明细 3 条（不含上月档期）', 'rows=' + pv.rows);
    check(/档期记录工作台 · 3 场 · 合同 ¥23,000 · 已收 ¥12,000 · 待收 ¥11,000$/.test(pv.sub), '汇总行：3 场 · 合同 ¥23,000 · 已收 ¥12,000 · 待收 ¥11,000', pv.sub);
    check(/^打印时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(pv.foot), '页脚含打印时间（YYYY-MM-DD HH:mm）', pv.foot);
    check(pv.btnH >= 40 && pv.btnImgH >= 40, '预览底部按钮触控热区 ≥ 40px', `${pv.btnH}/${pv.btnImgH}`);

    // ============ 2 · 打印按钮调用 window.print ============
    console.log('\n【2 · 「打印 / 另存为 PDF」】');
    await page.evaluate(() => { window.__printed = 0; window.__clsDuring = ''; window.print = function () { window.__printed++; window.__clsDuring = document.body.className; }; });
    await page.evaluate(() => document.getElementById('print-go').click()); await sleep(200);
    const pr = await page.evaluate(() => ({ n: window.__printed, cls: window.__clsDuring, now: document.body.classList.contains('print-preview-open') }));
    check(pr.n === 1 && /print-preview-open/.test(pr.cls), '点击后调用 window.print()，打印期间 body 带 print-preview-open（供 @media print 识别）', JSON.stringify({ n: pr.n, cls: pr.cls }));
    await sleep(500);
    const pr2 = await page.evaluate(() => document.body.classList.contains('print-preview-open'));
    check(pr2 === false, '打印返回后自动移除 print-preview-open', '');

    // ============ 3 · 打印媒体下只输出预览 ============
    console.log('\n【3 · 打印媒体（@media print）只输出预览日程表】');
    // 模拟 doPrintSheet 的真实状态：打印期间 body 带 print-preview-open
    await page.evaluate(() => document.body.classList.add('print-preview-open'));
    await page.emulateMediaType('print'); await sleep(300);
    const pm = await page.evaluate(() => {
      const g = (s) => { const e = document.querySelector(s); if (!e) return null; const c = getComputedStyle(e); const r = e.getBoundingClientRect(); return { d: c.display, h: Math.round(r.height), w: Math.round(r.width) }; };
      return { wrap: g('.wrap'), mask: g('#print-mask'), modal: g('.print-modal'), mh: g('.print-modal .mh'), mf: g('.print-modal .mf'), hint: g('.print-hint'), sheet: g('#print-sheet'), grid: g('.ps-grid') };
    });
    check(pm.wrap && pm.wrap.d === 'none', '打印时隐藏应用主体（.wrap）', JSON.stringify(pm.wrap));
    check(pm.mask && pm.mask.d === 'block' && pm.modal && pm.modal.d === 'block' && pm.modal.h > 300, '打印时 #print-mask / .print-modal 以静态块输出', JSON.stringify({ mask: pm.mask, modal: pm.modal }));
    check(pm.mh && pm.mh.d === 'none' && pm.mf && pm.mf.d === 'none' && pm.hint && pm.hint.d === 'none', '打印时隐藏弹窗标题栏 / 提示语 / 底部按钮', JSON.stringify({ mh: pm.mh.d, mf: pm.mf.d, hint: pm.hint.d }));
    check(pm.sheet && pm.sheet.h > 400 && pm.grid && pm.grid.w > 50, '打印时 .print-sheet 完整展开（无 max-height 截断）', JSON.stringify({ sheetH: pm.sheet.h, gridW: pm.grid.w }));
    await page.emulateMediaType('screen'); await page.evaluate(() => document.body.classList.remove('print-preview-open')); await sleep(200);

    // ============ 4 · 导出 PNG 图片 ============
    console.log('\n【4 · 导出图片（Canvas → PNG，微信等不支持打印时的兜底）】');
    await page.evaluate(() => document.getElementById('print-img').click());
    let im = null;
    for (let i = 0; i < 30; i++) { await sleep(150); im = await page.evaluate(() => { const mask = document.getElementById('print-img-mask'); const el = document.getElementById('print-img-el'); const dl = document.getElementById('print-img-dl'); const open = mask.style.display === 'flex'; return { open, nw: el.naturalWidth, nh: el.naturalHeight, src: (el.getAttribute('src') || '').slice(0, 5), dl: (dl.getAttribute('href') || '').slice(0, 5), name: dl.getAttribute('download') || '' }; }); if (im.open && im.nw > 0) break; }
    check(im.open && im.nw === 1240 && im.nh > 900, '导出图片弹层打开，PNG 尺寸 1240×' + im.nh, JSON.stringify({ open: im.open, w: im.nw, h: im.nh }));
    check(im.src === 'blob:' && im.dl === 'blob:' && im.name === Y + '年' + M + '月-日程表.png', '图片使用 blob URL，下载文件名「' + Y + '年' + M + '月-日程表.png」', im.name);
    // 关闭图片弹层 → 回到预览
    await page.evaluate(() => document.getElementById('print-img-close').click()); await sleep(300);
    const afterImg = await page.evaluate(() => ({ imgMask: getComputedStyle(document.getElementById('print-img-mask')).display, prev: document.getElementById('print-mask').style.display }));
    check(afterImg.imgMask === 'none' && afterImg.prev === 'flex', '关闭图片弹层后仍停留在打印预览', JSON.stringify(afterImg));

    // ============ 5 · 关闭 & Esc ============
    console.log('\n【5 · 关闭打印预览（按钮 / Esc）】');
    await page.evaluate(() => document.getElementById('print-close').click()); await sleep(350);
    check(await page.evaluate(() => document.getElementById('print-mask').style.display) === 'none', '点 × 关闭打印预览', '');
    const r2 = await page.evaluate(() => { const b = document.getElementById('ss-print'); const q = b.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; });
    await page.mouse.click(r2.x, r2.y); await sleep(400);
    check(await page.evaluate(() => document.getElementById('print-mask').style.display) === 'flex', '再次打开预览', '');
    await page.keyboard.press('Escape'); await sleep(350);
    check(await page.evaluate(() => document.getElementById('print-mask').style.display) === 'none', '按 Esc 关闭打印预览', '');
    check(errs.length === 0, '桌面流程无未捕获 JS 异常', errs.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();

    // ============ 6 · 空月份 ============
    console.log('\n【6 · 本月无档期时的预览】');
    {
      const c2 = await browser.createBrowserContext(); const p2 = await c2.newPage(); await p2.setViewport({ width: 1280, height: 800 });
      await p2.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(350);
      await p2.evaluate(() => { localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2'); });
      await p2.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p2.evaluate(() => document.getElementById('ss-print').click()); await sleep(400);
      const e = await p2.evaluate(() => ({ disp: document.getElementById('print-mask').style.display, empty: (document.querySelector('#print-sheet .ps-empty') || {}).textContent || '', rows: document.querySelectorAll('#print-sheet .ps-row').length, sub: (document.querySelector('#print-sheet .ps-sub') || {}).textContent || '' }));
      check(e.disp === 'flex' && e.empty === '本月暂无档期记录' && e.rows === 0 && /0 场 · 合同 ¥0 · 已收 ¥0 · 待收 ¥0$/.test(e.sub), '空月份：预览正常打开并显示「本月暂无档期记录」', JSON.stringify({ sub: e.sub, empty: e.empty }));
      // 导出空月份图片也能成功
      await p2.evaluate(() => document.getElementById('print-img').click());
      let ok = false; for (let i = 0; i < 25; i++) { await sleep(150); ok = await p2.evaluate(() => document.getElementById('print-img-mask').style.display === 'flex' && document.getElementById('print-img-el').naturalWidth === 1240); if (ok) break; }
      check(ok, '空月份也能导出图片（1240 宽 PNG）', '');
      await c2.close();
    }

    // ============ 7 · 手机端（底部抽屉 + 导出图片） ============
    console.log('\n【7 · 手机端 390×844：打印预览为底部抽屉】');
    {
      const c3 = await browser.createBrowserContext(); const mp = await c3.newPage(); await mp.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const merrs = []; mp.on('pageerror', (e) => merrs.push(e.message));
      await mp.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250);
      await mp.evaluate((evs, cat) => { localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2'); localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, events, ['拍摄', '会议', '商演']);
      await mp.reload({ waitUntil: 'domcontentloaded' }); await sleep(500);
      await mp.evaluate(() => document.getElementById('ss-print').click()); await sleep(450);
      const mo = await mp.evaluate(() => { const m = document.querySelector('.print-modal'); const r = m.getBoundingClientRect(); const mf = document.querySelector('.print-modal .mf'); const cs = getComputedStyle(m); return { r: cs.borderTopLeftRadius, b: Math.round(r.bottom), w: Math.round(r.width), vh: innerHeight, mfPos: getComputedStyle(mf).position, sheetScroll: document.getElementById('print-sheet').scrollHeight > 200 }; });
      check(mo.r === '20px' && Math.abs(mo.b - mo.vh) <= 1 && mo.w === 390, '手机端打印预览为底部抽屉（顶圆角 20px · 贴底 · 满宽）', JSON.stringify(mo));
      check(mo.mfPos === 'sticky', '底部按钮栏 sticky 粘底（导出图片 / 打印 始终可点）', mo.mfPos);
      const moSheet = await mp.evaluate(() => { const grid = document.querySelector('.ps-grid'); const sheet = document.getElementById('print-sheet'); const cnts = Array.from(document.querySelectorAll('.ps-cnt')).map((x) => x.textContent); const ev = document.querySelector('.ps-ev'); const day24 = Array.from(document.querySelectorAll('.ps-day')).find((d) => d.querySelector('.ps-d span') && d.querySelector('.ps-d span').textContent === '24'); return { noHScroll: sheet.scrollWidth <= sheet.clientWidth + 1, gridW: Math.round(grid.getBoundingClientRect().width), sheetW: Math.round(sheet.getBoundingClientRect().width), cnts, evDisp: ev ? getComputedStyle(ev).display : '', day24Cnt: day24 && day24.querySelector('.ps-cnt') ? day24.querySelector('.ps-cnt').textContent : '', rows: document.querySelectorAll('.ps-row').length }; });
      check(moSheet.noHScroll && moSheet.gridW <= moSheet.sheetW, '手机端月历完整落在屏宽内（无横向溢出 / 无截断）', JSON.stringify({ gridW: moSheet.gridW, sheetW: moSheet.sheetW }));
      check(moSheet.evDisp === 'none' && moSheet.day24Cnt === '2 场' && moSheet.cnts.length === 2 && moSheet.rows === 3, '手机端格子改为「N 场」角标（仅 24 日 2 场、10 日 1 场两处），完整信息在下方明细列表（3 条）', JSON.stringify({ day24: moSheet.day24Cnt, cnts: moSheet.cnts.length, rows: moSheet.rows }));
      await mp.evaluate(() => document.getElementById('print-img').click());
      let ok2 = false; for (let i = 0; i < 25; i++) { await sleep(150); ok2 = await mp.evaluate(() => document.getElementById('print-img-mask').style.display === 'flex' && document.getElementById('print-img-el').naturalWidth === 1240); if (ok2) break; }
      check(ok2, '手机端可正常导出 1240 宽日程表图片（长按保存）', '');
      check(merrs.length === 0, '手机端流程无未捕获 JS 异常', merrs.slice(0, 2).join(' | ') || '0 条');
      await c3.close();
    }
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n打印日程结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 运行异常：', e); process.exit(2); });
