#!/usr/bin/env node
/**
 * 脏数据容错回归测试 —— test_e2e_dirty.cjs
 *
 * 用法：node test_e2e_dirty.cjs（需 NODE_PATH 指向含 puppeteer-core 的 node_modules）
 *
 * 背景：本次给 importJSON 加了日期校验（第一道闸），同时把 parseDate 加固成不抛异常（第二道闸）。
 * 本脚本验证第二道闸是否有意义 —— 即「数据已经被污染」时页面还能不能起来：
 *   1. 对照实验：旧写法 s.split('-') 遇到 null 确实抛 TypeError（证明风险真实存在）
 *   2. 直接往 localStorage 塞入 date 为 null / 缺失 的脏事件，刷新页面
 *      → 期望：不白屏、无未捕获异常、日历照常渲染
 *   这对应真实场景：旧版本写坏的数据、跨端同步来的异常数据、手工改过的 JSON。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const WEB = path.join(__dirname, '..', '..', 'frontend');
const PORT = 8896;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(WEB, p);
  if (!fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let pass = 0, fail = 0;
const check = (ok, label, extra) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`);
};

(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 400));

  // 对照实验：旧实现的行为
  const legacy = await page.evaluate(() => {
    const results = {};
    for (const [k, v] of [['null', null], ['undefined', undefined], ['数字', 20260806], ['空串', '']]) {
      try { v.split('-'); results[k] = '不抛错'; }
      catch (e) { results[k] = e.constructor.name; }
    }
    return results;
  });
  const legacyThrows = ['null', 'undefined', '数字'].every(k => legacy[k] === 'TypeError');
  check(legacyThrows, '对照：旧写法 s.split("-") 对 null/undefined/数字 均抛 TypeError', JSON.stringify(legacy));
  console.log('    ↑ 这就是「导入缺 date 的 JSON → 整页白屏」的机制：异常在 renderAll 中抛出，后续渲染全部中断');

  // 注入脏数据：模拟旧版本曾经写坏的记录
  const injected = await page.evaluate(() => {
    const nowIso = new Date().toISOString();
    const arr = JSON.parse(localStorage.getItem('wb_dangqi_events') || '[]');
    arr.push({ id: 'dirty_null', date: null, client: '脏数据-日期null', project: 'X', category: '拍摄', amount: 1000, payments: [], createdAt: nowIso, updatedAt: nowIso });
    arr.push({ id: 'dirty_missing', client: '脏数据-缺日期字段', project: 'X', category: '拍摄', amount: 2000, payments: [], createdAt: nowIso, updatedAt: nowIso });
    arr.push({ id: 'dirty_bad', date: '2026-99-99', client: '脏数据-非法月日', project: 'X', category: '拍摄', amount: 3000, payments: [], createdAt: nowIso, updatedAt: nowIso });
    localStorage.setItem('wb_dangqi_events', JSON.stringify(arr));
    return arr.length;
  });
  console.log(`\n【脏数据容错】已写入 3 条异常事件（共 ${injected} 条），刷新页面`);

  errors.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 900));

  check(errors.length === 0, '加载脏数据时无未捕获异常', errors.length ? errors.slice(0, 2).join(' | ') : '0 条');
  const cells = await page.$$eval('#cal-grid > *', els => els.length).catch(() => 0);
  check(cells > 20, '页面未白屏，日历照常渲染', cells + ' 个格子');
  const ym = await page.$eval('#ym-label', el => el.textContent.trim()).catch(() => '');
  check(/\d{4}\s*年/.test(ym), '月份标签正常', ym);

  await page.click('[data-tab="stat"]').catch(() => {});
  await new Promise(r => setTimeout(r, 500));
  const cards = await page.$$eval('#stats-grid > *', els => els.length).catch(() => 0);
  check(cards >= 5, '统计页在脏数据下仍可渲染', cards + ' 张卡片');

  await page.click('[data-tab="ledger"]').catch(() => {});
  await new Promise(r => setTimeout(r, 400));
  const ledgerCount = await page.$eval('#ledger-count', el => el.textContent.trim()).catch(() => '');
  check(!!ledgerCount, '台账页在脏数据下仍可渲染', ledgerCount);
  check(errors.length === 0, '全程无未捕获异常', errors.length + ' 条');

  console.log(`\n脏数据容错结果：${pass} 通过 / ${fail} 失败`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); server.close(); process.exit(2); });
