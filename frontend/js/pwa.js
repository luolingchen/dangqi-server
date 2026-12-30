/*!
 * 档期记录工作台 · PWA 客户端脚本
 *  1) Service Worker 注册 + 「发现新版本 → 立即刷新」提示（sw.js 不再自动 skipWaiting，由这里提示用户后激活）
 *  2) 安装引导：Chrome/Edge/Android 接管 beforeinstallprompt 弹自定义安装条；iOS Safari 给图文「添加到主屏幕」步骤；
 *     已安装（standalone）或 7 天内点过「以后再说」则不显示。
 */
(function () {
  'use strict';
  var DISMISS_KEY = 'wb_dangqi_pwa_install';
  var SNOOZE_MS = 7 * 24 * 3600 * 1000;
  var $ = function (id) { return document.getElementById(id); };

  function swContext() {
    return 'serviceWorker' in navigator && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname));
  }
  function isStandalone() {
    try { if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true; } catch (e) {}
    return navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isSafariIOS() {
    return isIOS() && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios|opios|qqbrowser|micromessenger/i.test(navigator.userAgent);
  }
  function isWeChat() { return /micromessenger/i.test(navigator.userAgent); }

  // ======================= 1. Service Worker 注册 + 更新提示 =======================
  var pendingWorker = null;
  var updateBar = $('update-bar');
  var refreshing = false;

  function showUpdateBar(worker) {
    pendingWorker = worker;
    if (!updateBar) return;
    updateBar.hidden = false;
    document.body.classList.add('update-showing');
  }
  function hideUpdateBar() {
    if (updateBar) updateBar.hidden = true;
    document.body.classList.remove('update-showing');
  }

  if (updateBar) {
    var nowBtn = $('update-now'), laterBtn = $('update-later');
    if (nowBtn) nowBtn.onclick = function () {
      refreshing = true;
      if (pendingWorker) { try { pendingWorker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {} }
      // controllerchange 会触发刷新；兜底 1.2 秒后无论如何刷新一次
      setTimeout(function () { location.reload(); }, 1200);
    };
    if (laterBtn) laterBtn.onclick = function () { hideUpdateBar(); };
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing || window.__dqSwReloading) return;
      // 如果更新提示条正在显示（说明是新 SW 接管），自动刷新一次让新壳生效
      if (updateBar && !updateBar.hidden) { window.__dqSwReloading = true; location.reload(); }
    });
  }

  if (swContext()) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        function watch(worker) {
          if (!worker) return;
          worker.addEventListener('statechange', function () {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(worker);
          });
        }
        // 打开页面时若已有等待中的新版本，直接提示
        if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg.waiting);
        if (reg.installing) watch(reg.installing);
        reg.addEventListener('updatefound', function () { watch(reg.installing); });
        function check() {
          if (navigator.onLine === false) return;
          try { reg.update().catch(function () {}); } catch (e) {}
        }
        setInterval(check, 30 * 60 * 1000);                       // 每 30 分钟查一次
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') {
            check();
            // 回到页面时若还有等待中的新版本，把提示条亮出来
            if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg.waiting);
          } else if (pendingWorker) {
            // 页面切到后台时静默激活已下载好的新版本（不打断正在填写的内容）；下次回到页面自动生效
            try { pendingWorker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
          }
        });
        window.addEventListener('online', check);
      }).catch(function (e) { console.warn('ServiceWorker 注册失败（不影响使用）', e); });
    });
  }

  // ======================= 2. 安装引导 =======================
  var banner = $('pwa-install');
  var deferredPrompt = null;
  var INSTALLED_KEY = 'wb_dangqi_pwa_installed';

  function isInApp() { return /micromessenger|weibo|douyin|alipayclient/i.test(navigator.userAgent) || /QQ\//.test(navigator.userAgent); }
  function installedBefore() {
    try { return localStorage.getItem(INSTALLED_KEY) === '1' || localStorage.getItem(DISMISS_KEY) === 'never'; } catch (e) { return false; }
  }
  function markInstalled() { try { localStorage.setItem(INSTALLED_KEY, '1'); localStorage.setItem(DISMISS_KEY, 'never'); } catch (e) {} }
  function clearInstalled() {
    try { localStorage.removeItem(INSTALLED_KEY); if (localStorage.getItem(DISMISS_KEY) === 'never') localStorage.removeItem(DISMISS_KEY); } catch (e) {}
  }

  function dismissed() {
    try {
      var v = localStorage.getItem(DISMISS_KEY);
      if (!v) return false;
      if (v === 'never') return true;
      return Date.now() - (Number(v) || 0) < SNOOZE_MS;
    } catch (e) { return false; }
  }
  function snooze() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e) {}
    hideBanner();
  }
  function hideBanner() { if (banner) banner.hidden = true; }
  function showBanner(title, desc, btnText) {
    if (!banner || !swContext() || isStandalone() || dismissed()) return;
    var t = $('pwa-install-title'), d = $('pwa-install-desc'), b = $('pwa-install-btn');
    if (t) t.textContent = title;
    if (d) d.textContent = desc;
    if (b) b.textContent = btnText;
    banner.hidden = false;
  }

  // 页头「安装应用」按钮：常驻明显位置（不随安装条「以后再说」隐藏），已安装 / 独立窗口运行时隐藏
  function updateInstallBtn() {
    var btn = $('btn-pwa-install');
    if (!btn) return;
    btn.hidden = isStandalone() || installedBefore();
  }
  // 安装帮助弹窗（当前环境无法直接调起系统安装框时的手动步骤）
  function openHelp(title, html) {
    var t = $('pwa-help-title'), b = $('pwa-help-body'), m = $('pwa-help-mask');
    if (!m) return;
    if (t) t.textContent = title;
    if (b) b.innerHTML = html;
    m.style.display = 'flex';
  }
  function closeHelp() { var m = $('pwa-help-mask'); if (m) m.style.display = 'none'; }
  function openIosSheet() { var m = $('pwa-ios-mask'); if (m) m.style.display = 'flex'; }

  function doPrompt() {
    if (!deferredPrompt) return false;
    var ev = deferredPrompt;
    deferredPrompt = null;
    try {
      ev.prompt();
      if (ev.userChoice && ev.userChoice.then) {
        ev.userChoice.then(function (choice) {
          if (choice && choice.outcome === 'accepted') { hideBanner(); }
          else { setTimeout(function () { if (!isStandalone()) hideBanner(); }, 200); }
        }).catch(function () { hideBanner(); });
      }
    } catch (e) { hideBanner(); }
    return true;
  }
  // 点击「安装应用」（页头按钮 / 底部安装条主按钮）：按当前环境选最合适的安装动作
  function onInstallClick() {
    if (doPrompt()) return;
    if (isIOS()) { openIosSheet(); return; }
    if (isInApp()) {
      openHelp('请在浏览器中打开再安装',
        '当前在微信 / QQ 等内置浏览器里，无法直接安装到桌面：<br>1. 点右上角 <b>「…」</b><br>2. 选 <b>「在浏览器打开」</b><br>3. 回到页面点顶部 <b>「安装应用」</b> 即可');
      return;
    }
    if (window.isSecureContext === false) {
      openHelp('需要 HTTPS 地址才能安装',
        '当前通过 HTTP 访问，浏览器要求 <b>HTTPS</b> 才能安装为桌面应用。<br>请改用 <b>https://</b> 域名访问后再点「安装应用」；<br>也可先用浏览器菜单里的「添加到主屏幕 / 创建快捷方式」（仅快捷方式，离线能力有限）。');
      return;
    }
    openHelp('安装到桌面',
      '没有自动弹出安装框？可以手动安装：<br>· <b>Chrome / Edge 电脑</b>：点地址栏右侧的<b>安装图标</b>，或菜单「投放、保存和分享 → 安装页面为应用」<br>· <b>安卓浏览器</b>：菜单「安装应用 / 添加到主屏幕」<br>· <b>Safari（Mac）</b>：菜单「文件 → 添加到程序坞」');
  }

  // Android / 桌面 Chrome、Edge：接管系统安装提示
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    clearInstalled();                // 之前卸载过、或记录过已安装 → 现在可重新安装
    updateInstallBtn();
    setTimeout(function () {
      if (!deferredPrompt) return;   // 期间已安装/已消费
      showBanner('安装到桌面', '离线也能用，打开更快', '安装');
    }, 1200);
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    markInstalled();
    hideBanner();
    updateInstallBtn();
  });

  // iOS Safari 没有 beforeinstallprompt：直接给图文步骤
  if (swContext() && !isStandalone() && !isWeChat()) {
    if (isSafariIOS()) {
      setTimeout(function () { showBanner('安装到主屏幕', '像 App 一样全屏打开，离线可用', '怎么安装'); }, 1500);
    }
  }

  var installBtn = $('pwa-install-btn');
  if (installBtn) installBtn.onclick = onInstallClick;
  var headerInstallBtn = $('btn-pwa-install');
  if (headerInstallBtn) headerInstallBtn.onclick = onInstallClick;
  var laterBtn = $('pwa-install-later');
  if (laterBtn) laterBtn.onclick = snooze;

  // iOS 步骤弹窗 / 安装帮助弹窗关闭
  var iosMask = $('pwa-ios-mask');
  function closeIosSheet() { if (iosMask) iosMask.style.display = 'none'; }
  var iosClose = $('pwa-ios-close'), iosOk = $('pwa-ios-ok');
  if (iosClose) iosClose.onclick = closeIosSheet;
  if (iosOk) iosOk.onclick = function () { closeIosSheet(); snooze(); };
  if (iosMask) iosMask.onclick = function (e) { if (e.target === iosMask) closeIosSheet(); };
  var helpMask = $('pwa-help-mask');
  var helpClose = $('pwa-help-close'), helpOk = $('pwa-help-ok');
  if (helpClose) helpClose.onclick = closeHelp;
  if (helpOk) helpOk.onclick = closeHelp;
  if (helpMask) helpMask.onclick = function (e) { if (e.target === helpMask) closeHelp(); };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeHelp(); closeIosSheet(); } });

  updateInstallBtn();
  if (window.matchMedia) {
    try {
      var mqStandalone = window.matchMedia('(display-mode: standalone)');
      if (mqStandalone && mqStandalone.addEventListener) mqStandalone.addEventListener('change', updateInstallBtn);
    } catch (e) {}
  }
})();
