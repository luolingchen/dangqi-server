#!/usr/bin/env node
/**
 * 本地存储护栏回归测试 —— test_e2e_guard.cjs
 *
 * 用法：node test_e2e_guard.cjs（需 NODE_PATH 指向含 puppeteer-core 的 node_modules）
 *
 * 场景 A（正常路径）：页面加载 → 无报错 → favicon 生效 → 日历/统计渲染 → localStorage 落盘
 * 场景 B（配额爆掉）：对 wb_dangqi_* 的 setItem 注入 QuotaExceededError
 *   → 期望：页面不崩（无 uncaught）、出现错误 Toast（含备份引导）、日历仍正常渲染、写入确被拒绝
 *
 * 注意：两场景各用独立 browser context —— 否则同 origin 的 localStorage 会串味
 *      （第一版脚本就栽在这里：场景 A 写入的 6 个键残留，导致场景 B 断言误判）
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const WEB = path.join(__dirname, '..', '..', 'frontend');
const PORT = 8899;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(WEB, p);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let pass = 0, fail = 0;
const check = (ok, label, extra) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`);
};

async function run(browser, label, injectQuota) {
  console.log(`\n【${label}】`);
  const ctx = await browser.createBrowserContext();      // 独立上下文 = 独立 localStorage
  const page = await ctx.newPage();
  await page.setViewport({ width: 1000, height: 900 });

  const errors = [], consoleErrs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrs.push(m.text()); });

  if (injectQuota) {
    await page.evaluateOnNewDocument(() => {
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (typeof k === 'string' && k.indexOf('wb_dangqi') === 0) {
          const err = new Error('The quota has been exceeded.');
          err.name = 'QuotaExceededError';
          err.code = 22;
          throw err;
        }
        return orig.apply(this, arguments);
      };
    });
  }

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise(r => setTimeout(r, 400));   // Toast 存活 2s，必须在这个窗口内取样

  // 1. 无未捕获异常（场景 B 的关键：save 内的异常必须被吞住）
  check(errors.length === 0, '无未捕获 JS 异常', errors.length ? errors.slice(0, 2).join(' | ') : '0 条');

  // 2. 页面结构正常渲染（证明 renderAll 没被打断）
  const cells = await page.$$eval('#cal-grid > *', els => els.length).catch(() => 0);
  check(cells > 20, '日历渲染完整', cells + ' 个格子');
  const ymLabel = await page.$eval('#ym-label', el => el.textContent.trim()).catch(() => '');
  check(/\d{4}\s*年\s*\d{1,2}\s*月/.test(ymLabel), '月份标签正常', ymLabel);

  // 3. favicon 已生效（存在 icon link，浏览器就不会再去请求 /favicon.ico）
  const icon = await page.$eval('link[rel="icon"]', el => el.getAttribute('href')).catch(() => null);
  check(!!icon && icon.indexOf('data:image/svg+xml') === 0, 'favicon 为内嵌 SVG', icon ? icon.slice(0, 30) + '…' : '缺失');

  // 场景 B：空台账启动不再自动写 localStorage，用 UI 新建一条档期来触发 save() 的写入（命中配额注入）
  if (injectQuota) {
    await page.click('.cell.today:not(.other)');
    await new Promise(r => setTimeout(r, 350));
    await page.click('#drawer-new');
    await new Promise(r => setTimeout(r, 250));
    await page.type('#f-client', '配额测试客户');
    await page.evaluate(() => { document.getElementById('f-project').value = '配额测试项目'; });
    await page.click('#form-save');
    await new Promise(r => setTimeout(r, 300));
  }

  // 4. 存储行为
  const state = await page.evaluate(() => {
    const keys = Object.keys(localStorage).filter(k => k.indexOf('wb_dangqi') === 0);
    let probeBlocked = false;
    try { localStorage.setItem('wb_dangqi_probe', '1'); } catch (e) { probeBlocked = true; }
    return {
      keys,
      probeBlocked,
      toast: Array.from(document.querySelectorAll('#toast-root .toast')).map(e => e.textContent.trim()).join(' | '),
    };
  });

  if (injectQuota) {
    check(state.probeBlocked, '配额注入确已生效', state.probeBlocked ? '写入被拦' : '未拦截');
    check(state.keys.length === 0, '写入确被拒绝（无残留脏数据）', state.keys.length + ' 个键');
    check(state.toast.length > 0, '写入失败时给出可见提示', state.toast.slice(0, 40) || '（无提示）');
    check(/导出|备份/.test(state.toast), '提示中包含备份引导', '');
  } else {
    const evRaw = await page.evaluate(() => localStorage.getItem('wb_dangqi_events'));
    check(evRaw === null, '首次进入为空台账：不预置演示档期', evRaw === null ? 'wb_dangqi_events 未写入' : evRaw.slice(0, 60));
    check(!state.toast.length, '正常路径不弹错误提示', state.toast ? '（意外提示：' + state.toast + '）' : '干净');
  }

  // 5. 统计页可渲染
  await page.click('[data-tab="stat"]').catch(() => {});
  await new Promise(r => setTimeout(r, 500));
  const statCards = await page.$$eval('#stats-grid > *', els => els.length).catch(() => 0);
  check(statCards >= 5, '统计页卡片渲染', statCards + ' 张');
  await page.click('[data-tab="cal"]').catch(() => {});
  await new Promise(r => setTimeout(r, 300));

  // 6. 控制台错误（排除资源类噪音）
  const realErrs = consoleErrs.filter(t => !/favicon|404|Failed to load resource|supabase|quota/i.test(t));
  check(realErrs.length === 0, '无控制台错误', realErrs.length ? realErrs.slice(0, 2).join(' | ') : '0 条');

  await ctx.close();
}

(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    await run(browser, '场景 A · 正常路径', false);
    await run(browser, '场景 B · 本地存储配额耗尽', true);
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`\n端到端结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); server.close(); process.exit(2); });
