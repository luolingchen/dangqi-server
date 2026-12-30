/*!
 * 档期记录工作台 · Service Worker（PWA 离线壳）
 *
 * 策略：
 *  - 预缓存应用壳（index.html / css / js / manifest / icons）；发布新版本时把 CACHE 版本号 +1，
 *    新 SW 安装完成后进入 waiting，页面（js/pwa.js）会弹出「发现新版本 → 立即刷新」，
 *    用户点击后 postMessage({type:'SKIP_WAITING'}) 激活新 SW 并刷新页面
 *  - 页面导航（navigate）：网络优先（拿到新版本顺便更新缓存），断网回退缓存的 index.html
 *  - 静态资源：网络优先（保证发版 / git pull 后普通刷新就能拿到最新 HTML/JS/CSS，不会卡在旧缓存），
 *    断网回退缓存；网络成功时顺手更新缓存
 *  - /api/*：永远走网络、绝不缓存（接口失败由页面 js/api.js 的离线队列处理，数据仍在 localStorage）
 *  - 非 GET 请求与跨域请求：不拦截
 */
const CACHE = 'dangqi-shell-v17';
const SHELL = [
  '/',
  '/index.html',
  '/css/app.css',
  '/js/merge.js',
  '/js/api.js',
  '/js/app.js',
  '/js/pwa.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // 注意：不在这里 skipWaiting —— 新版先进入 waiting，由页面提示用户「立即刷新」后再激活
  // cache: 'reload' 绕过浏览器 HTTP 缓存，确保新版本壳拿到的是服务器上的最新文件
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'GET_VERSION' && event.ports && event.ports[0]) event.ports[0].postMessage({ version: CACHE });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;          // 接口不缓存

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // 网络优先：拿到就返回并刷新缓存；断网（或网络异常）再回退到缓存
  // cache:'no-cache' 让请求每次都向服务器校验（配合 Caddy 的 no-cache 头），避免命中浏览器 HTTP 旧缓存
  // 回退用 ignoreSearch：页面里的 js/css 带 ?v=17，离线时按路径匹配到预缓存的同名文件
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
