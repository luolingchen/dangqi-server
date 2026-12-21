#!/usr/bin/env node
/**
 * PWA 离线壳端到端测试
 *  - index.html 引用 manifest / apple-touch-icon，manifest 的图标全部 200 且 PNG 尺寸正确
 *  - Service Worker 注册成功并接管页面，应用壳文件已进入 Cache Storage
 *  - 断网（page.setOfflineMode(true)）后刷新：页面由离线壳启动、月历完整渲染
 *  - 断网时仍可新建档期（localStorage 离线兜底），再次断网刷新数据仍在
 *  - 恢复网络后正常加载；全程无未捕获 JS 异常
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, waitFor, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1000, height: 900 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(400);

    // 1. manifest / 图标
    const man = await page.evaluate(async () => {
      const r = await fetch('/manifest.webmanifest');
      const j = await r.json();
      const icons = {};
      for (const ic of j.icons) { const ir = await fetch('/' + ic.src); const b = new Uint8Array(await ir.arrayBuffer()); icons[ic.src] = { status: ir.status, magic: String.fromCharCode(b[1], b[2], b[3]), w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19] }; }
      const apple = await fetch(document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'));
      return { j, icons, apple: apple.status, link: !!document.querySelector('link[rel="manifest"]'), themeMeta: !!document.querySelector('meta[name="theme-color"]') };
    });
    check(man.link && man.themeMeta && man.apple === 200, 'index.html 引用 manifest / theme-color / apple-touch-icon（可访问）', 'apple=' + man.apple);
    check(man.j.display === 'standalone' && man.j.name === '档期记录工作台', 'manifest：display=standalone，名称正确', man.j.name + ' / ' + man.j.display);
    const iconOk = Object.values(man.icons).every((x) => x.status === 200 && x.magic === 'PNG' && x.w >= 180);
    check(iconOk && Object.keys(man.icons).length >= 3, 'manifest 图标全部 200、PNG 格式、尺寸≥180', JSON.stringify(man.icons));

    // 2. Service Worker 接管 + 预缓存
    const swReady = await waitFor(() => page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.ready;
      return !!(reg && reg.active) && !!navigator.serviceWorker.controller;
    }), 8000, 200);
    check(!!swReady, 'Service Worker 已激活并接管页面（controller 非空）', '');
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      if (!keys.length) return { cache: null, urls: [] };
      const c = await caches.open(keys[0]);
      const reqs = await c.keys();
      return { cache: keys[0], urls: reqs.map((r) => new URL(r.url).pathname).sort() };
    });
    const need = ['/index.html', '/css/app.css', '/js/app.js', '/js/api.js', '/js/merge.js', '/manifest.webmanifest'];
    check(!!cached.cache && cached.cache.indexOf('dangqi-shell') === 0 && need.every((u) => cached.urls.includes(u)), '应用壳已预缓存到 ' + cached.cache, cached.urls.join(','));

    // 3. 断网刷新：由离线壳启动
    await page.setOfflineMode(true);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch((e) => errors.push('offline reload: ' + e.message));
    await sleep(700);
    const off = await page.evaluate(() => ({ title: document.title, cells: document.querySelectorAll('#cal-grid > .cell').length, hasCloud: !!window.__dangqi_cloud && !!window.DQMerge, online: navigator.onLine }));
    check(off.title === '档期记录工作台' && off.cells >= 28 && off.hasCloud, '断网后刷新：页面从离线壳启动，月历完整渲染', JSON.stringify(off));
    check(off.online === false, '（环境确认）浏览器确实处于离线状态', 'navigator.onLine=' + off.online);

    // 4. 断网新建档期 → 写入本地
    await page.click('.cell.today:not(.other)');
    await sleep(350);
    await page.click('#drawer-new');
    await sleep(250);
    await page.type('#f-client', '离线客户');
    await page.evaluate(() => { document.getElementById('f-project').value = '离线测试单'; });
    await page.click('#form-save');
    await sleep(450);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map((e) => e.client));
    check(saved.includes('离线客户'), '断网时仍可新建档期并写入 localStorage（离线兜底）', saved.join(','));

    // 5. 断网再刷新一次：数据仍在
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(600);
    const afterReload = await page.evaluate(() => ({ cells: document.querySelectorAll('#cal-grid > .cell').length, clients: JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]').map((e) => e.client), title: document.title }));
    check(afterReload.cells >= 28 && afterReload.clients.includes('离线客户'), '断网下再次刷新：离线壳照常启动，新建的档期仍在', JSON.stringify(afterReload.clients));

    // 6. 恢复网络
    await page.setOfflineMode(false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await sleep(500);
    const back = await page.evaluate(() => ({ cells: document.querySelectorAll('#cal-grid > .cell').length, title: document.title }));
    check(back.title === '档期记录工作台' && back.cells >= 28, '恢复网络后正常加载', back.cells + ' 格');

    check(errors.length === 0, '全程无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close();
    await S.close();
  }
  console.log(`\nPWA 离线壳结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
