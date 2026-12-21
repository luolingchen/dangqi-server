#!/usr/bin/env node
/**
 * 导入链路回归测试 —— test_e2e_import.cjs
 *
 * 覆盖（针对技术报告 D7：importJSON 缺日期兜底 → parseDate(undefined) 抛错 → 整页白屏）：
 *   1. 导入含非法日期的文件时，页面不白屏、无未捕获异常
 *   2. 非法条目被显式跳过并计数，合法条目照常入库
 *   3. 落盘数据中不存在非法 date（否则白屏只是推迟到下次刷新）
 *   4. 导入后渲染链路正常，且刷新后仍能正常启动
 *
 * 用法：node test_e2e_import.cjs
 *   （需 NODE_PATH 指向含 puppeteer-core 的 node_modules，并使用系统 Chrome）
 */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const WEB = path.join(__dirname, '..', '..', 'frontend');
const PORT = 8897;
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
  await page.setViewport({ width: 1000, height: 900 });

  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  // importJSON 用 confirm 做合并预览；统一接受并记录文案
  let confirmText = '';
  page.on('dialog', async d => { confirmText = d.message(); await d.accept(); });

  // 构造测试数据：2 条合法 + 6 条非法日期（写入系统临时目录，脚本自包含、无外部依赖）
  const fixture = path.join(os.tmpdir(), 'dangqi-import-fixture-bad-date.json');
  fs.writeFileSync(fixture, JSON.stringify({
    app: 'dangqi-workbench', version: 1, categories: ['拍摄', '会议'],
    events: [
      { id: 'ok1', date: '2026-11-01', client: '合法客户A', project: '婚礼跟拍', amount: 12000, payments: [{ amount: 3000, date: '2026-10-01' }] },
      { id: 'ok2', date: '2026-11-02', client: '合法客户B', project: '宴会跟拍', amount: 5000, payments: [{ amount: 1000, date: 'bad-date' }] },
      { id: 'bad1', date: null, client: '空日期null', project: 'X' },
      { id: 'bad2', date: '2026-02-30', client: '2月30日', project: 'X' },
      { id: 'bad3', client: '缺日期字段', project: 'X' },
      { id: 'bad4', date: 'abc', client: '乱码日期', project: 'X' },
      { id: 'bad5', date: '', client: '空串日期', project: 'X' },
      { id: 'bad6', date: '2026/11/03', client: '斜杠日期', project: 'X' },
    ],
  }, null, 2));

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 400));

  const before = await page.$$eval('#cal-grid > *', els => els.length);

  // 触发导入：文件含 2 条合法 + 6 条非法日期
  const input = await page.$('#file-input');
  await input.uploadFile(fixture);
  await page.evaluate(() => document.getElementById('file-input').dispatchEvent(new Event('change', { bubbles: true })));
  await new Promise(r => setTimeout(r, 1000));

  console.log('【导入含非法日期的文件】');
  check(errors.length === 0, '导入过程中无未捕获异常', errors.length ? errors.slice(0, 2).join(' | ') : '0 条');

  // 白屏检测：body 有可见内容、日历格子仍在
  const after = await page.$$eval('#cal-grid > *', els => els.length).catch(() => 0);
  check(after > 20, '页面未白屏，日历仍完整渲染', after + ' 个格子（导入前 ' + before + '）');

  const confirmHit = /新增\s*2/.test(confirmText) && /6\s*条[^。]*跳过/.test(confirmText);
  check(confirmHit, '预览弹窗正确告知新增 2 / 跳过 6', confirmText.replace(/\n/g, ' ⏎ ').slice(0, 90));

  // 落盘数据核查：非法日期绝不允许写进去
  const store = await page.evaluate(() => {
    const raw = localStorage.getItem('wb_dangqi_events');
    if (!raw) return { count: 0, bad: [], clients: [] };
    const arr = JSON.parse(raw);
    const bad = arr.filter(e => !/^\d{4}-\d{2}-\d{2}$/.test(String(e.date))).map(e => e.client + ':' + e.date);
    return { count: arr.length, bad, clients: arr.map(e => e.client) };
  });
  check(store.bad.length === 0, '落盘数据中无非法日期', store.bad.length ? store.bad.join(', ') : '全部合法');
  check(store.clients.includes('合法客户A') && store.clients.includes('合法客户B'), '合法条目已入库', '共 ' + store.count + ' 条');
  check(!store.clients.some(c => /空日期|2月30日|缺日期|乱码|空串|斜杠/.test(c)), '非法条目均未入库', '');

  // 渲染链路仍可用
  await page.click('[data-tab="stat"]').catch(() => {});
  await new Promise(r => setTimeout(r, 500));
  const statCards = await page.$$eval('#stats-grid > *', els => els.length).catch(() => 0);
  check(statCards >= 5, '导入后统计页可渲染', statCards + ' 张卡片');

  // 关键回归：刷新一次，确认落盘数据能正常加载（白屏常在下次启动才暴露）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 800));
  const afterReload = await page.$$eval('#cal-grid > *', els => els.length).catch(() => 0);
  const reloadErrs = errors.length;
  check(afterReload > 20, '刷新后正常启动（白屏未推迟到下次加载）', afterReload + ' 个格子');
  check(reloadErrs === 0, '刷新过程中无未捕获异常', reloadErrs + ' 条');

  console.log(`\n导入路径结果：${pass} 通过 / ${fail} 失败`);
  await browser.close();
  server.close();
  try { fs.unlinkSync(fixture); } catch (e) { /* 清理临时数据 */ }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); server.close(); process.exit(2); });
