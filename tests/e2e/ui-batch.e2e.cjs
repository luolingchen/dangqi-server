#!/usr/bin/env node
/**
 * UI 增强批端到端测试（第一批 + 第二批）
 *  1 桌面双栏 Dashboard + 月历一屏可见       2 移动端 Bottom Sheet
 *  3 台账筛选 chips + 合计行 + 清除筛选        4 空状态（月历/统计/台账）
 *  5 数字等宽 tabular-nums                   6 暗色底色收敛（静态检查在 deploy.test）
 *  7 带农历的日期滚轮选择器 + 快捷日期          8 表单两列 + 实时小结
 *  9 动效（切月方向 class / 面板淡入）         10 主题四态 + 跟随系统
 * 11 打印样式
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const rel = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    // ================= 1 · 空状态 =================
    console.log('\n【1 · 空状态（新用户）】');
    {
      const ctx0 = await browser.createBrowserContext(); const p0 = await ctx0.newPage(); await p0.setViewport({ width: 1280, height: 800 });
      const errs0 = []; p0.on('pageerror', (e) => errs0.push(e.message));
      await p0.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(400);
      const empty = await p0.evaluate(() => ({ calEmpty: !document.getElementById('cal-empty').hidden, calBtn: !!document.getElementById('empty-new'), title: document.getElementById('cal-empty-title').textContent }));
      check(empty.calEmpty && empty.calBtn, '空状态·月历：显示引导卡 + 「新建第一条档期」按钮', JSON.stringify(empty));
      await p0.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(250);
      const emptyL = await p0.evaluate(() => ({ txt: document.getElementById('ledger-cards').textContent, btn: !!document.querySelector('#ledger-cards [data-empty-new]') }));
      check(emptyL.btn && /还没有档期记录/.test(emptyL.txt), '空状态·台账：显示引导文案 + 新建按钮', emptyL.txt.replace(/\s+/g, ' ').slice(0, 40));
      await p0.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(250);
      const emptyS = await p0.evaluate(() => ({ hero: !document.getElementById('stat-empty').hidden, grid: getComputedStyle(document.getElementById('stats-grid')).display, charts: Array.from(document.querySelectorAll('#panel-stat .chart-card')).map((c) => getComputedStyle(c).display) }));
      check(emptyS.hero && emptyS.grid === 'none' && emptyS.charts.every((d) => d === 'none'), '空状态·统计：只显示引导卡，隐藏 0 值卡片与空图表', JSON.stringify(emptyS));
      await p0.click('#stat-empty [data-empty-new]'); await sleep(400);
      const fm0 = await p0.evaluate(() => ({ open: getComputedStyle(document.getElementById('form-mask')).display, date: document.getElementById('f-date').value, title: document.getElementById('form-title').textContent }));
      check(fm0.open !== 'none' && fm0.title === '新建档期' && /^\d{4}-\d{2}-\d{2}$/.test(fm0.date), '空状态按钮 → 打开新建表单（日期默认今天）', JSON.stringify(fm0));
      check(errs0.length === 0, '空状态流程无 JS 异常', errs0.slice(0, 2).join('|') || '0 条');
      await ctx0.close();
    }

    // ================= 有数据场景 =================
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport({ width: 1440, height: 900 });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250);
    const iso = new Date().toISOString();
    const mk = (id, n, client, project, amount, pay, note) => { const d = rel(n); return { id, date: d, dueDate: d, client, project, category: '拍摄', amount, payments: pay ? [{ amount: pay, date: d }] : [], note: note || '', createdAt: iso, updatedAt: iso }; };
    await page.evaluate((evs, cat) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(cat)); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    }, [mk('e1', -3, '王女士', '婚礼跟拍', 12000, 12000, '含三机位'), mk('e2', 2, '星河文化传媒', '品牌发布会', 8000, 0, '需要提前踩点'), mk('e3', 3, '李先生', '宝宝宴', 3000, 0, ''), mk('e4', -1, '晨溪宴', '寿宴', 5000, 5000, ''), mk('e5', 4, '蓝海科技', '年度会议', 0, 0, '搭班')], ['拍摄', '商演', '会议']);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);

    console.log('\n【2 · 桌面双栏 Dashboard + 侧栏小结 + 切月动效】');
    const two = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const cc = r('.cal-card'), td = r('.today-box'), rm = r('.remind-box'), ss = r('.side-summary');
      return { disp: getComputedStyle(document.querySelector('.cal-layout')).display, sideBySide: Math.abs(cc.top - td.top) < 2 && td.left >= cc.right - 1, cardBottom: Math.round(cc.bottom), vh: innerHeight, cell: Math.round(document.querySelector('.cell:not(.other)').getBoundingClientRect().width), cellH: Math.round(document.querySelector('.cell:not(.other)').getBoundingClientRect().height), sideOrder: td.bottom <= rm.top + 1 && rm.bottom <= ss.top + 1, summaryTxt: document.getElementById('side-summary').textContent.replace(/\s+/g, ' ') };
    });
    check(two.disp === 'grid' && two.sideBySide, '桌面双栏：左侧月历 + 右侧「今天要处理 / 临近未结 / 本月小结」并排', 'cell=' + two.cell + '×' + two.cellH);
    check(two.sideOrder && /实收/.test(two.summaryTxt) && /未结/.test(two.summaryTxt) && /档期/.test(two.summaryTxt), '右栏顺序正确，本月小结含 实收 / 未结 / 档期', two.summaryTxt.slice(0, 70));
    check(two.cardBottom <= two.vh, '1440×900 下整月月历一屏可见（卡片底 ' + two.cardBottom + ' ≤ 视口 ' + two.vh + '）', '');
    const anim = await page.evaluate(() => { const g = document.getElementById('cal-grid'); document.getElementById('next-month').click(); const a = g.className; document.getElementById('prev-month').click(); const b = g.className; return { a, b }; });
    check(/cal-in-next/.test(anim.a) && /cal-in-prev/.test(anim.b), '切月方向动效：下一月 cal-in-next / 上一月 cal-in-prev', JSON.stringify(anim));
    await sleep(320);
    const tn = await page.evaluate(() => ({ amt: document.querySelector('.lg-amt') ? getComputedStyle(document.querySelector('.lg-amt')).fontVariantNumeric : '', body: getComputedStyle(document.body).fontVariantNumeric }));
    check(/tabular-nums/.test(tn.body) || /tabular-nums/.test(tn.amt), '数字等宽 tabular-nums 已应用', JSON.stringify(tn));
    await page.evaluate(() => document.getElementById('ss-to-stat').click()); await sleep(280);
    check(await page.evaluate(() => document.getElementById('panel-stat').classList.contains('active')), '侧栏「查看统计」→ 切到统计面板', '');

    console.log('\n【3 · 台账：筛选 chips + 合计行 + 清除筛选】');
    await page.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(320);
    const f0 = await page.evaluate(() => ({ chips: document.querySelectorAll('#f-chips button').length, count: document.getElementById('ledger-count').textContent }));
    const c0 = f0.count.replace(/\s+/g, '');
    check(f0.chips === 3 && /共5条/.test(c0) && /合同¥28,000/.test(c0) && /已收¥17,000/.test(c0) && /待收¥11,000/.test(c0), '台账合计行：共 5 条 · 合同 ¥28,000 · 已收 ¥17,000 · 待收 ¥11,000；状态 chips 为 全部/待收款/已收齐（3 个）', f0.count);
    await page.evaluate(() => document.querySelector('#f-chips button[data-fst="unsettled"]').click()); await sleep(220);
    const fU = await page.evaluate(() => ({ n: document.querySelectorAll('#ledger-cards .lg-card').length, count: document.getElementById('ledger-count').textContent }));
    check(fU.n === 3 && /共 3 条/.test(fU.count), '点「待收款」chip → 显示 3 条待收款（含合同金额 0 的蓝海科技），合计同步', fU.count);
    await page.evaluate(() => { const i = document.getElementById('f-keyword'); i.value = '踩点'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(220);
    const fK = await page.evaluate(() => ({ n: document.querySelectorAll('#ledger-cards .lg-card').length, txt: document.getElementById('ledger-cards').textContent }));
    check(fK.n === 1 && /星河文化传媒/.test(fK.txt), '搜索可匹配备注（「踩点」→ 命中星河文化传媒）', 'n=' + fK.n);
    await page.evaluate(() => { const i = document.getElementById('f-keyword'); i.value = '不存在的关键词'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(220);
    const fE = await page.evaluate(() => ({ btn: !!document.querySelector('#ledger-cards [data-clear-filters]'), txt: document.getElementById('ledger-cards').textContent }));
    check(fE.btn && /没有符合筛选条件/.test(fE.txt), '筛选无结果 → 显示引导 + 「清除全部筛选」按钮', '');
    await page.evaluate(() => document.querySelector('#ledger-cards [data-clear-filters]').click()); await sleep(240);
    const fC = await page.evaluate(() => ({ n: document.querySelectorAll('#ledger-cards .lg-card').length, kw: document.getElementById('f-keyword').value, on: document.querySelector('#f-chips button.on').getAttribute('data-fst') }));
    check(fC.n === 5 && fC.kw === '' && fC.on === '', '点「清除全部筛选」→ 恢复 5 条、关键词清空、chips 回到「全部」', JSON.stringify(fC));

    console.log('\n【4 · 表单两列 + 日期按钮（带农历）+ 实时小结 + 日期滚轮】');
    await page.evaluate(() => { const b = document.querySelector('#ledger-cards [data-edit="e3"]'); b.closest('.lg-card').querySelector('.lg-head').click(); });
    await sleep(220);
    await page.evaluate(() => document.querySelector('#ledger-cards [data-edit="e3"]').click()); await sleep(380);
    const fm1 = await page.evaluate(() => { const grid = document.querySelector('.form-grid'); const cs = getComputedStyle(grid); const cols = cs.gridTemplateColumns.split(/\s+/).filter(Boolean).length; return { cols, dt: document.getElementById('f-date-text').textContent, dl: document.getElementById('f-date-lunar').textContent, due: document.getElementById('f-due-lunar').textContent, sum: document.getElementById('form-sum').textContent.replace(/\s+/g, ' '), minH: Math.round(document.querySelector('.date-btn').getBoundingClientRect().height) }; });
    check(fm1.cols === 2, '桌面端表单两列布局', 'cols=' + fm1.cols);
    check(/\d+月\d+日 周[一二三四五六日]/.test(fm1.dt) && /^农历/.test(fm1.dl), '档期日期按钮显示「' + fm1.dt + ' · ' + fm1.dl + '」', 'height=' + fm1.minH);
    check(fm1.due === '同档期日期' && /待收/.test(fm1.sum) && /¥3,000/.test(fm1.sum), '回款日默认同档期日期；表单实时小结显示待收与状态', fm1.sum);
    await page.evaluate(() => { const a = document.getElementById('f-amount'); a.value = '5000'; a.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(160);
    const s1 = await page.evaluate(() => document.getElementById('form-sum').textContent.replace(/\s+/g, ' '));
    await page.evaluate(() => { const a = document.getElementById('f-amount'); a.value = '0'; a.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(160);
    const s2 = await page.evaluate(() => document.getElementById('form-sum').textContent.replace(/\s+/g, ' '));
    check(/待收 ¥5,000/.test(s1), '金额改 5000 → 实时小结「已收 ¥0 · 待收 ¥5,000 · 待收」', s1);
    check(/待收款/.test(s2) && !/无需收款/.test(s2), '金额改 0 且无收款 → 实时小结显示「待收款」（不再显示无需收款）', s2);
    await page.evaluate(() => { const a = document.getElementById('f-amount'); a.value = '3000'; a.dispatchEvent(new Event('input', { bubbles: true })); });

    await page.click('#f-date-btn'); await sleep(380);
    const w0 = await page.evaluate(() => ({ show: document.getElementById('wheel-drawer').classList.contains('show'), title: document.getElementById('wheel-title').textContent, prev: document.getElementById('wheel-preview').textContent, quick: document.querySelectorAll('#wheel-quick button').length }));
    check(w0.show && w0.title === '选择档期日期' && /周[一二三四五六日]/.test(w0.prev) && /农历/.test(w0.prev) && w0.quick === 4, '点日期按钮 → 滚轮选择器：标题「选择档期日期」、公历+农历预览、4 个快捷日期（今天/明天/本周六/下周六）', w0.prev);
    await page.evaluate(() => document.querySelector('#wheel-quick button[data-wq="tomorrow"]').click()); await sleep(320);
    const tomorrow = rel(1);
    const tp = tomorrow.split('-').map(Number);
    const expLunar = await page.evaluate((d) => { const [Y, M, D] = d.split('-').map(Number); const lu = window.solarToLunar(Y, M, D); return lu ? lu.text : ''; }, tomorrow);
    const w1 = await page.evaluate(() => document.getElementById('wheel-preview').textContent);
    check(w1.indexOf(tp[1] + '月' + tp[2] + '日') >= 0 && w1.indexOf('农历' + expLunar) >= 0, '点「明天」→ 滚轮跳到明天，预览同步更新（' + w1 + '）', '');
    await page.click('#wheel-ok'); await sleep(380);
    const w2 = await page.evaluate(() => ({ v: document.getElementById('f-date').value, text: document.getElementById('f-date-text').textContent, lunar: document.getElementById('f-date-lunar').textContent, due: document.getElementById('f-due').value, show: document.getElementById('wheel-drawer').classList.contains('show') }));
    check(w2.v === tomorrow && w2.due === tomorrow && !w2.show && /\d+月\d+日/.test(w2.text) && /^农历/.test(w2.lunar), '确定 → 档期日期回填为明天（公历/农历同步），回款日自动跟随', JSON.stringify({ v: w2.v, t: w2.text, l: w2.lunar }));
    await page.click('#f-due-btn'); await sleep(320);
    const dTitle = await page.evaluate(() => document.getElementById('wheel-title').textContent);
    check(dTitle === '选择约定回款日', '点约定回款日按钮 → 标题「选择约定回款日」', dTitle);
    await page.click('#wheel-cancel'); await sleep(220);
    await page.click('#form-cancel'); await sleep(260);

    console.log('\n【5 · 主题四态 + 跟随系统】');
    const seq = [];
    for (let i = 0; i < 4; i++) { await page.click('#btn-theme'); await sleep(130); seq.push(await page.evaluate(() => ({ attr: document.documentElement.getAttribute('data-theme'), stored: localStorage.getItem('wb_dangqi_theme'), title: document.getElementById('btn-theme').title, meta: document.querySelector('meta[name="theme-color"]').content }))); }
    check(seq[0].stored === 'light' && seq[1].stored === 'dark' && seq[2].stored === 'auto' && seq[3].stored === 'warm', '主题四态循环：米黄 → 纯白 → 暗色 → 跟随系统 → 米黄', seq.map((x) => x.stored).join('→'));
    check(seq[1].meta === '#0f1013' && seq[0].meta === '#a6631c', '暗色时状态栏 theme-color=#0f1013，其余为品牌棕金', seq[0].meta + ' / ' + seq[1].meta);
    await page.click('#btn-theme'); await sleep(100); await page.click('#btn-theme'); await sleep(100); await page.click('#btn-theme'); await sleep(160); // → auto
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await sleep(280);
    const autoDark = await page.evaluate(() => ({ stored: localStorage.getItem('wb_dangqi_theme'), attr: document.documentElement.getAttribute('data-theme'), meta: document.querySelector('meta[name="theme-color"]').content }));
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await sleep(280);
    const autoLight = await page.evaluate(() => ({ attr: document.documentElement.getAttribute('data-theme'), meta: document.querySelector('meta[name="theme-color"]').content }));
    check(autoDark.stored === 'auto' && autoDark.attr === 'dark' && autoDark.meta === '#0f1013' && autoLight.attr === 'warm' && autoLight.meta === '#a6631c', '跟随系统（auto）：系统深色→暗色，系统浅色→米黄，状态栏色同步', JSON.stringify({ dark: autoDark.attr, light: autoLight.attr }));

    console.log('\n【6 · 移动端 Bottom Sheet】');
    await page.setViewport({ width: 390, height: 844 }); await sleep(220);
    await page.evaluate(() => document.querySelector('.nav button[data-tab="cal"]').click()); await sleep(260);
    // 手机上 chips 横向可滑（先验证再切走）
    await page.evaluate(() => document.querySelector('.cell:not(.other)').click()); await sleep(380);
    await page.click('#drawer-new'); await sleep(420);
    const sheet = await page.evaluate(() => { const m = document.querySelector('#form-mask .modal'); const cs = getComputedStyle(m); const r = m.getBoundingClientRect(); const mf = document.querySelector('#form-mask .mf'); const mfs = getComputedStyle(mf); return { radiusTop: cs.borderTopLeftRadius, radiusBottom: cs.borderBottomLeftRadius, bottom: Math.round(r.bottom), vh: innerHeight, width: Math.round(r.width), mfPos: mfs.position, grip: getComputedStyle(m, '::before').content }; });
    check(sheet.radiusTop === '20px' && sheet.radiusBottom === '0px' && sheet.bottom === sheet.vh && sheet.width === 390, '移动端新建/编辑弹窗为底部抽屉：顶圆角 20px、贴视口底、满宽', JSON.stringify({ r: sheet.radiusTop, b: sheet.bottom, w: sheet.width }));
    check(sheet.mfPos === 'sticky' && sheet.grip && sheet.grip !== 'none', '底部按钮栏 sticky 粘底，顶部有拖动条', 'mf=' + sheet.mfPos + ' grip=' + sheet.grip);
    // 表单日期按钮也在抽屉里可用（mobile f-date-btn）
    const mForm = await page.evaluate(() => ({ col: getComputedStyle(document.querySelector('.form-grid')).gridTemplateColumns.split(/\s+/).filter(Boolean).length, text: document.getElementById('f-date-text').textContent }));
    check(mForm.col === 1 && /\d+月\d+日/.test(mForm.text), '手机端表单单列排布，日期按钮带农历信息', 'cols=' + mForm.col);
    await page.click('#form-cancel'); await sleep(300);

    console.log('\n【7 · 打印样式】');
    await page.setViewport({ width: 1440, height: 900 }); await sleep(180);
    await page.emulateMediaType('print');
    const pr = await page.evaluate(() => ({ header: getComputedStyle(document.querySelector('header.app')).display, nav: getComputedStyle(document.querySelector('.nav')).display, titleDisp: getComputedStyle(document.getElementById('print-title-cal')).display, titleTxt: document.getElementById('print-title-cal').textContent, panelCal: getComputedStyle(document.getElementById('panel-cal')).display, cellBg: getComputedStyle(document.querySelector('.cell:not(.other)')).backgroundColor }));
    await page.emulateMediaType('screen');
    check(pr.header === 'none' && pr.nav === 'none' && pr.titleDisp !== 'none' && /\d{4}年\d{2}月 日程表/.test(pr.titleTxt) && pr.panelCal !== 'none', '打印样式：隐藏页头/导航等，显示「' + pr.titleTxt + '」，月历保留', JSON.stringify({ header: pr.header, nav: pr.nav }));
    check(/rgb\(255, 255, 255\)/.test(pr.cellBg), '打印时格子背景转白底', pr.cellBg);

    check(errs.length === 0, '全流程无未捕获 JS 异常', errs.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close();
    await S.close();
  }
  console.log(`\nUI 增强批结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
