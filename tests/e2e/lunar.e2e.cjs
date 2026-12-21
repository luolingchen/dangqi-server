#!/usr/bin/env node
/**
 * 农历显示 + 公历/农历一键切换 端到端测试
 *  - 日历头部有「农历」按钮，默认公历模式（今天格是数字）
 *  - 点击切到农历模式：所有格子显示农历（初一显示月份名，其余显示「初二…三十」），今天格与 solarToLunar 结果一致，按钮变「公历」
 *  - 偏好写入 localStorage，刷新后保持
 *  - 再点一次切回公历模式
 *  - 公历模式悬停 title 带农历，农历模式悬停 title 带公历
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const now = new Date();
const TODAY = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
const TODAY_DAY = String(now.getDate());

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage(); await page.setViewport({ width: 1000, height: 900 });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(450);

    const s0 = await page.evaluate(() => {
      const tn = document.querySelector('.cell.today .dnum');
      return { btn: document.getElementById('btn-cal-mode').textContent, inHead: !!document.querySelector('.cal-head #btn-cal-mode'), todayNum: tn.textContent, todayTitle: tn.getAttribute('title') || '', lunarClass: tn.classList.contains('lunar'), mode: localStorage.getItem('wb_dangqi_cal_mode') };
    });
    check(s0.inHead && s0.btn === '农历' && s0.mode !== 'lunar', '日历头部有「农历」切换按钮（默认公历模式）', JSON.stringify({ btn: s0.btn, mode: s0.mode }));
    check(!s0.lunarClass && s0.todayNum === TODAY_DAY, '默认公历模式：今天格显示公历日数字「' + TODAY_DAY + '」', s0.todayNum);
    check(/^农历 .+/.test(s0.todayTitle), '公历模式下悬停 title 带农历日期（不破坏现有简洁样式）', s0.todayTitle);

    // 切到农历
    await page.click('#btn-cal-mode'); await sleep(300);
    const s1 = await page.evaluate((d) => {
      const [Y, M, D] = d.split('-').map(Number);
      const lu = window.solarToLunar(Y, M, D);
      const exp = lu.day === 1 ? lu.text.replace(/初一$/, '') : lu.text.slice(-2);
      const tn = document.querySelector('.cell.today .dnum');
      const cells = Array.from(document.querySelectorAll('#cal-grid .cell:not(.other)'));
      let chuyi = null;
      for (const c of cells) {
        const ds = c.getAttribute('data-date').split('-').map(Number);
        const l = window.solarToLunar(ds[0], ds[1], ds[2]);
        if (l && l.day === 1) { chuyi = { date: c.getAttribute('data-date'), text: c.querySelector('.dnum').textContent, full: l.text }; break; }
      }
      return { btn: document.getElementById('btn-cal-mode').textContent, todayText: tn.textContent, todayLunar: tn.classList.contains('lunar'), todayTitle: tn.getAttribute('title'), expLunar: exp, luText: lu.text, chuyi, mode: localStorage.getItem('wb_dangqi_cal_mode'), allLunar: cells.every((c) => c.querySelector('.dnum').classList.contains('lunar')), cellCount: cells.length };
    }, TODAY);
    check(s1.btn === '公历', '点一下切换：按钮文字变为「公历」（再点切回）', s1.btn);
    check(s1.todayLunar && s1.todayText === s1.expLunar, '农历模式：今天格显示农历「' + s1.todayText + '」（完整 ' + s1.luText + '）', 'exp=' + s1.expLunar);
    check(s1.allLunar && s1.cellCount >= 28, '农历模式下所有日期格都显示农历（共 ' + s1.cellCount + ' 格）', '');
    check(s1.todayTitle === '公历 ' + TODAY, '农历模式下悬停 title 给出对应公历日期', s1.todayTitle);
    if (s1.chuyi) check(/月$/.test(s1.chuyi.text) && s1.chuyi.full === s1.chuyi.text + '初一', '初一格显示月份名「' + s1.chuyi.text + '」（完整 ' + s1.chuyi.full + '，' + s1.chuyi.date + '）', '');
    else console.log('  · 本月无农历初一格，跳过月份名断言');
    check(s1.mode === 'lunar', '偏好写入 localStorage（wb_dangqi_cal_mode=lunar）', s1.mode);

    // 刷新后保持
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);
    const s2 = await page.evaluate(() => { const tn = document.querySelector('.cell.today .dnum'); return { btn: document.getElementById('btn-cal-mode').textContent, lunar: tn.classList.contains('lunar'), text: tn.textContent }; });
    check(s2.btn === '公历' && s2.lunar && s2.text === s1.expLunar, '刷新后保持农历模式（记住偏好）', JSON.stringify(s2));

    // 切回公历
    await page.click('#btn-cal-mode'); await sleep(300);
    const s3 = await page.evaluate(() => { const tn = document.querySelector('.cell.today .dnum'); return { btn: document.getElementById('btn-cal-mode').textContent, lunar: tn.classList.contains('lunar'), text: tn.textContent, mode: localStorage.getItem('wb_dangqi_cal_mode') }; });
    check(s3.btn === '农历' && !s3.lunar && s3.text === TODAY_DAY && s3.mode === 'solar', '再点一次切回公历模式并记住偏好', JSON.stringify(s3));

    check(errors.length === 0, '无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close();
    await S.close();
  }
  console.log(`\n农历切换结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
