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
        document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
        window.addEventListener('online', check);
      }).catch(function (e) { console.warn('ServiceWorker 注册失败（不影响使用）', e); });
    });
  }

  // ======================= 2. 安装引导 =======================
  var banner = $('pwa-install');
  var deferredPrompt = null;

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

  // Android / 桌面 Chrome、Edge：接管系统安装提示
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    setTimeout(function () {
      if (!deferredPrompt) return;                              // 期间已安装/已消费
      showBanner('安装到桌面', '离线也能用，打开更快', '安装');
    }, 1200);
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    try { localStorage.setItem(DISMISS_KEY, 'never'); } catch (e) {}
    hideBanner();
  });

  // iOS Safari 没有 beforeinstallprompt：直接给图文步骤
  if (swContext() && !isStandalone() && !isWeChat()) {
    if (isSafariIOS()) {
      setTimeout(function () { showBanner('安装到主屏幕', '像 App 一样全屏打开，离线可用', '怎么安装'); }, 1500);
    }
  }

  var installBtn = $('pwa-install-btn');
  if (installBtn) installBtn.onclick = function () {
    if (deferredPrompt) {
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
      return;
    }
    // iOS：弹出图文步骤
    var m = $('pwa-ios-mask');
    if (m) m.style.display = 'flex';
  };
  var laterBtn = $('pwa-install-later');
  if (laterBtn) laterBtn.onclick = snooze;

  // iOS 步骤弹窗关闭
  var iosMask = $('pwa-ios-mask');
  function closeIosSheet() { if (iosMask) iosMask.style.display = 'none'; }
  var iosClose = $('pwa-ios-close'), iosOk = $('pwa-ios-ok');
  if (iosClose) iosClose.onclick = closeIosSheet;
  if (iosOk) iosOk.onclick = function () { closeIosSheet(); snooze(); };
  if (iosMask) iosMask.onclick = function (e) { if (e.target === iosMask) closeIosSheet(); };
})();
