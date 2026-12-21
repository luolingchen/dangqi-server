#!/usr/bin/env node
/**
 * PWA 安装引导 + 新版本更新提示 端到端测试
 *  A. Android/桌面 Chrome：触发 beforeinstallprompt → 底部安装条出现 → 点「安装」调用系统 prompt（accepted 后隐藏）
 *  B. 「以后再说」：安装条隐藏并记 7 天免打扰（刷新/再次触发都不再显示）
 *  C. 已安装（display-mode: standalone）：不显示安装条
 *  D. iOS Safari：无 beforeinstallprompt → 1.5 秒后出现「怎么安装」条 → 点开三步图文弹窗 → 点「知道了」隐藏并记免打扰
 *  E. 更新提示：改 sw.js 版本 → reg.update() 发现新 SW 进入 waiting → 出现「发现新版本」条 → 点「立即刷新」→ 页面自动刷新且新缓存生效
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, waitFor, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

async function fireInstallPrompt(page) {
  await page.evaluate(() => {
    window.__promptCalled = 0;
    const e = new Event('beforeinstallprompt');
    e.prompt = () => { window.__promptCalled++; };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
  });
}
const bannerState = (page) => page.evaluate(() => {
  const b = document.getElementById('pwa-install');
  return { hidden: b.hidden, disp: getComputedStyle(b).display, title: document.getElementById('pwa-install-title').textContent, desc: document.getElementById('pwa-install-desc').textContent, btn: document.getElementById('pwa-install-btn').textContent };
});

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    // ---------- A + B：Chrome 安装条、系统 prompt、以后再说 ----------
    console.log('\n【A/B · Chrome/Android：beforeinstallprompt 安装条】');
    {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage(); await page.setViewport({ width: 1000, height: 900 });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(400);
      const s0 = await bannerState(page);
      check(s0.hidden === true, '未触发安装条件时安装条默认隐藏', s0.disp);
      await fireInstallPrompt(page);
      const shown = await waitFor(async () => { const s = await bannerState(page); return s.hidden === false && s.disp !== 'none' ? s : false; }, 3000, 100);
      check(!!shown && shown.title === '安装到桌面' && shown.btn === '安装', '触发 beforeinstallprompt → 1.2 秒后出现「安装到桌面」条', shown && JSON.stringify({ title: shown.title, desc: shown.desc, btn: shown.btn }));
      await page.click('#pwa-install-btn'); await sleep(250);
      const after = await page.evaluate(() => ({ called: window.__promptCalled, hidden: document.getElementById('pwa-install').hidden }));
      check(after.called === 1 && after.hidden === true, '点「安装」→ 调用系统安装 prompt，accepted 后安装条隐藏', JSON.stringify(after));

      // B：以后再说 → 7 天免打扰
      await fireInstallPrompt(page);
      await waitFor(async () => !(await bannerState(page)).hidden, 3000, 100);
      await page.click('#pwa-install-later'); await sleep(200);
      const afterLater = await page.evaluate(() => ({ hidden: document.getElementById('pwa-install').hidden, v: localStorage.getItem('wb_dangqi_pwa_install') }));
      check(afterLater.hidden === true && Number(afterLater.v) > 0, '点「以后再说」→ 安装条隐藏并记录免打扰时间（7 天）', afterLater.v);
      await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(400);
      await fireInstallPrompt(page); await sleep(1500);
      const snoozed = await bannerState(page);
      check(snoozed.hidden === true, '免打扰期内再次满足安装条件也不弹安装条', JSON.stringify({ hidden: snoozed.hidden, disp: snoozed.disp }));
      check(errors.length === 0, '无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
      await ctx.close();
    }

    // ---------- C：standalone（已安装）不显示 ----------
    console.log('\n【C · 已安装（standalone）不显示安装条】');
    {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.evaluateOnNewDocument(() => {
        const orig = window.matchMedia.bind(window);
        window.matchMedia = (q) => /display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : orig(q);
      });
      await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(300);
      await fireInstallPrompt(page); await sleep(1600);
      const s = await bannerState(page);
      check(s.hidden === true, 'display-mode: standalone 时即使触发 beforeinstallprompt 也不显示', JSON.stringify({ hidden: s.hidden }));
      await ctx.close();
    }

    // ---------- D：iOS Safari 图文步骤 ----------
    console.log('\n【D · iOS Safari：添加到主屏幕图文步骤】');
    {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage(); await page.setViewport({ width: 390, height: 844 });
      await page.setUserAgent(IOS_UA);
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' });
      const shown = await waitFor(async () => { const s = await bannerState(page); return s.hidden === false ? s : false; }, 4000, 150);
      check(!!shown && shown.title === '安装到主屏幕' && shown.btn === '怎么安装', 'iOS Safari（无 beforeinstallprompt）→ 自动出现「安装到主屏幕 / 怎么安装」条', shown && JSON.stringify({ title: shown.title, btn: shown.btn }));
      await page.click('#pwa-install-btn'); await sleep(250);
      const sheet = await page.evaluate(() => ({ disp: getComputedStyle(document.getElementById('pwa-ios-mask')).display, text: document.querySelector('.pwa-steps').textContent.replace(/\s+/g, ' '), steps: document.querySelectorAll('.pwa-steps li').length }));
      check(sheet.disp !== 'none' && sheet.steps === 3 && /分享/.test(sheet.text) && /添加到主屏幕/.test(sheet.text), '点「怎么安装」→ 弹出 3 步图文步骤（分享 → 添加到主屏幕 → 添加）', sheet.text.slice(0, 70));
      await page.click('#pwa-ios-ok'); await sleep(250);
      const after = await page.evaluate(() => ({ mask: getComputedStyle(document.getElementById('pwa-ios-mask')).display, hidden: document.getElementById('pwa-install').hidden, v: localStorage.getItem('wb_dangqi_pwa_install') }));
      check(after.mask === 'none' && after.hidden === true && Number(after.v) > 0, '点「知道了」→ 关闭步骤弹窗、隐藏安装条并记免打扰', JSON.stringify({ mask: after.mask, hidden: after.hidden }));
      await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2000);
      const again = await bannerState(page);
      check(again.hidden === true, '刷新后 7 天内不再重复弹 iOS 安装条', JSON.stringify({ hidden: again.hidden, disp: again.disp }));
      check(errors.length === 0, '无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
      await ctx.close();
    }

    // ---------- E：更新提示（真实 SW 更新流程，用临时目录副本） ----------
    console.log('\n【E · 新版本更新提示：waiting SW → 立即刷新 → 新缓存生效】');
    {
      const tmpFront = fs.mkdtempSync(path.join(os.tmpdir(), 'dangqi-pwa-update-'));
      fs.cpSync(FRONTEND, tmpFront, { recursive: true });
      const S2 = await startTestServer({}, { staticDir: tmpFront });
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage(); await page.setViewport({ width: 1000, height: 900 });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      try {
        await page.goto(S2.base + '/', { waitUntil: 'domcontentloaded' });
        const ready = await waitFor(() => page.evaluate(async () => { if (!('serviceWorker' in navigator)) return false; const r = await navigator.serviceWorker.ready; return !!(r && r.active) && !!navigator.serviceWorker.controller; }), 8000, 200);
        check(!!ready, '首次加载：Service Worker 已激活并接管页面', '');
        const v0 = await page.evaluate(async () => (await caches.keys()).sort().join(','));
        check(/^dangqi-shell-v\d+$/.test(v0), '当前缓存版本 ' + v0, v0);
        const hidden0 = await page.evaluate(() => document.getElementById('update-bar').hidden);
        check(hidden0 === true, '没有新版本时不显示更新提示条', '');

        // 模拟发布新版本：sw.js 缓存版本号 +1
        const nextVer = v0.replace(/v(\d+)$/, (m, n) => 'v' + (Number(n) + 1));
        const swFile = path.join(tmpFront, 'sw.js');
        const swNew = fs.readFileSync(swFile, 'utf8').replace(v0, nextVer);
        if (swNew.indexOf(nextVer) < 0) throw new Error('sw.js 版本号替换失败');
        fs.writeFileSync(swFile, swNew);
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()).catch(() => {}));

        const barShown = await waitFor(() => page.evaluate(() => { const b = document.getElementById('update-bar'); return b && !b.hidden ? document.getElementById('update-now').textContent : false; }), 8000, 150);
        check(barShown === '立即刷新', '新 SW 安装完进入 waiting → 出现「发现新版本，刷新后生效」提示条', JSON.stringify(barShown));

        // 点「立即刷新」→ 页面自动刷新 → 新 SW 接管 → 新缓存生效
        await page.click('#update-now');
        await sleep(600);
        const reloaded = await waitFor(async () => {
          try { const st = await page.evaluate(async () => ({ caches: (await caches.keys()).sort().join(','), barHidden: document.getElementById('update-bar').hidden, title: document.title })); return st.caches === nextVer && st.barHidden === true ? st : false; } catch (e) { return false; }
        }, 8000, 200);
        check(!!reloaded && reloaded.title === '档期记录工作台', '点「立即刷新」→ 页面自动刷新，新缓存 ' + nextVer + ' 生效，提示条消失', reloaded && JSON.stringify(reloaded));
        check(errors.filter((e) => !/Execution context was destroyed|Navigating frame/i.test(e)).length === 0, '无未捕获 JS 异常（忽略刷新瞬间的上下文销毁）', errors.slice(0, 2).join(' | ') || '0 条');
      } finally { await ctx.close(); await S2.close(); }
    }
  } finally {
    await browser.close();
    await S.close();
  }
  console.log(`\nPWA 安装引导 + 更新提示结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
