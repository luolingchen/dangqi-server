/*
 * 0 元档期按「待收款」+ 在日历上点击收款并输入金额（e2e）
 * 运行：node tests/e2e/zero-collect.e2e.cjs
 */
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);

    const now = new Date();
    const Y = now.getFullYear(), M = pad(now.getMonth() + 1);
    const D = `${Y}-${M}-18`;
    const zDate = `${Y}-${M}-01`;
    const today = `${Y}-${M}-${pad(now.getDate())}`;
    const iso = new Date().toISOString();
    const z0 = { id: 'z0', date: zDate, dueDate: zDate, client: '往期搭班', project: '搭班帮忙', category: '拍摄', amount: 0, payments: [], note: '纯帮忙', createdAt: iso, updatedAt: iso };
    await page.evaluate((evs) => {
      localStorage.clear();
      localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    }, [z0]);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);

    console.log('\n【1 · 新建档期：合同金额 0 → 实时小结与保存后都显示「待收款」】');
    await page.evaluate((d) => document.querySelector(`.cell[data-date="${d}"]:not(.other)`).click(), D); await sleep(400);
    check(await page.evaluate(() => document.getElementById('drawer').classList.contains('open')), '点月历某天 → 打开当日抽屉', '');
    await page.evaluate(() => document.getElementById('drawer-new').click()); await sleep(400);
    await page.evaluate(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('f-client', '零元客户'); set('f-project', '待定拍摄'); set('f-amount', '0');
    }); await sleep(200);
    const fs = await page.evaluate(() => { const s = document.getElementById('form-sum'); return { txt: s.textContent.replace(/\s+/g, ' '), badge: s.querySelector('.fs-badge') ? s.querySelector('.fs-badge').textContent : '', badgeCls: s.querySelector('.fs-badge') ? s.querySelector('.fs-badge').className : '' }; });
    check(/待收款/.test(fs.badge) && !/无需收款/.test(fs.txt) && /\bu\b/.test(fs.badgeCls), '表单实时小结：金额 0 且无收款 → 徽标「待收款」（不再是「无需收款」）', fs.txt);
    await page.click('#form-save'); await sleep(500);
    const saved = await page.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.client === '零元客户'); return { e, form: getComputedStyle(document.getElementById('form-mask')).display, toast: (document.getElementById('toast-root') || {}).textContent || '' }; });
    check(saved.e && saved.e.amount === 0 && saved.e.payments.length === 0 && saved.e.isSettled === false && saved.form === 'none' && saved.e.date === D, '保存成功：合同金额 0、无收款、未收齐（isSettled=false）', JSON.stringify({ amt: saved.e && saved.e.amount, settled: saved.e && saved.e.isSettled }));

    console.log('\n【2 · 月历 / 抽屉 / 台账 / 筛选都显示「待收款」且有「收款」按钮】');
    const cell1 = await page.evaluate((d) => { const c = document.querySelector(`.cell[data-date="${d}"]:not(.other)`); return { cls: c.className, tag: (c.querySelector('.cust-tag') || {}).textContent || '' }; }, D);
    check(/\bhas-events\b/.test(cell1.cls) && !/all-settled/.test(cell1.cls) && /零元/.test(cell1.tag), '月历格子：橙色待收款态（has-events，不是绿色 all-settled）', cell1.cls + ' / ' + cell1.tag);

    await page.evaluate((d) => document.querySelector(`.cell[data-date="${d}"]:not(.other)`).click(), D); await sleep(400);
    const dr = await page.evaluate(() => { const card = document.querySelector('#drawer-body .day-ev'); const btn = card ? card.querySelector('[data-collect]') : null; return { badge: card ? card.querySelector('.badge-st').textContent : '', btn: btn ? btn.textContent.trim() : '', btnH: btn ? Math.round(btn.getBoundingClientRect().height) : 0, sum: document.getElementById('drawer-sum').textContent, meta: card ? card.querySelector('.de-meta').textContent : '' }; });
    check(dr.badge === '待收款' && dr.btn === '收款' && dr.btnH >= 36, '点开当天抽屉：徽标「待收款」+「收款」按钮（可点，高 ' + dr.btnH + 'px）', JSON.stringify({ b: dr.badge, btn: dr.btn }));
    check(dr.sum === '1 场 · 合同 ¥0 · 待收款 1 笔', '抽屉头部汇总「1 场 · 合同 ¥0 · 待收款 1 笔」', dr.sum);
    check(!/待收：¥0/.test(dr.meta), '抽屉明细不显示「待收：¥0」这类无意义金额', dr.meta.slice(0, 60));
    await page.evaluate(() => document.getElementById('drawer-close').click()); await sleep(300);

    const todayInfo = await page.evaluate(() => ({ today: document.getElementById('today-list').textContent, remind: document.getElementById('remind-box').textContent }));
    check(!/搭班帮忙/.test(todayInfo.today) && !/零元客户/.test(todayInfo.today), '「今天要处理」不把 0 元待收款当逾期/到期事项推送', todayInfo.today.replace(/\s+/g, ' ').slice(0, 40));
    check(!/¥0/.test(todayInfo.remind), '「临近未结」不出现 ¥0 的待收条目', todayInfo.remind.replace(/\s+/g, ' ').slice(0, 40));

    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(320);
    const chips = await page.evaluate(() => ({ list: Array.from(document.querySelectorAll('#f-chips button')).map((b) => b.textContent.trim()), raw: document.getElementById('f-chips').textContent }));
    check(chips.list.length === 3 && chips.list.join('/') === '全部/待收款/已收齐' && !/无需收款/.test(chips.raw), '台账状态筛选：全部 / 待收款 / 已收齐（已去掉「无需收款」）', chips.list.join(' / '));
    await page.evaluate(() => { const i = document.getElementById('f-keyword'); i.value = '零元'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(240);
    const lg = await page.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); const h = c.querySelector('.lg-head'); h.click(); const body = c.querySelector('.lg-body'); const cells = Array.from(c.querySelectorAll('.lg-cell')).map((x) => ({ l: x.querySelector('.lbl').textContent.trim(), v: x.querySelector('.val').textContent.trim() })); const btn = c.querySelector('.lg-acts [data-collect]'); return { badge: c.querySelector('.badge-st').textContent, sub: c.querySelector('.lg-amt-sub').textContent, cells, btn: btn ? btn.textContent.trim() : '', open: c.classList.contains('open') }; });
    const cellVal = (l) => (lg.cells.find((x) => x.l === l) || {}).v;
    check(lg.badge === '待收款' && lg.sub === '待收款', '台账卡片：徽标与副行均为「待收款」', lg.badge + ' / ' + lg.sub);
    check(cellVal('待收') === '—' && cellVal('结账状态') === '待收款' && cellVal('已收') === '¥0' && lg.btn === '收款', '展开明细：待收「—」、结账状态「待收款」、有「收款」按钮', JSON.stringify({ 待收: cellVal('待收'), 状态: cellVal('结账状态'), btn: lg.btn }));
    await page.evaluate(() => document.querySelector('#f-chips button[data-fst="unsettled"]').click()); await sleep(220);
    const fu = await page.evaluate(() => ({ n: document.querySelectorAll('#ledger-cards .lg-card').length, txt: document.getElementById('ledger-count').textContent }));
    check(fu.n === 1 && /共 1 条/.test(fu.txt) && /待收 ¥0/.test(fu.txt), '「待收款」筛选包含 0 元档期（共 1 条，待收合计 ¥0）', fu.txt);
    await page.evaluate(() => document.querySelector('#f-chips button[data-fst=""]').click()); await sleep(220);

    console.log('\n【3 · 在日历上点击「收款」→ 输入金额 → 变已收齐】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(300);
    await page.evaluate((d) => document.querySelector(`.cell[data-date="${d}"]:not(.other)`).click(), D); await sleep(400);
    const btnBox = await page.evaluate(() => { const b = document.querySelector('#drawer-body .day-ev [data-collect]'); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.mouse.click(btnBox.x, btnBox.y); await sleep(450);
    const sm = await page.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' '), val: document.getElementById('settle-amount-input').value, ph: document.getElementById('settle-amount-input').placeholder, date: document.getElementById('settle-date-input').value, drawer: getComputedStyle(document.getElementById('drawer-mask')).display }));
    check(sm.disp === 'flex' && sm.drawer === 'none', '点「收款」→ 关闭抽屉并弹「记录收款」弹窗', JSON.stringify({ settle: sm.disp, drawer: sm.drawer }));
    check(/待收款（金额未定）/.test(sm.info) && sm.val === '' && /请输入本次收款金额/.test(sm.ph), '收款弹窗：待收显示「待收款（金额未定）」，金额输入框为空并提示输入本次金额', sm.info.slice(-30));
    check(sm.date === today, '收款日期默认今天（' + today + '）', sm.date);
    // 不输金额直接确认 → 报错、不落库
    await page.click('#settle-ok'); await sleep(250);
    const err0 = await page.evaluate(() => ({ err: getComputedStyle(document.getElementById('settle-amount-err')).display, mask: getComputedStyle(document.getElementById('settle-mask')).display, pays: (JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.client === '零元客户') || {}).payments || [] }));
    check(err0.err !== 'none' && err0.mask === 'flex' && err0.pays.length === 0, '未输入金额点确认 → 提示「请输入大于 0 的金额」，不写入', '');
    await page.click('#settle-amount-input', { clickCount: 3 });
    await page.type('#settle-amount-input', '2500');
    await page.click('#settle-ok'); await sleep(550);
    const paid = await page.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.client === '零元客户'); return { e: e && { amount: e.amount, payments: e.payments, isSettled: e.isSettled, settleDate: e.settleDate }, mask: getComputedStyle(document.getElementById('settle-mask')).display, toast: (document.getElementById('toast-root') || {}).textContent || '' }; });
    check(paid.e && paid.e.payments.length === 1 && paid.e.payments[0].amount === 2500 && paid.e.payments[0].date === today && paid.e.isSettled === true && paid.e.settleDate === today && paid.e.amount === 0, '确认收款：写入 1 笔 ¥2,500（日期今天），状态变已收齐，合同金额仍为 0', JSON.stringify(paid.e));
    check(paid.mask === 'none' && /已收款 ¥2,500/.test(paid.toast), '弹窗关闭 + 提示「已收款 ¥2,500」', paid.toast);

    const cell2 = await page.evaluate((d) => { const c = document.querySelector(`.cell[data-date="${d}"]:not(.other)`); return c.className; }, D);
    check(/\ball-settled\b/.test(cell2) && !/has-events/.test(cell2), '月历格子变绿（all-settled）', cell2);

    await page.evaluate((d) => document.querySelector(`.cell[data-date="${d}"]:not(.other)`).click(), D); await sleep(400);
    const dr2 = await page.evaluate(() => { const card = document.querySelector('#drawer-body .day-ev'); return { badge: card.querySelector('.badge-st').textContent, collect: !!card.querySelector('[data-collect]'), meta: card.querySelector('.de-meta').textContent, sum: document.getElementById('drawer-sum').textContent }; });
    check(dr2.badge === '已收齐' && !dr2.collect && /已收：¥2,500/.test(dr2.meta), '再点开当天抽屉：徽标「已收齐」、已收 ¥2,500、不再显示收款按钮', dr2.badge + ' / ' + dr2.meta.replace(/\s+/g, ' ').slice(0, 50));
    check(dr2.sum === '1 场 · 合同 ¥2,500 · 已全部收齐', '抽屉汇总「1 场 · 合同 ¥2,500 · 已全部收齐」', dr2.sum);
    await page.evaluate(() => document.getElementById('drawer-close').click()); await sleep(280);

    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(300);
    const lg2 = await page.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); const cells = Array.from(c.querySelectorAll('.lg-cell')).map((x) => ({ l: x.querySelector('.lbl').textContent.trim(), v: x.querySelector('.val').textContent.trim() })); return { badge: c.querySelector('.badge-st').textContent, sub: c.querySelector('.lg-amt-sub').textContent, cells, collect: !!c.querySelector('.lg-acts [data-collect]') }; });
    const cv2 = (l) => (lg2.cells.find((x) => x.l === l) || {}).v;
    check(lg2.badge === '已收齐' && lg2.sub === '已收齐' && cv2('已收') === '¥2,500' && cv2('结账状态') === '已收齐' && cv2('待收') === '—' && !lg2.collect, '台账卡片同步：已收齐 ✔ 已收 ¥2,500 · 待收 — · 无收款按钮', JSON.stringify({ b: lg2.badge, 已收: cv2('已收'), 待收: cv2('待收') }));
    const payRow = lg2.cells.find((x) => /收款记录/.test(x.l)) || {};
    check(payRow.l === '收款记录（1 笔）' && /¥2,500/.test(payRow.v || '') && (payRow.v || '').indexOf(today) >= 0, '明细里有「收款记录（1 笔）」：¥2,500（' + today + '）', JSON.stringify(payRow));
    await page.evaluate(() => document.querySelector('#f-chips button[data-fst="unsettled"]').click()); await sleep(220);
    const fu2 = await page.evaluate(() => document.querySelectorAll('#ledger-cards .lg-card').length);
    await page.evaluate(() => document.querySelector('#f-chips button[data-fst="settled"]').click()); await sleep(220);
    const fs2 = await page.evaluate(() => document.querySelectorAll('#ledger-cards .lg-card').length);
    check(fu2 === 0 && fs2 === 1, '筛选：待收款 0 条、已收齐 1 条', JSON.stringify({ 待收款: fu2, 已收齐: fs2 }));
    await page.evaluate(() => { const i = document.getElementById('f-keyword'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#f-chips button[data-fst=""]').click(); }); await sleep(240);

    await page.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(320);
    const st = await page.evaluate(() => { const cards = Array.from(document.querySelectorAll('#stats-grid .stat')); const m = cards.find((c) => c.querySelector('.s-label').textContent === '当月实收'); return { val: m.querySelector('.s-val').textContent, sub: m.querySelector('.s-sub').textContent.replace(/\s+/g, ' ') }; });
    check(st.val === '¥2,500' && /合同 ¥2,500/.test(st.sub) && /未结 ¥0/.test(st.sub), '统计同步：当月实收 ¥2,500 · 合同 ¥2,500 · 未结 ¥0', st.val + ' / ' + st.sub);

    console.log('\n【4 · 其它入口：往期 0 元档期也能在台账点收款】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(250);
    await page.evaluate(() => { const i = document.getElementById('f-keyword'); i.value = '搭班'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(240);
    const z = await page.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); c.querySelector('.lg-head').click(); return { badge: c.querySelector('.badge-st').textContent, btn: !!c.querySelector('.lg-acts [data-collect]'), overdue: /逾期/.test(c.textContent) }; });
    check(z.badge === '待收款' && z.btn && !z.overdue, '往期 0 元档期：徽标「待收款」+ 可点收款，不标「逾期」', JSON.stringify(z));
    await page.evaluate(() => document.querySelector('#ledger-cards .lg-acts [data-collect]').click()); await sleep(400);
    const zs = await page.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' ') }));
    check(zs.disp === 'flex' && /待收款（金额未定）/.test(zs.info), '从台账点「收款」同样进入金额输入弹窗', '');
    await page.click('#settle-cancel'); await sleep(200);

    check(errs.length === 0, '全流程无 JS 异常', errs.slice(0, 3).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close(); await S.close();
  }

  console.log(`\n===== 0 元待收款 + 日历收款 结果：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常:', e); process.exit(1); });
