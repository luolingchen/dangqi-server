#!/usr/bin/env node
/**
 * 页头「安装应用」入口端到端测试
 *  1 桌面端：页头常驻强调色「安装应用」按钮（可见、≥40px、位于标题右侧）
 *  2 无安装事件时点击 → 安装帮助弹窗（手动安装步骤），知道了 / Esc 可关闭
 *  3 beforeinstallprompt：底部安装条弹出；页头/安装条按钮都能调起系统安装框（prompt 被调用）
 *  4 appinstalled：页头按钮与安装条一起隐藏并记下已安装；再次可安装时按钮恢复
 *  5 微信内置浏览器点击 → 「请在浏览器中打开再安装」指引
 *  6 非安全上下文（HTTP）点击 → 「需要 HTTPS 地址才能安装」指引
 *  7 独立窗口（standalone）运行时不显示页头安装按钮
 *  8 iOS Safari：点击页头按钮 → 图文步骤弹窗；安装条照旧自动出现
 *  9 手机端 390 / 360 / 320：页头按钮收起为 42px 图标按钮，页头与整页无横向溢出、标题单行
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const WECHAT_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.40.2420(0x28002852) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN';
const IOS_SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  const errs = [];
  try {
    const fresh = async (p) => { await p.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(250); await p.evaluate(() => { localStorage.clear(); localStorage.setItem('wb_dangqi_theme', 'warm'); localStorage.setItem('wb_dangqi_theme_v', '2'); }); await p.reload({ waitUntil: 'domcontentloaded' }); await sleep(450); };

    // ============ 1 · 桌面端页头按钮 ============
    console.log('\n【1 · 桌面端页头常驻「安装应用」按钮】');
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport({ width: 1440, height: 900 });
    page.on('pageerror', (e) => errs.push('desktop:' + e.message));
    await fresh(page);
    const b0 = await page.evaluate(() => {
      const b = document.getElementById('btn-pwa-install'); const r = b.getBoundingClientRect(); const h1 = document.querySelector('header.app h1').getBoundingClientRect(); const cs = getComputedStyle(b); const hd = getComputedStyle(document.querySelector('header.app'));
      return { hidden: b.hidden, disp: cs.display, h: Math.round(r.height), w: Math.round(r.width), bg: cs.backgroundColor, color: cs.color, txt: b.textContent.trim(), inHeader: !!b.closest('header.app'), rightOfTitle: r.left >= h1.right, top: Math.round(r.top), headerBg: hd.backgroundColor, txtDisp: getComputedStyle(b.querySelector('.pi-txt')).display };
    });
    check(b0.hidden === false && (b0.disp === 'inline-flex' || b0.disp === 'flex') && b0.inHeader && b0.txt === '安装应用' && b0.txtDisp !== 'none', '页头显示「安装应用」按钮（默认可见、带文字）', JSON.stringify({ disp: b0.disp, txt: b0.txt }));
    check(b0.h >= 40 && b0.w > 80 && b0.rightOfTitle && b0.top < 80, '按钮位于标题右侧的页头区域，尺寸 ' + b0.w + '×' + b0.h + 'px（触控 ≥ 40px）', '');
    check(/rgb\(/.test(b0.bg) && b0.bg !== b0.headerBg && b0.bg !== 'rgba(0, 0, 0, 0)', '按钮使用强调色实底（醒目），配色与页头背景不同', b0.bg);

    // ============ 2 · 点击 → 安装帮助弹窗 ============
    console.log('\n【2 · 无安装事件时点击 → 安装帮助弹窗】');
    const r0 = await page.evaluate(() => { const q = document.getElementById('btn-pwa-install').getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; });
    await page.mouse.click(r0.x, r0.y); await sleep(350);
    const hp = await page.evaluate(() => ({ disp: getComputedStyle(document.getElementById('pwa-help-mask')).display, title: document.getElementById('pwa-help-title').textContent, body: document.getElementById('pwa-help-body').textContent }));
    check(hp.disp === 'flex' && hp.title === '安装到桌面' && /安装图标/.test(hp.body) && /添加到主屏幕/.test(hp.body), '点击后弹出「安装到桌面」帮助（地址栏安装图标 / 菜单安装步骤）', hp.title + ' | ' + hp.body.slice(0, 40));
    await page.evaluate(() => document.getElementById('pwa-help-ok').click()); await sleep(300);
    check(await page.evaluate(() => getComputedStyle(document.getElementById('pwa-help-mask')).display) === 'none', '点「知道了」关闭帮助弹窗', '');
    await page.mouse.click(r0.x, r0.y); await sleep(350); await page.keyboard.press('Escape'); await sleep(300);
    check(await page.evaluate(() => getComputedStyle(document.getElementById('pwa-help-mask')).display) === 'none', 'Esc 也可关闭帮助弹窗', '');

    // ============ 3 · beforeinstallprompt → 安装框 ============
    console.log('\n【3 · beforeinstallprompt：安装条 + 页头按钮都能调起系统安装框】');
    const firePrompt = async () => page.evaluate(() => {
      window.__prompted = window.__prompted || 0;
      const e = new Event('beforeinstallprompt');
      e.prompt = function () { window.__prompted++; };
      e.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(e);
    });
    await firePrompt(); await sleep(1400);
    const ban = await page.evaluate(() => { const b = document.getElementById('pwa-install'); return { hidden: b.hidden, disp: getComputedStyle(b).display, title: document.getElementById('pwa-install-title').textContent, btn: document.getElementById('pwa-install-btn').textContent, h1: Math.round(document.getElementById('pwa-install-btn').getBoundingClientRect().height) }; });
    check(ban.hidden === false && ban.disp !== 'none' && ban.title === '安装到桌面' && ban.btn === '安装' && ban.h1 >= 40, '捕获安装事件后自动弹出底部安装条（标题/按钮/热区正常）', JSON.stringify(ban));
    await page.mouse.click(r0.x, r0.y); await sleep(400);
    const pr1 = await page.evaluate(() => ({ n: window.__prompted, banHidden: document.getElementById('pwa-install').hidden }));
    check(pr1.n === 1 && pr1.banHidden === true, '点页头「安装应用」→ 调起系统安装框（prompt 被调用，接受后收起安装条）', JSON.stringify(pr1));
    await firePrompt(); await sleep(1400);
    await page.evaluate(() => document.getElementById('pwa-install-btn').click()); await sleep(400);
    const pr2 = await page.evaluate(() => ({ n: window.__prompted, banHidden: document.getElementById('pwa-install').hidden }));
    check(pr2.n === 2 && pr2.banHidden === true, '安装条上的「安装」按钮同样能调起系统安装框', JSON.stringify(pr2));

    // ============ 4 · appinstalled ============
    console.log('\n【4 · appinstalled 后隐藏；可重新安装时恢复】');
    await firePrompt(); await sleep(200);
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled'))); await sleep(250);
    const ai = await page.evaluate(() => ({ btnHidden: document.getElementById('btn-pwa-install').hidden, btnDisp: getComputedStyle(document.getElementById('btn-pwa-install')).display, banHidden: document.getElementById('pwa-install').hidden }));
    check(ai.btnHidden === true && ai.btnDisp === 'none' && ai.banHidden === true, 'appinstalled 后页头「安装应用」按钮与安装条一起隐藏', JSON.stringify(ai));
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
    check(await page.evaluate(() => document.getElementById('btn-pwa-install').hidden) === true, '刷新后仍记得已安装（按钮保持隐藏）', '');
    await firePrompt(); await sleep(250);
    const re = await page.evaluate(() => ({ btnHidden: document.getElementById('btn-pwa-install').hidden, flag: localStorage.getItem('wb_dangqi_pwa_installed') }));
    check(re.btnHidden === false && re.flag === null, '再次收到 beforeinstallprompt（如卸载后重装）→ 页头按钮恢复显示', JSON.stringify(re));
    // 消费掉上面模拟的安装事件（点击一次，用户接受后 deferredPrompt 清空），让后续用例处于「无安装事件」状态
    await page.evaluate(() => document.getElementById('btn-pwa-install').click()); await sleep(300);

    // ============ 5 · 微信内置浏览器 ============
    console.log('\n【5 · 微信内置浏览器 → 引导在浏览器打开】');
    {
      const c = await browser.createBrowserContext(); const p = await c.newPage(); await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await p.setUserAgent(WECHAT_UA); p.on('pageerror', (e) => errs.push('wechat:' + e.message));
      await fresh(p);
      const vis = await p.evaluate(() => document.getElementById('btn-pwa-install').hidden === false);
      await p.evaluate(() => document.getElementById('btn-pwa-install').click()); await sleep(350);
      const wh = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('pwa-help-mask')).display, title: document.getElementById('pwa-help-title').textContent, body: document.getElementById('pwa-help-body').textContent }));
      check(vis && wh.disp === 'flex' && wh.title === '请在浏览器中打开再安装' && /右上角/.test(wh.body) && /在浏览器打开/.test(wh.body), '微信里点击页头安装按钮 → 提示「右上角 … → 在浏览器打开」', wh.title);
      await c.close();
    }

    // ============ 6 · 非 HTTPS（不安全上下文） ============
    console.log('\n【6 · HTTP 非安全上下文 → 提示需要 HTTPS】');
    const insecOk = await page.evaluate(() => { try { Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true }); return window.isSecureContext === false; } catch (e) { return false; } });
    if (insecOk) {
      await page.evaluate(() => document.getElementById('btn-pwa-install').click()); await sleep(350);
      const ih = await page.evaluate(() => ({ disp: getComputedStyle(document.getElementById('pwa-help-mask')).display, title: document.getElementById('pwa-help-title').textContent, body: document.getElementById('pwa-help-body').textContent }));
      check(ih.disp === 'flex' && ih.title === '需要 HTTPS 地址才能安装' && /HTTPS/.test(ih.title + ih.body), 'HTTP 访问时点击 → 说明浏览器要求 HTTPS 才能安装为桌面应用', ih.title);
      await page.evaluate(() => document.getElementById('pwa-help-ok').click()); await sleep(250);
    } else { check(false, '无法模拟 isSecureContext=false（环境只读）', ''); }

    // ============ 7 · standalone 运行时不显示 ============
    console.log('\n【7 · 独立窗口（standalone）运行时不显示安装按钮】');
    {
      const c = await browser.createBrowserContext(); const p = await c.newPage(); await p.setViewport({ width: 1280, height: 800 });
      await p.evaluateOnNewDocument(() => {
        const om = window.matchMedia;
        window.matchMedia = function (q) {
          if (/display-mode:\s*standalone/.test(q)) return { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
          return om.call(window, q);
        };
      });
      await p.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(450);
      const sa = await p.evaluate(() => ({ btnHidden: document.getElementById('btn-pwa-install').hidden, disp: getComputedStyle(document.getElementById('btn-pwa-install')).display }));
      check(sa.btnHidden === true && sa.disp === 'none', '以独立应用（已安装）方式打开时不再显示页头「安装应用」按钮', JSON.stringify(sa));
      await c.close();
    }

    // ============ 8 · iOS Safari ============
    console.log('\n【8 · iOS Safari：点击页头按钮 → 图文步骤弹窗】');
    {
      const c = await browser.createBrowserContext(); const p = await c.newPage(); await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await p.setUserAgent(IOS_SAFARI_UA); p.on('pageerror', (e) => errs.push('ios:' + e.message));
      await fresh(p); await sleep(1700);
      const st = await p.evaluate(() => ({ btnHidden: document.getElementById('btn-pwa-install').hidden, banHidden: document.getElementById('pwa-install').hidden, banTitle: document.getElementById('pwa-install-title').textContent, banBtn: document.getElementById('pwa-install-btn').textContent }));
      check(st.btnHidden === false && st.banHidden === false && st.banTitle === '安装到主屏幕' && st.banBtn === '怎么安装', 'iOS Safari：页头按钮可见，底部安装条自动出现（安装到主屏幕 / 怎么安装）', JSON.stringify(st));
      await p.evaluate(() => document.getElementById('btn-pwa-install').click()); await sleep(350);
      const io = await p.evaluate(() => ({ disp: getComputedStyle(document.getElementById('pwa-ios-mask')).display, steps: document.querySelectorAll('#pwa-ios-mask .pwa-steps li').length }));
      check(io.disp === 'flex' && io.steps === 3, '点页头安装按钮 → 弹出 iOS 三步安装图文', JSON.stringify(io));
      await c.close();
    }

    // ============ 9 · 手机端布局 ============
    console.log('\n【9 · 手机端 390 / 360 / 320：图标按钮 + 无横向溢出】');
    {
      const c = await browser.createBrowserContext(); const p = await c.newPage(); p.on('pageerror', (e) => errs.push('mobile:' + e.message));
      for (const w of [390, 360, 320]) {
        await p.setViewport({ width: w, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
        await fresh(p);
        const m = await p.evaluate(() => {
          const b = document.getElementById('btn-pwa-install'); const r = b.getBoundingClientRect(); const h1 = document.querySelector('header.app h1'); const hr = h1.getBoundingClientRect();
          const hd = document.querySelector('header.app'); const ctrls = ['.cloud-toggle', '#btn-theme', '#btn-trash', '#btn-pwa-install'].map((s) => { const e = document.querySelector(s); const q = e.getBoundingClientRect(); return { s, w: Math.round(q.width), h: Math.round(q.height), right: Math.round(q.right), disp: getComputedStyle(e).display }; });
          return { hidden: b.hidden, w: Math.round(r.width), h: Math.round(r.height), txtDisp: getComputedStyle(b.querySelector('.pi-txt')).display, docOverflow: document.documentElement.scrollWidth - window.innerWidth, hdOverflow: hd.scrollWidth - hd.clientWidth, h1H: Math.round(hr.height), h1Fs: parseFloat(getComputedStyle(h1).fontSize), ctrls, h1Right: Math.round(hr.right), btnLeft: Math.round(r.left) };
        });
        const okBtn = m.hidden === false && m.h >= 40 && m.w >= 40 && m.txtDisp === 'none' && m.ctrls.every((x) => x.disp !== 'none' && x.w >= 38 && x.right <= w);
        check(okBtn && m.docOverflow <= 0 && m.hdOverflow <= 1, w + 'px：页头「安装应用」收起为图标按钮（' + m.w + '×' + m.h + '）且云/主题/回收站按钮齐全、页头无溢出', JSON.stringify({ docOv: m.docOverflow, hdOv: m.hdOverflow }));
        check(m.h1H <= m.h1Fs * 1.7 && m.h1Right <= m.btnLeft + 1, w + 'px：标题保持单行且不与安装按钮重叠（标题高 ' + m.h1H + 'px / 字号 ' + m.h1Fs + 'px）', '');
      }
      await c.close();
    }

    check(errs.length === 0, '全流程无未捕获 JS 异常', errs.slice(0, 3).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close(); await S.close();
  }
  console.log(`\n页头安装入口结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 运行异常：', e); process.exit(2); });
