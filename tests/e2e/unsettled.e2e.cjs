/*
 * 统计页「未结账单」端到端测试（精简展示 + 截至今天）
 * 展示：每行只显示 日期 · 客户 · 金额（+ 收款按钮），完整信息在行 title / 编辑表单
 * 范围：只列截至今天（含今天）已到期/已发生的未结档期；回款日或档期日期在未来的不显示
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
      mk('o1', addDays(-12), addDays(-6), '逾期客户', '逾期甲', '拍摄', 6000),
      mk('o2', addDays(-8), addDays(-2), '部分客户', '部分乙', '会议', 4000, [{ amount: 1000, date: addDays(-1) }]),
      mk('s2', TODAY, TODAY, '今日客户', '今日丙', '拍摄', 5000),
      mk('s1', TODAY, addDays(3), '未来客户', '未来丁', '拍摄', 8000),          // 回款日在未来 → 不显示
      mk('tf', addDays(5), addDays(5), '未来零元', '未来零元项目', '会议', 0),  // 档期日期在未来 → 不显示
      mk('t2', '2023-03-10', '2023-03-10', '老账客户', '老账戊', '拍摄', 0),
      mk('t1', '2025-06-01', '2025-06-01', '新账客户', '新账己', '会议', 0),
      mk('paid', addDays(-1), addDays(-1), '已结客户', '已结庚', '拍摄', 9000, [{ amount: 9000, date: addDays(-1) }]),
    ];

    // ============ 1 · 主流程（桌面 1440） ============
    console.log('\n【1 · 未结账单卡片：分组 / 排序 / 只显示 日期·客户·金额 / 未来不显示】');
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
        groups, allRowIds: Array.from(document.querySelectorAll('#unsettled-list .ug-row')).map((x) => x.getAttribute('data-uid')),
        leftover: document.querySelectorAll('#unsettled-list .ug-tag, #unsettled-list .ug-proj, #unsettled-list .ug-line1, #unsettled-list .ug-line2, #unsettled-list .ug-money, #unsettled-list .cat-chip').length,
      };
    });
    check(init.exists && init.display !== 'none' && init.afterGrid, '统计页在「统计卡片下方、柱状图上方」显示未结账单卡片', '');
    check(init.scope === '截至今天 · 全部年份', '右上角标注「截至今天 · 全部年份」', init.scope);
    check(init.meta === '共 5 笔 · 待收 ¥14,000 · 另有 2 笔金额未定', '标题统计：共 5 笔 · 待收 ¥14,000 · 另有 2 笔金额未定', init.meta);
    check(init.groups.length === 3 && init.groups[0].name === '已逾期' && init.groups[0].sub === '2 笔 · 待收 ¥9,000' && init.groups[1].name === '今天到期' && init.groups[1].sub === '1 笔 · 待收 ¥5,000' && init.groups[2].name === '金额未定' && init.groups[2].sub === '2 笔 · 合同 ¥0', '三组：已逾期(2 笔 ¥9,000) / 今天到期(1 笔 ¥5,000) / 金额未定(2 笔 合同 ¥0)', init.groups.map((g) => g.name + ':' + g.sub).join(' | '));
    check(init.groups[0].rows.join(',') === 'o1,o2', '已逾期按逾期天数从多到少（6 天 → 2 天）', init.groups[0].rows.join(','));
    check(init.groups[1].rows.join(',') === 's2', '今天到期组只有今天回款的 1 条', init.groups[1].rows.join(','));
    check(init.groups[2].rows.join(',') === 't2,t1', '金额未定按档期日期从早到晚（2023 → 2025）', init.groups[2].rows.join(','));
    check(init.allRowIds.join(',') === 'o1,o2,s2,t2,t1', '未来回款日(s1)/未来 0 元(tf)/已收齐(paid) 都不显示；跨年历史 0 元账单仍列出', init.allRowIds.join(','));
    check(init.leftover === 0, '行内不再有徽标 / 项目 / 类型胶囊 / 第二排明细等旧元素', 'leftover=' + init.leftover);

    const rowsInfo = await p.evaluate(() => {
      const get = (id) => {
        const r = document.querySelector('#unsettled-list .ug-row[data-uid="' + id + '"]'); if (!r) return null;
        const btn = r.querySelector('.ug-collect');
        return {
          date: r.querySelector('.ug-date').textContent, client: r.querySelector('.ug-client').textContent,
          amt: r.querySelector('.ug-amt').textContent, amtCls: r.querySelector('.ug-amt').className, cur: r.querySelectorAll('.cur').length,
          btn: btn ? btn.textContent : '', btnH: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
          title: r.getAttribute('title') || '', kids: Array.from(r.children).map((c) => c.className.split(' ')[0]).join(','), rowH: Math.round(r.getBoundingClientRect().height),
        };
      };
      return { o1: get('o1'), o2: get('o2'), s2: get('s2'), t2: get('t2'), t1: get('t1') };
    });
    const o1 = rowsInfo.o1, o2 = rowsInfo.o2, s2 = rowsInfo.s2, t2 = rowsInfo.t2, t1 = rowsInfo.t1;
    check(o1.kids === 'ug-date,ug-client,ug-amt,ug-collect' && o1.date === addDays(-6) && o1.client === '逾期客户' && o1.amt === '¥6,000' && o1.btn === '收款' && o1.btnH >= 40, '每行只有 4 个元素：日期 / 客户 / 金额 / 收款按钮（o1: ' + o1.date + ' · ' + o1.client + ' · ' + o1.amt + '）', o1.kids);
    check(o1.cur > 0 && /c-amber/.test(o1.amtCls), '金额为待收余额（琥珀色 + 小号 ¥）', o1.amtCls);
    check(o2.date === addDays(-2) && o2.client === '部分客户' && o2.amt === '¥3,000', '部分收款 o2：金额显示待收余额 ¥3,000（不是合同 ¥4,000）', o2.date + ' ' + o2.amt);
    check(/逾期甲/.test(o1.title) && /档期 /.test(o1.title) && /回款 /.test(o1.title) && /合同 ¥6,000/.test(o1.title) && /已收 ¥0/.test(o1.title) && /待收 ¥6,000/.test(o1.title), '完整信息保留在行 title 悬停提示（项目/档期/回款/合同/已收/待收）', o1.title.slice(0, 60));
    check(/部分乙/.test(o2.title) && /合同 ¥4,000/.test(o2.title) && /已收 ¥1,000/.test(o2.title) && /待收 ¥3,000/.test(o2.title), 'o2 title 含 项目 / 合同 ¥4,000 / 已收 ¥1,000 / 待收 ¥3,000', '');
    check(s2.date === TODAY && s2.client === '今日客户' && s2.amt === '¥5,000', '今天到期 s2：日期为今天 ' + TODAY + ' · 今日客户 · ¥5,000', s2.date + ' ' + s2.amt);
    check(t2.date === '2023-03-10' && t2.client === '老账客户' && t2.amt === '金额未定' && /tbd/.test(t2.amtCls) && t2.cur === 0 && t1.date === '2025-06-01', '金额未定行：日期=档期日期、客户、金额显示灰色「金额未定」', t2.date + ' ' + t2.client + ' ' + t2.amt);
    check(t2.btn === '收款' && t2.btnH >= 40, '金额未定行同样有可点的「收款」按钮（高 ' + t2.btnH + 'px）', '');

    // ============ 2 · 点行编辑 / 点收款 ============
    console.log('\n【2 · 行点击 → 编辑表单；收款按钮 → 记录收款】');
    await p.evaluate(() => document.querySelector('#unsettled-list .ug-row[data-uid="o1"]').click()); await sleep(450);
    const ed = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('form-mask')).display, title: document.getElementById('form-title').textContent, proj: document.getElementById('f-project').value, client: document.getElementById('f-client').value, amt: document.getElementById('f-amount').value }));
    check(ed.disp === 'flex' && ed.title === '编辑档期' && ed.proj === '逾期甲' && ed.client === '逾期客户' && ed.amt === '6000', '点击行 → 打开该档期的「编辑档期」表单（带入项目/客户/金额）', JSON.stringify(ed));
    await p.click('#form-cancel'); await sleep(300);

    await p.click('#unsettled-list .ug-row[data-uid="o2"] .ug-collect'); await sleep(450);
    const co = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' '), val: document.getElementById('settle-amount-input').value }));
    check(co.disp === 'flex' && /待收\s*¥3,000/.test(co.info) && co.val === '3000', '点「收款」→ 记录收款弹窗，待收 ¥3,000、金额预填 3000', co.info.slice(-30));
    await p.click('#settle-ok'); await sleep(600);
    const afterO2 = await p.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 'o2'); return { meta: document.getElementById('unsettled-meta').textContent, groups: Array.from(document.querySelectorAll('#unsettled-list .ug-group')).map((g) => ({ key: g.getAttribute('data-ug-group-wrap'), sub: g.querySelector('.ug-sub').textContent })), gone: !document.querySelector('#unsettled-list .ug-row[data-uid="o2"]'), pays: e.payments.length, settled: e.isSettled, toast: (document.getElementById('toast-root') || {}).textContent || '' }; });
    check(afterO2.gone && afterO2.pays === 2 && afterO2.settled === true, '确认收款后 o2 已收齐并移出未结列表（收款记录 2 笔）', afterO2.toast);
    check(afterO2.meta === '共 4 笔 · 待收 ¥11,000 · 另有 2 笔金额未定' && afterO2.groups[0].sub === '1 笔 · 待收 ¥6,000', '合计与分组小计即时刷新：共 4 笔 · 待收 ¥11,000 · 另有 2 笔金额未定；已逾期 1 笔 · ¥6,000', afterO2.meta);

    await p.click('#unsettled-list .ug-row[data-uid="t1"] .ug-collect'); await sleep(450);
    const ct = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('settle-mask')).display, info: document.getElementById('settle-info').textContent.replace(/\s+/g, ' '), val: document.getElementById('settle-amount-input').value, ph: document.getElementById('settle-amount-input').placeholder }));
    check(ct.disp === 'flex' && /待收款（金额未定）/.test(ct.info) && ct.val === '' && /请输入本次收款金额/.test(ct.ph), '金额未定行点「收款」→ 待收显示「待收款（金额未定）」、输入框为空', ct.info.slice(-24));
    await p.click('#settle-amount-input'); await p.type('#settle-amount-input', '1500');
    await p.click('#settle-ok'); await sleep(650);
    const afterT1 = await p.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 't1'); return { meta: document.getElementById('unsettled-meta').textContent, groups: Array.from(document.querySelectorAll('#unsettled-list .ug-group')).map((g) => ({ key: g.getAttribute('data-ug-group-wrap'), sub: g.querySelector('.ug-sub').textContent })), gone: !document.querySelector('#unsettled-list .ug-row[data-uid="t1"]'), pays: e.payments, settled: e.isSettled }; });
    check(afterT1.gone && afterT1.settled === true && afterT1.pays.length === 1 && afterT1.pays[0].amount === 1500, '输入 1500 确认 → 金额未定档期收齐（记录 1 笔 ¥1,500）并移出', JSON.stringify(afterT1.pays));
    check(afterT1.meta === '共 3 笔 · 待收 ¥11,000 · 另有 1 笔金额未定' && afterT1.groups.find((g) => g.key === 'tbd').sub === '1 笔 · 合同 ¥0', '金额未定组剩 1 笔 · 合同 ¥0；顶部合计同步', afterT1.meta);

    // ============ 3 · 分组折叠 / 展开 ============
    console.log('\n【3 · 分组折叠 / 展开】');
    await p.click('#unsettled-list .ug-head[data-ug-group="soon"]'); await sleep(250);
    const col = await p.evaluate(() => { const g = document.querySelector('#unsettled-list .ug-group[data-ug-group-wrap="soon"]'); return { cls: g.className, disp: getComputedStyle(g.querySelector('.ug-body')).display, aria: g.querySelector('.ug-head').getAttribute('aria-expanded') }; });
    check(/collapsed/.test(col.cls) && col.disp === 'none' && col.aria === 'false', '点分组标题 → 折叠该组（隐藏行、箭头收起）', JSON.stringify(col));
    await p.click('#unsettled-list .ug-head[data-ug-group="soon"]'); await sleep(250);
    const exp = await p.evaluate(() => { const g = document.querySelector('#unsettled-list .ug-group[data-ug-group-wrap="soon"]'); return { cls: g.className, rows: g.querySelectorAll('.ug-row').length }; });
    check(!/collapsed/.test(exp.cls) && exp.rows === 1, '再点一次 → 重新展开（今天到期 1 行可见）', JSON.stringify(exp));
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
      check(m0.rows === 5 && m0.more === '展开全部 16 条' && m0.sub === '16 笔 · 合同 ¥0' && /另有 16 笔金额未定/.test(m0.meta), '16 条金额未定（均为过去日期）：默认只显示前 5 条 + 「展开全部 16 条」', JSON.stringify({ rows: m0.rows, more: m0.more }));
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
    console.log('\n【5 · 空状态（无档期 / 全部已结清 / 只有未来未结）】');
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
      check(s1.card !== 'none' && s1.empty === '截至今天没有未结账单' && s1.meta === '' && s1.rows === 0, '全部已结清：卡片仍在，显示「截至今天没有未结账单」', s1.empty);
      await c4.close();
    }
    {
      const { ctx: c6, p: p6 } = await openPage(1280, 900, false);
      await p6.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, [mk('fut', addDays(3), addDays(3), '未来客户', '未来项目', '拍摄', 5000)]);
      await p6.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p6.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(320);
      const s2 = await p6.evaluate(() => ({ card: getComputedStyle(document.getElementById('unsettled-card')).display, empty: document.querySelector('#unsettled-list .ug-empty') ? document.querySelector('#unsettled-list .ug-empty').textContent : '', rows: document.querySelectorAll('#unsettled-list .ug-row').length, meta: document.getElementById('unsettled-meta').textContent }));
      check(s2.card !== 'none' && s2.rows === 0 && s2.meta === '' && s2.empty === '截至今天没有未结账单', '只有未来未结档期：不显示任何行，卡片提示「截至今天没有未结账单」', JSON.stringify(s2));
      await c6.close();
    }

    // ============ 6 · 手机端布局（390 / 320） ============
    console.log('\n【6 · 手机端布局：单行 日期·客户·金额·收款】');
    {
      const { ctx: c5, p: p5, errs: e5 } = await openPage(390, 844, true);
      await p5.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, evs);
      await p5.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p5.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
      const mo = await p5.evaluate(() => {
        document.getElementById('unsettled-card').scrollIntoView({ block: 'start' });
        const rows = Array.from(document.querySelectorAll('#unsettled-list .ug-row'));
        const r0 = rows[0], cs = getComputedStyle(r0);
        const btn = r0.querySelector('.ug-collect').getBoundingClientRect();
        const l1 = r0.getBoundingClientRect();
        const cl = r0.querySelector('.ug-client');
        return { n: rows.length, btnW: Math.round(btn.width), btnH: Math.round(btn.height), rowH: Math.round(l1.height), disp: cs.display, cols: cs.gridTemplateColumns.split(' ').length, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, ellipsis: getComputedStyle(cl).textOverflow + '/' + getComputedStyle(cl).whiteSpace };
      });
      check(!mo.overflow && mo.n === 5 && mo.disp === 'grid' && mo.cols === 4, '手机端 390：单行 4 列（日期/客户/金额/收款），无横向溢出（5 条）', JSON.stringify({ overflow: mo.overflow, disp: mo.disp, cols: mo.cols, n: mo.n }));
      check(mo.btnH >= 40 && mo.btnW >= 40 && mo.btnW <= 90 && mo.rowH <= 72 && /ellipsis\/nowrap/.test(mo.ellipsis), '收款按钮 ' + mo.btnW + '×' + mo.btnH + 'px，行高 ' + mo.rowH + 'px，客户名过长省略号', mo.ellipsis);
      await p5.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true }); await sleep(300);
      const mo2 = await p5.evaluate(() => { const r = document.querySelector('#unsettled-list .ug-row'); const b = r.querySelector('.ug-collect').getBoundingClientRect(); const ex = document.getElementById('ug-export'); const er = ex.getBoundingClientRect(); const card = document.getElementById('unsettled-card'); return { overflow: document.documentElement.scrollWidth > window.innerWidth + 1, btnH: Math.round(b.height), rowH: Math.round(r.getBoundingClientRect().height), exHidden: ex.hidden, exH: Math.round(er.height), exW: Math.round(er.width), cardOverflow: card.scrollWidth > card.clientWidth + 1 }; });
      check(!mo2.overflow && mo2.btnH >= 40 && mo2.rowH <= 72, '手机端 320：仍单行无横向溢出，按钮高 ' + mo2.btnH + 'px', JSON.stringify({ overflow: mo2.overflow, btnH: mo2.btnH, rowH: mo2.rowH }));
      check(!mo2.exHidden && mo2.exH >= 40 && !mo2.cardOverflow, '手机端「导出图片」按钮可见（' + mo2.exW + '×' + mo2.exH + 'px），卡片无横向溢出', '');
      check(e5.length === 0, '手机端无 JS 异常', '');
      await c5.close();
    }

    // ============ 7 · 导出图片分享 ============
    console.log('\n【7 · 导出未结账单图片】');
    {
      const { ctx: c7, p: p7, errs: e7 } = await openPage(1440, 1000, false);
      await p7.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2'); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, evs);
      await p7.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p7.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
      const b0 = await p7.evaluate(() => { const b = document.getElementById('ug-export'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, txt: b.textContent.trim(), h: Math.round(r.height), inCard: !!b.closest('#unsettled-card'), top: r.top, cardTop: document.getElementById('unsettled-card').querySelector('.chart-head').getBoundingClientRect().top }; });
      check(!b0.hidden && b0.txt === '导出图片' && b0.h >= 40 && b0.inCard && Math.abs(b0.top - b0.cardTop) < 20, '未结账单卡片标题右侧有「导出图片」按钮（高 ' + b0.h + 'px）', b0.txt);
      await p7.evaluate(() => document.getElementById('ug-export').click());
      let im = null;
      for (let i = 0; i < 30; i++) { await sleep(150); im = await p7.evaluate(() => { const mask = document.getElementById('print-img-mask'); const el = document.getElementById('print-img-el'); const dl = document.getElementById('print-img-dl'); const open = mask.style.display === 'flex'; return { open, nw: el.naturalWidth, nh: el.naturalHeight, src: (el.getAttribute('src') || '').slice(0, 5), dl: (dl.getAttribute('href') || '').slice(0, 5), name: dl.getAttribute('download') || '', title: document.getElementById('print-img-title').textContent, tip: document.getElementById('print-img-tip').textContent }; }); if (im.open && im.nw > 0) break; }
      check(im.open && im.nw === 1080 && im.nh > 400 && im.src === 'blob:', '点「导出图片」→ 弹出图片预览（1080×' + im.nh + ' PNG，5 笔账单）', JSON.stringify({ w: im.nw, h: im.nh }));
      check(im.title === '未结账单图片' && /长按/.test(im.tip) && /下载/.test(im.tip) && /全部未结账单/.test(im.tip), '弹层标题「未结账单图片」+ 长按保存 / 下载提示，注明包含全部未结账单', im.title);
      check(im.name === '未结账单-' + TODAY + '.png' && im.dl === 'blob:', '下载文件名「未结账单-' + TODAY + '.png」', im.name);
      await p7.evaluate(() => document.getElementById('print-img-close').click()); await sleep(300);
      const closed = await p7.evaluate(() => getComputedStyle(document.getElementById('print-img-mask')).display);
      check(closed === 'none' && e7.length === 0, '关闭图片弹层正常，无 JS 异常', '');
      await c7.close();
    }
    {
      // 16 条金额未定：页面默认只显示前 5 条，导出图片应包含全部 16 条（高度明显更大）
      const { ctx: c8, p: p8 } = await openPage(1440, 1000, false);
      const many = [];
      for (let i = 1; i <= 16; i++) many.push(mk('n' + i, '2024-01-' + pad(i), '2024-01-' + pad(i), '客户' + i, '未定项目' + i, '拍摄', 0));
      await p8.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, many);
      await p8.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p8.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(350);
      const shown = await p8.evaluate(() => document.querySelectorAll('#unsettled-list .ug-row').length);
      await p8.evaluate(() => document.getElementById('ug-export').click());
      let im2 = null;
      for (let i = 0; i < 30; i++) { await sleep(150); im2 = await p8.evaluate(() => { const mask = document.getElementById('print-img-mask'); const el = document.getElementById('print-img-el'); return { open: mask.style.display === 'flex', nw: el.naturalWidth, nh: el.naturalHeight }; }); if (im2.open && im2.nw > 0) break; }
      check(shown === 5 && im2.open && im2.nw === 1080 && im2.nh >= 1100, '页面只预览前 ' + shown + ' 条时，导出图片仍包含全部 16 条（图片高 ' + im2.nh + 'px）', JSON.stringify(im2));
      await c8.close();
    }
    {
      // 无未结账单：导出按钮隐藏
      const { ctx: c9, p: p9 } = await openPage(1280, 900, false);
      await p9.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, [mk('only', addDays(-1), addDays(-1), '已结客户', '已结项目', '拍摄', 5000, [{ amount: 5000, date: addDays(-1) }])]);
      await p9.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
      await p9.evaluate(() => document.querySelector('.nav button[data-tab="stat"]').click()); await sleep(320);
      const s = await p9.evaluate(() => ({ exHidden: document.getElementById('ug-export').hidden, exDisp: getComputedStyle(document.getElementById('ug-export')).display }));
      check(s.exHidden === true && s.exDisp === 'none', '截至今天没有未结账单时，「导出图片」按钮隐藏', JSON.stringify(s));
      await c9.close();
    }
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n===== 未结账单 结果：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常:', e); process.exit(1); });
