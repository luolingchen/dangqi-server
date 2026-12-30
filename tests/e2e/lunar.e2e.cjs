#!/usr/bin/env node
/**
 * 日历同格双显（公历大字 + 农历小字）端到端测试
 *  - 不再有「农历/公历」切换按钮：每格始终同时显示公历数字与农历
 *  - 公历数字保持原字号（桌面 15px / 窄屏 13px）居中；农历小字在其下方（初一显示月份名，如「冬月」）
 *  - 多视口宽度（320–1100px）实测：农历小字不超出格子；日期双行区与右上角客户角标不重叠；横向居中
 */
'use strict';
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startTestServer, sleep } = require('../helpers.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const pad = (n) => (n < 10 ? '0' : '') + n;
const rel = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const now = new Date();
const TODAY = rel(0);
const TODAY_DAY = String(now.getDate());
const EV_DAY = rel(1);   // 放两条客户名较长的档期 → 角标最宽（星河/欧阳…）

let pass = 0, fail = 0;
const check = (ok, label, extra) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  → ' + extra : ''}`); };

(async () => {
  const S = await startTestServer({}, { staticDir: FRONTEND });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage(); await page.setViewport({ width: 1000, height: 900 });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(S.base + '/', { waitUntil: 'domcontentloaded' }); await sleep(350);
    const iso = new Date().toISOString();
    const mk = (id, date, client, amount) => ({ id, date, dueDate: date, client, project: '婚礼跟拍', category: '拍摄', amount, payments: [], note: '', createdAt: iso, updatedAt: iso });
    await page.evaluate((evs) => { localStorage.clear(); localStorage.setItem('wb_dangqi_events', JSON.stringify(evs)); }, [mk('t1', EV_DAY, '星河文化传媒', 8000), mk('t2', EV_DAY, '欧阳娜娜女士', 6000), mk('t3', TODAY, '王女士', 12000)]);
    await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(450);

    // ---------- 结构 ----------
    const s = await page.evaluate(() => {
      const cells = Array.from(document.querySelectorAll('#cal-grid .cell:not(.other)'));
      const tn = document.querySelector('.cell.today .cell-date');
      return {
        hasModeBtn: !!document.getElementById('btn-cal-mode'),
        cellCount: cells.length,
        allBoth: cells.every((c) => { const d = c.querySelector('.dnum'); const l = c.querySelector('.lunar-txt'); return d && /^\d+$/.test(d.textContent.trim()) && l && l.textContent.trim().length > 0; }),
        todayNum: tn.querySelector('.dnum').textContent.trim(),
        todayLunar: tn.querySelector('.lunar-txt').textContent.trim(),
        todayTitle: tn.getAttribute('title'),
      };
    });
    check(s.hasModeBtn === false, '已移除「农历/公历」切换按钮（双显常驻）', '');
    const tags = await page.evaluate((evDay, today) => { const g = (d) => { const c = document.querySelector(`.cell[data-date="${d}"]:not(.other)`); const t = c && c.querySelector('.cust-tag'); return t ? t.textContent : ''; }; return { today: g(today), ev: g(evDay) }; }, EV_DAY, TODAY);
    const seg = (t) => t.replace(/…$/, '').split('/');
    check(tags.today === '王女士' && tags.ev === '星河文/欧阳娜' && seg(tags.today).every((x) => x.length <= 3) && seg(tags.ev).every((x) => x.length <= 3), '客户角标改为前 3 字：「' + tags.today + '」「' + tags.ev + '」', JSON.stringify(tags));
    check(s.allBoth && s.cellCount >= 28, '所有 ' + s.cellCount + ' 个日期格同时显示公历数字 + 农历小字', '');
    check(s.todayNum === TODAY_DAY, '公历数字仍是原字号日期（今天 = ' + TODAY_DAY + '）', s.todayNum);

    const exp = await page.evaluate((d) => {
      const [Y, M, D] = d.split('-').map(Number);
      const lu = window.solarToLunar(Y, M, D);
      return { label: lu.day === 1 ? lu.text.replace(/初一$/, '') : lu.text.slice(-2), full: lu.text };
    }, TODAY);
    check(s.todayLunar === exp.label && s.todayTitle.indexOf('公历 ' + TODAY) >= 0 && s.todayTitle.indexOf('农历 ' + exp.full) >= 0, '农历小字与 solarToLunar 一致（今天=' + s.todayLunar + '，title 同时给出公历+农历）', s.todayTitle);

    const chuyi = await page.evaluate(() => {
      for (const c of Array.from(document.querySelectorAll('#cal-grid .cell:not(.other)'))) {
        const ds = c.getAttribute('data-date').split('-').map(Number);
        const lu = window.solarToLunar(ds[0], ds[1], ds[2]);
        if (lu && lu.day === 1) { const l = c.querySelector('.lunar-txt'); return { date: c.getAttribute('data-date'), text: l.textContent.trim(), first: l.classList.contains('lunar-first'), full: lu.text }; }
      }
      return null;
    });
    if (chuyi) check(chuyi.first && /月$/.test(chuyi.text) && chuyi.full === chuyi.text + '初一', '初一格：农历小字显示月份名并高亮「' + chuyi.text + '」（' + chuyi.full + '）', chuyi.date);
    else console.log('  · 本月无农历初一格，跳过月份名断言');

    // ---------- 多视口布局实测：不越界、不压角标、居中 ----------
    console.log('\n【多视口布局实测】');
    const widths = [1100, 768, 430, 420, 390, 375, 361, 360, 341, 340, 320];
    let badOverlap = 0, badCenter = 0, badFit = 0, badFont = [];
    for (const w of widths) {
      await page.setViewport({ width: w, height: 900 }); await sleep(160);
      const m = await page.evaluate((evDay) => {
        const pick = (date) => {
          const c = document.querySelector(`.cell[data-date="${date}"]:not(.other)`); if (!c) return null;
          const cr = c.getBoundingClientRect();
          const st = c.querySelector('.cell-date').getBoundingClientRect();
          const dn = c.querySelector('.dnum'); const dr = dn.getBoundingClientRect();
          const lu = c.querySelector('.lunar-txt'); const lr = lu.getBoundingClientRect();
          const tg = c.querySelector('.cust-tag'); const tr = tg ? tg.getBoundingClientRect() : null;
          const hit = tr ? !(tr.top >= lr.bottom || tr.bottom <= dr.top || tr.left >= Math.max(dr.right, lr.right) || tr.right <= Math.min(dr.left, lr.left)) : false;
          return { cell: Math.round(cr.width), dnumFont: getComputedStyle(dn).fontSize, lunarFont: getComputedStyle(lu).fontSize, cx: +((st.left + st.right) / 2 - (cr.left + cr.right) / 2).toFixed(1), fits: lr.left >= cr.left && lr.right <= cr.right && lr.bottom <= cr.bottom, gapTag: tr ? +(dr.top - tr.bottom).toFixed(1) : null, hit, tag: tg ? tg.textContent : null };
        };
        return { ev: pick(evDay), today: pick(new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0') + '-' + String(new Date().getDate()).padStart(2, '0')) };
      }, EV_DAY);
      const all = [m.ev, m.today].filter(Boolean);
      const hit = all.some((x) => x.hit), center = all.some((x) => Math.abs(x.cx) > 1), fit = all.some((x) => !x.fits);
      if (hit) badOverlap++; if (center) badCenter++; if (fit) badFit++;
      const wantD = w <= 768 ? '13px' : '15px';
      if (m.ev && (m.ev.dnumFont !== wantD || m.today && m.today.dnumFont !== wantD)) badFont.push(w + 'px dnum=' + (m.ev && m.ev.dnumFont));
      console.log(`  ${String(w).padStart(4)}px | 格宽 ${String(m.ev.cell).padStart(3)} | 公历 ${m.ev.dnumFont} / 农历 ${m.ev.lunarFont} | 居中偏移 ${m.ev.cx} | 与角标间距 ${m.ev.gapTag === null ? '无角标' : m.ev.gapTag}px | 重叠 ${hit} | 越界 ${!m.ev.fits}`);
    }
    check(badOverlap === 0, '11 个视口宽度：日期双行区与右上角客户角标全部无重叠', 'overlap=' + badOverlap);
    check(badCenter === 0, '11 个视口宽度：公历+农历双行整体横向严格居中（偏移 ≤1px）', 'bad=' + badCenter);
    check(badFit === 0, '11 个视口宽度：农历小字全部在格子边界内', 'bad=' + badFit);
    check(badFont.length === 0, '公历字号保持原状：桌面 15px、≤768px 13px', badFont.join(',') || '全部符合');
    check(errors.length === 0, '无未捕获 JS 异常', errors.slice(0, 2).join(' | ') || '0 条');
    await ctx.close();
  } finally {
    await browser.close();
    await S.close();
  }
  console.log(`\n同格双显结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
