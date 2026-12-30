/*
 * 多端自动同步（手机修改 → PC 自动显示最新数据）端到端测试
 * 覆盖：两台设备登录同一账号；A 修改后防抖自动上传；B 无操作时
 *   - 窗口聚焦立即拉取并重绘（无变化时不重绘）
 *   - 前台 15 秒轮询自动拉取并重绘
 * 运行：node tests/e2e/autosync.e2e.cjs
 */
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep, waitFor } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const fmt = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const TODAY = fmt(new Date());

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const ctxA = await browser.createBrowserContext(), ctxB = await browser.createBrowserContext();
    const A = await ctxA.newPage(), B = await ctxB.newPage();
    for (const p of [A, B]) await p.setViewport({ width: 1280, height: 900 });
    const errs = []; A.on('pageerror', (e) => errs.push('A:' + e.message)); B.on('pageerror', (e) => errs.push('B:' + e.message));

    const iso0 = new Date().toISOString();
    const ev1 = { id: 'a1', date: TODAY, dueDate: TODAY, client: '同步客户', project: '自动同步项目', category: '拍摄', amount: 8000, payments: [], note: '', createdAt: iso0, updatedAt: iso0 };

    console.log('\n【1 · 两台设备注册 / 登录同一账号】');
    await A.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);
    await A.evaluate((ev) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify([ev])); localStorage.setItem('wb_dangqi_categories', JSON.stringify(['拍摄'])); localStorage.setItem('wb_dangqi_cloud_mode', 'cloud'); }, ev1);
    await A.reload({ waitUntil: 'domcontentloaded' }); await sleep(550);
    await A.click('#btn-cloud'); await sleep(300);
    await A.type('#cloud-email', 'autosync@example.com'); await A.type('#cloud-pwd', 'autosync9');
    await A.click('#cloud-register'); await sleep(1400);
    const a0 = await A.evaluate(() => ({ email: document.getElementById('cloud-user-email').textContent, status: document.getElementById('cloud-status').textContent, user: !!(window.__dangqi_cloud.store.user) }));
    check(a0.email === 'autosync@example.com' && a0.user, '设备 A 注册并自动登录（顶栏显示账号）', JSON.stringify(a0));
    await A.evaluate(() => { const b = document.getElementById('cloud-close'); if (b) b.click(); }); await sleep(250);

    await B.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);
    await B.evaluate(() => { localStorage.clear(); localStorage.setItem('wb_dangqi_cloud_mode', 'cloud'); });
    await B.reload({ waitUntil: 'domcontentloaded' }); await sleep(550);
    await B.click('#btn-cloud'); await sleep(250);
    await B.type('#cloud-email', 'autosync@example.com'); await B.type('#cloud-pwd', 'autosync9');
    await B.click('#cloud-login'); await sleep(1500);
    const b0 = await B.evaluate(() => ({ ids: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map((e) => e.id), status: document.getElementById('cloud-status').textContent }));
    check(b0.ids.includes('a1'), '设备 B 登录后拉到 A 的档期 a1', JSON.stringify(b0));
    await B.evaluate(() => { const b = document.getElementById('cloud-close'); if (b) b.click(); }); await sleep(250);

    // B 切到台账页，给首张卡片打标记：无变化拉取不应重绘（标记保留）；有变化重绘（标记消失）
    await B.evaluate(() => document.querySelector('.nav button[data-tab="ledger"]').click()); await sleep(350);
    const marked = await B.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); if (!c) return false; c.dataset.mk = 'stay'; return true; });
    check(marked, 'B 端台账显示该档期卡片', '');

    console.log('\n【2 · 无变化时聚焦拉取：不重绘、不打扰】');
    const stBefore = await B.evaluate(() => document.getElementById('cloud-status').textContent);
    await B.evaluate(() => window.dispatchEvent(new Event('focus'))); await sleep(700);
    const noChg = await B.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); return { mk: c ? c.dataset.mk : '', status: document.getElementById('cloud-status').textContent }; });
    check(noChg.mk === 'stay' && noChg.status === stBefore && !/已更新其他设备的修改/.test(noChg.status), '数据无变化：聚焦拉取后卡片未重绘（标记保留），状态不变、不弹「已更新」提示', noChg.status);

    console.log('\n【3 · A 修改档期 → 防抖自动上传 → B 聚焦立即显示最新数据】');
    const iso1 = new Date(Date.now() + 1000).toISOString();
    await A.evaluate((ts) => {
      const arr = JSON.parse(localStorage.getItem('wb_dangqi_events')); const e = arr.find((x) => x.id === 'a1');
      e.amount = 12000; e.payments = [{ amount: 12000, date: e.date }]; e.isSettled = true; e.settleDate = e.date; e.updatedAt = ts;
      localStorage.setItem('wb_dangqi_events', JSON.stringify(arr));
      window.__dangqi_cloud.store.schedulePush();   // 与页面保存（save()）走同一条自动上传路径
    }, iso1);
    // 等 A 的上传落库（防抖 1.5s + 请求）
    let srv1 = null;
    for (let i = 0; i < 20; i++) { await sleep(250); const c = S.client(); await c.post('/api/auth/login', { email: 'autosync@example.com', password: 'autosync9' }); const r = await c.get('/api/snapshot'); const ev = (r.data.snapshot && r.data.snapshot.data.events || []).find((x) => x.id === 'a1'); srv1 = ev || null; if (srv1 && srv1.amount === 12000) break; }
    check(!!srv1 && srv1.amount === 12000 && Array.isArray(srv1.payments) && srv1.payments[0].amount === 12000, 'A 修改金额 8000→12000 并登记收款：约 1.5–2 秒内自动上传，服务器快照已更新', JSON.stringify({ amount: srv1 && srv1.amount, pays: srv1 && srv1.payments && srv1.payments.length }));

    // B 端在收到 A 修改前：本地仍是 8000
    const bBefore = await B.evaluate(() => JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 'a1').amount);
    await sleep(1800); // 越过 2 秒聚焦去抖窗口
    await B.evaluate(() => window.dispatchEvent(new Event('focus')));
    const got = await waitFor(async () => { const v = await B.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 'a1'); const c = document.querySelector('#ledger-cards .lg-card'); return { amt: e.amount, settled: e.isSettled, mk: c ? (c.dataset.mk || '') : 'gone', cardTxt: c ? c.textContent.replace(/\s+/g, ' ').slice(0, 60) : '', status: document.getElementById('cloud-status').textContent, badge: c && c.querySelector('.badge-st') ? c.querySelector('.badge-st').textContent : '', cardAmt: c && c.querySelector('.lg-amt') ? c.querySelector('.lg-amt').textContent : '' }; }); return v.amt === 12000 ? v : null; }, 4000, 150);
    check(bBefore === 8000 && !!got && got.settled === true, 'B 端未手动刷新 / 未点同步：收到聚焦事件后立即自动拉取并更新本地数据（8000 → 12000，已收齐）', JSON.stringify({ before: bBefore, after: got && got.amt }));
    check(!!got && got.mk === '' && got.cardAmt === '¥12,000' && got.badge === '已收齐', 'B 端界面已自动重绘：台账卡片显示 ¥12,000 / 已收齐（旧卡片节点已被替换）', got && (got.cardAmt + ' ' + got.badge));
    check(!!got && /已更新其他设备的修改/.test(got.status), 'B 端顶部同步状态提示「已同步 · 已更新其他设备的修改」', got && got.status);

    console.log('\n【4 · B 前台不操作：15 秒轮询自动拉取并更新】');
    await B.evaluate(() => { const c = document.querySelector('#ledger-cards .lg-card'); if (c) c.dataset.mk2 = 'stay'; });
    const iso2 = new Date(Date.now() + 2000).toISOString();
    await A.evaluate((ts) => {
      const arr = JSON.parse(localStorage.getItem('wb_dangqi_events')); const e = arr.find((x) => x.id === 'a1');
      e.project = '自动同步项目-手机改名'; e.updatedAt = ts; localStorage.setItem('wb_dangqi_events', JSON.stringify(arr));
      window.__dangqi_cloud.store.schedulePush();
    }, iso2);
    let srv2 = null;
    for (let i = 0; i < 20; i++) { await sleep(250); const c = S.client(); await c.post('/api/auth/login', { email: 'autosync@example.com', password: 'autosync9' }); const r = await c.get('/api/snapshot'); const ev = (r.data.snapshot && r.data.snapshot.data.events || []).find((x) => x.id === 'a1'); srv2 = ev || null; if (srv2 && srv2.project === '自动同步项目-手机改名') break; }
    check(!!srv2 && srv2.project === '自动同步项目-手机改名', 'A 再次修改项目名并自动上传，服务器快照已更新', srv2 && srv2.project);
    const t0 = Date.now();
    // B 不发任何 focus / visibility 事件，纯靠 15 秒定时轮询
    const polled = await waitFor(async () => { const v = await B.evaluate(() => { const e = JSON.parse(localStorage.getItem('wb_dangqi_events')).find((x) => x.id === 'a1'); const c = document.querySelector('#ledger-cards .lg-card'); return { proj: e.project, mk2: c ? c.dataset.mk2 || '' : 'gone', title: c && c.querySelector('.lg-title .tt') ? c.querySelector('.lg-title .tt').textContent : '', status: document.getElementById('cloud-status').textContent }; }); return v.proj === '自动同步项目-手机改名' ? v : null; }, 18000, 300);
    const waited = Math.round((Date.now() - t0) / 100) / 10;
    check(!!polled && polled.title === '自动同步项目-手机改名' && polled.mk2 === '' && /已更新其他设备的修改/.test(polled.status), 'B 端不做任何操作：约 ' + waited + ' 秒后前台轮询自动拉到项目改名并重绘（卡片标题已变）', polled && polled.title);

    check(errs.length === 0, '两端全程无 JS 异常', errs.slice(0, 3).join(' | ') || '0 条');
    await ctxA.close(); await ctxB.close();
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n===== 多端自动同步 结果：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常:', e); process.exit(1); });
