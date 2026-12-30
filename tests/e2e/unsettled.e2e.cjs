/*
 * 统计页「未结账单」端到端测试
 * 覆盖：跨年全部未收齐（含金额 0 金额未定）分组/排序/字段/收起展开/展开更多/点行编辑/点收款/空状态/手机布局
 * 运行：node tests/e2e/unsettled.e2e.cjs
 */
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const fmt = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return fmt(d); };

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  const openPage = async (w, h, mobile) => {
    const ctx = await browser.createBrowserContext(); const p = await ctx.newPage();
    await p.setViewport({ width: w, height: h, isMobile: !!mobile, hasTouch: !!mobile });
    const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(260);
    return { ctx, p, errs };
  };
  try {
    const iso = new Date().toISOString();
    const mk = (id, date, due, client, project, cat, amount, pays) => ({ id, date, dueDate: due, client, project, category: cat, amount, payments: pays || [], note: '', createdAt: iso, updatedAt: iso });
    const TODAY = fmt(new Date());
    const evs = [
      mk('o1', addDays(-10), addDays(-6), '逾期客户', '逾期甲', '拍摄', 6000),
      mk('o2', addDays(-5), addDays(-2), '部分客户', '部分乙', '会议', 4000, [{ amount: 1000, date: addDays(-1) }]),
      mk('s2', TODAY, TODAY, '今日客户', '今日丙', '拍摄', 5000),
      mk('s1', TODAY, addDays(3), '未来客户', '未来丁', '拍摄', 8000),
      mk('t2', '2023-03-10', '2023-03-10', '老账客户', '老账戊', '拍摄', 0),
      mk('t1', '2025-06-01', '2025-06-01', '新账客户', '新账己', '会议', 0),
      mk('paid', addDays(-1), addDays(-1), '已结客户', '已结庚', '拍摄', 9000, [{ amount: 9000, date: addDays(-1) }]),
    ];

    // ============ 1 · 主流程（桌面 1440） ============
    console.log('\n【1 · 未结账单卡片：分组 / 排序 / 字段】');
    const { ctx, p, errs } = await openPage(1440, 1000, false);
    await p.evaluate((evs) => {
      localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2');
      localStorage.setItem('wb_dangqi_events', JSON.stringify(evs));
    }, evs);
    await p.reload({ waitUntil: 'domcontentloaded' }); await sleep(500);
    await p.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(380);

    const init = await p.evaluate(() => {
      const card = document.getElementById('unsettled-card');
      const grid = document.getElementById('stats-grid');
      const firstChart = Array.from(document.querySelectorAll('#panel-stat .chart-card')).find((c) => c.id !== 'unsettled-card');
      const groups = Array.from(document.querySelectorAll('#unsettled-list .ug-group')).map((g) => ({ key: g.getAttribute('data-ug-group-wrap'), name: g.querySelector('.ug-name').textContent, sub: g.querySelector('.ug-sub').textContent, rows: Array.from(g.querySelectorAll('.ug-row')).map((r) => r.getAttribute('data-uid')) }));
      const r = card.getBoundingClientRect();
      return {
        exists: !!card, display: getComputedStyle(card).display, meta: document.getElementById('unsettled-meta').textContent, scope: card.querySelector('.unsettled-scope').textContent,
        afterGrid: grid.getBoundingClientRect().bottom <= r.top + 1 && r.bottom <= firstChart.getBoundingClientRect().top + 1,
        title: card.querySelector('.unsettled-title').textContent.replace(/\s+/g, ' ').trim(), groups, totalRows: document.querySelectorAll('#unsettled-list .ug-row').length,
      };
    });
    check(init.exists && init.display !== 'none' && init.afterGrid, '统计页在「统计卡片下方、柱状图上方」显示未结账单卡片', 'top=' + Math.round(init.top || 0));
    check(init.meta === '共 6 笔 · 待收 ¥22,000 · 另有 2 笔金额未定' && init.scope === '全部年份', '标题统计：共 6 笔 · 待收 ¥22,000 · 另有 2 笔金额未定（全部年份）', init.meta);
    check(init.groups.length === 3 && init.groups[0].name === '已逾期' && init.groups[0].sub === '2 笔 · 待收 ¥9,000' && init.groups[1].name === '待收款' && init.groups[1].sub === '2 笔 · 待收 ¥13,000' && init.groups[2].name === '金额未定' && init.groups[2].sub === '2 笔 · 合同 ¥0', '三组：已逾期(¥9,000) / 待收款(¥13,000) / 金额未定(合同 ¥0) 笔数与小计正确', init.groups.map((g) => g.name + ':' + g.sub).join(' | '));
    check(init.groups[0].rows.join(',') === 'o1,o2', '已逾期按逾期天数从多到少（6 天 → 2 天）', init.groups[0].rows.join(','));
    check(init.groups[1].rows.join(',') === 's2,s1', '待收款按约定回款日从近到远（今天 → 3 天后）', init.groups[1].rows.join(','));
    check(init.groups[2].rows.join(',') === 't2,t1', '金额未定按档期日期从早到晚（2023 → 2025）', init.groups[2].rows.join(','));
    check(init.totalRows === 6 && !init.groups.some((g) => g.rows.includes('paid')), '已收齐的档期不列入；跨年档期全部列出（含金额 0）', 'rows=' + init.totalRows);

    const rowsInfo = await p.evaluate(() => {
      const get = (id) => { const r = document.querySelector('#unsettled-list .ug-row[data-uid="' + id + '"]'); if (!r) return null; return { tag: r.querySelector('.ug-tag').textContent, tagCls: r.querySelector('.ug-tag').className, date: r.querySelector('.ug-date').textContent, l1: r.querySelector('.ug-line1').textContent.replace(/\s+/g, ' ').trim(), l2: r.querySelector('.ug-line2').textContent.replace(/\s+/g, ' ').trim(), cur: r.querySelectorAll('.cur').length, btn: r.querySelector('.ug-collect') ? r.querySelector('.ug-collect').textContent : '', proj: r.querySelector('.ug-proj').textContent, client: r.querySelector('.ug-client').textContent }; };
      const t = document.querySelector('#unsettled-list .ug-row[data-uid="t2"] .ug-tag');
      return { o1: get('o1'), o2: get('o2'), s2: get('s2'), s1: get('s1'), t2: get('t2'), t1: get('t1'), tbdBorder: t ? getComputedStyle(t).borderStyle : '' };
    });
    const o1 = rowsInfo.o1, o2 = rowsInfo.o2, s2 = rowsInfo.s2, s1 = rowsInfo.s1, t2 = rowsInfo.t2;
    check(o1.tag === '逾期 6 天' && /over/.test(o1.tagCls) && /逾期甲/.test(o1.l1) && /逾期客户/.test(o1.l1) && /拍摄/.test(o1.l1), '逾期行：徽标「逾期 6 天」+ 项目 + 客户 + 类型胶囊', o1.l1);
    check(/档期/.test(o1.l2) && /回款/.test(o1.l2) && /合同 ¥6,000/.test(o1.l2) && /已收 ¥0/.test(o1.l2) && /待收 ¥6,000/.test(o1.l2), '逾期行第二排：档期 / 回款 / 合同 / 已收 / 待收', o1.l2);
    check(o2.tag === '逾期 2 天' && /合同 ¥4,000/.test(o2.l2) && /已收 ¥1,000/.test(o2.l2) && /待收 ¥3,000/.test(o2.l2), '部分收款行：逾期 2 天 · 合同 ¥4,000 · 已收 ¥1,000 · 待收 ¥3,000', o2.l2);
    check(s2.tag === '今天到期' && /soon/.test(s2.tagCls) && s1.tag === '3 天后到期', '待收款行：今天到期 / 3 天后到期', s2.tag + ' / ' + s1.tag);
    check(t2.tag === '金额未定' && /tbd/.test(t2.tagCls) && rowsInfo.tbdBorder === 'dashed' && /合同金额未填（待补录）/.test(t2.l2) && !/待收 ¥0/.test(t2.l2) && !/合同 ¥0/.test(t2.l2), '金额未定行：虚线徽标 + 「合同金额未填（待补录）」，不出现 合同 ¥0 / 待收 ¥0', t2.l2);
    check(/^\d{2}-\d{2} 周[一二三四五六日]$/.test(t2.date) && !/周周/.test(t2.date) && t2.date.indexOf('03-10') === 0, '金额未定行日期显示档期日期（月-日 周X，无重复「周」字）', t2.date);
    check(o1.cur > 0 && o1.btn === '收款' && t2.btn === '收款', '金额使用小号 ¥（.cur）；每行都有「收款」按钮（金额未定行也有）', 'cur=' + o1.cur);

    // ============ 2 · 点行打开编辑表单 ============
    console.log('\n【2 · 行点击 → 编辑表单；收款按钮 → 记录收款】');
    await p.evaluate(() => document.querySelector('#unsettled-list .ug-row[data-uid="o1"]').click()); await sleep(450);
    const ed = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('form-mask')).display, title: document.getElementById('form-title').textContent, proj: document.getElementById('f-project').value, client: document.getElementById('f-client').value, amt: document.getElementById('f-amount').value }));
    check(ed.disp === 'flex' && ed.title === '编辑档期' && ed.proj === '逾期甲' && ed.client === '逾期客户' && ed.amt === '6000', '点击行 → 打开该档期的「编辑档期」表单（带入项目/客户/金额）', JSON.stringify(ed));
    await p.click('#form-cancel'); await sleep(300);

    // 点 o2 收款：预填待收 3000
    await p.click('#unsettled-list .ug-row[data-uid="o2"] .ug-collect'); await sleep(450);
    const co = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' '), val: document.getElementById('settle-amount-input').value }));
    check(co.disp === 'flex' && /待收\s*¥3,000/.test(co.info) && co.val === '3000', '点「收款」→ 记录收款弹窗，待收 ¥3,000、金额预填 3000', co.info.slice(-36));
    await p.click('#settle-ok'); await sleep(600);
    const afterO2 = await p.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 'o2'); return { meta: document.getElementById('unsettled-meta').textContent, groups: Array.from(document.querySelectorAll('#unsettled-list .ug-group')).map((g) => ({ key: g.getAttribute('data-ug-group-wrap'), sub: g.querySelector('.ug-sub').textContent })), gone: !document.querySelector('#unsettled-list .ug-row[data-uid="o2"]'), pays: e.payments.length, settled: e.isSettled, toast: (document.getElementById('toast-root') || {}).textContent || '' }; });
    check(afterO2.gone && afterO2.pays === 2 && afterO2.settled === true, '确认收款后 o2 已收齐并移出未结列表（收款记录 2 笔）', afterO2.toast);
    check(afterO2.meta === '共 5 笔 · 待收 ¥19,000 · 另有 2 笔金额未定' && afterO2.groups[0].sub === '1 笔 · 待收 ¥6,000', '合计与分组小计即时刷新：共 5 笔 · 待收 ¥19,000 · 另有 2 笔金额未定；已逾期 1 笔 · ¥6,000', afterO2.meta);

    // 点金额未定行收款：待收款（金额未定），输入 1500
    await p.click('#unsettled-list .ug-row[data-uid="t1"] .ug-collect'); await sleep(450);
    const ct = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' '), val: document.getElementById('settle-amount-input').value, ph: document.getElementById('settle-amount-input').placeholder }));
    check(ct.disp === 'flex' && /待收款（金额未定）/.test(ct.info) && ct.val === '' && /请输入本次收款金额/.test(ct.ph), '金额未定行点「收款」→ 待收显示「待收款（金额未定）」、输入框为空', ct.info.slice(-24));
    await p.click('#settle-amount-input'); await p.type('#settle-amount-input', '1500');
    await p.click('#settle-ok'); await sleep(650);
    const afterT1 = await p.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 't1'); return { meta: document.getElementById('unsettled-meta').textContent, groups: Array.from(document.querySelectorAll('#unsettled-list .ug-group')).map((g) => ({ key: g.getAttribute('data-ug-group-wrap'), sub: g.querySelector('.ug-sub').textContent })), gone: !document.querySelector('#unsettled-list .ug-row[data-uid="t1"]'), pays: e.payments, settled: e.isSettled }; });
    check(afterT1.gone && afterT1.settled === true && afterT1.pays.length === 1 && afterT1.pays[0].amount === 1500, '输入 1500 确认 → 金额未定档期收齐（记录 1 笔 ¥1,500）并移出', JSON.stringify(afterT1.pays));
    check(afterT1.meta === '共 4 笔 · 待收 ¥19,000 · 另有 1 笔金额未定' && afterT1.groups.find((g) => g.key === 'tbd').sub === '1 笔 · 合同 ¥0', '金额未定组剩 1 笔 · 合同 ¥0；顶部合计同步', afterT1.meta);

    // ============ 3 · 分组折叠 / 展开 ============
    console.log('\n【3 · 分组折叠 / 展开】');
    await p.click('#unsettled-list .ug-head[data-ug-group="soon"]'); await sleep(250);
    const col = await p.evaluate(() => { const g = document.querySelector('#unsettled-list .ug-group[data-ug-group-wrap="soon"]'); return { cls: g.className, disp: getComputedStyle(g.querySelector('.ug-body')).display, aria: g.querySelector('.ug-head').getAttribute('aria-expanded') }; });
    check(/collapsed/.test(col.cls) && col.disp === 'none' && col.aria === 'false', '点分组标题 → 折叠该组（隐藏行、箭头收起）', JSON.stringify(col));
    await p.click('#unsettled-list .ug-head[data-ug-group="soon"]'); await sleep(250);
    const exp = await p.evaluate(() => { const g = document.querySelector('#unsettled-list .ug-group[data-ug-group-wrap="soon"]'); return { cls: g.className, rows: g.querySelectorAll('.ug-row').length }; });
    check(!/collapsed/.test(exp.cls) && exp.rows === 2, '再点一次 → 重新展开（2 行可见）', JSON.stringify(exp));
    check(errs.length === 0, '主流程无 JS 异常', errs.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();

    // ============ 4 · 超过 15 条：默认每组只显示前 5 条 + 展开全部 ============
    console.log('\n【4 · 超过 15 条：默认每组前 5 条 + 展开全部 / 收起】');
    {
      const { ctx: c2, p: p2, errs: e2 } = await openPage(1440, 1000, false);
      const many = [];
      for (let i = 1; i <= 16; i++) many.push(mk('n' + i, '2024-01-' + pad(i), '2024-01-' + pad(i), '客户' + i, '未定项目' + i, '拍摄', 0));
      await p2.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, many);
      await p2.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p2.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
      const m0 = await p2.evaluate(() => ({ rows: document.querySelectorAll('#unsettled-list .ug-row').length, more: document.querySelector('#unsettled-list .ug-more') ? document.querySelector('#unsettled-list .ug-more').textContent : '', sub: document.querySelector('#unsettled-list .ug-sub').textContent, meta: document.getElementById('unsettled-meta').textContent }));
      check(m0.rows === 5 && m0.more === '展开全部 16 条' && m0.sub === '16 笔 · 合同 ¥0' && /另有 16 笔金额未定/.test(m0.meta), '16 条金额未定：默认只显示前 5 条 + 「展开全部 16 条」', JSON.stringify({ rows: m0.rows, more: m0.more }));
      await p2.click('#unsettled-list .ug-more'); await sleep(300);
      const m1 = await p2.evaluate(() => ({ rows: document.querySelectorAll('#unsettled-list .ug-row').length, more: document.querySelector('#unsettled-list .ug-more') ? document.querySelector('#unsettled-list .ug-more').textContent : '' }));
      check(m1.rows === 16 && m1.more === '收起（只看前 5 条）', '点「展开全部」→ 16 行全显示，按钮变「收起（只看前 5 条）」', JSON.stringify(m1));
      await p2.click('#unsettled-list .ug-more'); await sleep(300);
      const m2 = await p2.evaluate(() => document.querySelectorAll('#unsettled-list .ug-row').length);
      check(m2 === 5, '点「收起」→ 回到 5 行', 'rows=' + m2);
      check(e2.length === 0, '多条流程无 JS 异常', '');
      await c2.close();
    }

    // ============ 5 · 空状态 ============
    console.log('\n【5 · 空状态（无档期 / 全部已结清）】');
    {
      const { ctx: c3, p: p3 } = await openPage(1280, 900, false);
      await p3.evaluate(() => { localStorage.clear(); }); await p3.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p3.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(320);
      const s0 = await p3.evaluate(() => ({ hero: !document.getElementById('stat-empty').hidden, card: getComputedStyle(document.getElementById('unsettled-card')).display }));
      check(s0.hero && s0.card === 'none', '没有任何档期：整页只显示引导卡，未结账单卡片隐藏', JSON.stringify(s0));
      await c3.close();
    }
    {
      const { ctx: c4, p: p4 } = await openPage(1280, 900, false);
      await p4.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, [mk('only', addDays(-1), addDays(-1), '已结客户', '已结项目', '拍摄', 5000, [{ amount: 5000, date: addDays(-1) }])]);
      await p4.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p4.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(320);
      const s1 = await p4.evaluate(() => ({ card: getComputedStyle(document.getElementById('unsettled-card')).display, empty: document.querySelector('#unsettled-list .ug-empty') ? document.querySelector('#unsettled-list .ug-empty').textContent : '', meta: document.getElementById('unsettled-meta').textContent, rows: document.querySelectorAll('#unsettled-list .ug-row').length }));
      check(s1.card !== 'none' && s1.empty === '全部已结清，暂无未结账单' && s1.meta === '' && s1.rows === 0, '全部已结清：卡片仍在，显示「全部已结清，暂无未结账单」', s1.empty);
      await c4.close();
    }

    // ============ 6 · 手机端布局（390） ============
    console.log('\n【6 · 手机端 390px 布局】');
    {
      const { ctx: c5, p: p5, errs: e5 } = await openPage(390, 844, true);
      await p5.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, evs.slice(0, 6));
      await p5.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p5.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
      const mo = await p5.evaluate(() => {
        document.getElementById('unsettled-card').scrollIntoView({ block: 'start' });
        const rows = Array.from(document.querySelectorAll('#unsettled-list .ug-row'));
        const btns = rows.map((r) => r.querySelector('.ug-collect').getBoundingClientRect());
        const r0 = rows[0].getBoundingClientRect();
        return { n: rows.length, btnW: Math.round(btns[0].width), btnH: Math.round(btns[0].height), rowH: Math.round(r0.height), rowW: Math.round(r0.width), overflow: document.documentElement.scrollWidth > window.innerWidth + 1, wrapDisp: getComputedStyle(rows[0]).flexWrap };
      });
      check(!mo.overflow && mo.n === 6 && mo.wrapDisp === 'wrap', '手机端：无横向溢出，行内换行（6 条全部列出）', JSON.stringify({ overflow: mo.overflow, wrap: mo.wrapDisp, n: mo.n }));
      check(mo.btnW >= 300 && mo.btnH >= 40 && mo.rowH >= 100, '手机端「收款」按钮为通栏大按钮（宽 ' + mo.btnW + 'px、高 ' + mo.btnH + 'px），行高 ' + mo.rowH + 'px', '');
      check(e5.length === 0, '手机端无 JS 异常', '');
      await c5.close();
    }
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n===== 未结账单 结果：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常:', e); process.exit(1); });
