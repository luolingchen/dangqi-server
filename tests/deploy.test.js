'use strict';
/** 部署与 PWA 静态资产自检：compose 自愈配置、watchdog 脚本、PWA 壳文件齐全、Caddy/nginx 的 sw.js 缓存策略 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('compose：api 带 autoheal 标签 + restart 策略 + autoheal 旁路容器 + 备份/告警环境变量', () => {
  const t = read('deploy/docker-compose.yml');
  assert.match(t, /autoheal:\s*"true"/);
  assert.match(t, /image:\s*willfarrell\/autoheal/);
  assert.match(t, /AUTOHEAL_CONTAINER_LABEL:\s*autoheal/);
  assert.match(t, /\/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
  assert.match(t, /BACKUP_INTERVAL_HOURS:/);
  assert.match(t, /BACKUP_DIR:\s*\/data\/backups/);
  assert.match(t, /MIRROR_ALERT_MINUTES:/);
  assert.ok((t.match(/restart:\s*unless-stopped/g) || []).length >= 3, 'api / caddy / autoheal 都应有 restart: unless-stopped');
});

test('watchdog 脚本：bash 语法正确，含连续失败计数与 systemctl restart', () => {
  const p = path.join(ROOT, 'deploy', 'systemd', 'dangqi-watchdog.sh');
  execFileSync('bash', ['-n', p], { stdio: 'pipe' });
  const t = fs.readFileSync(p, 'utf8');
  assert.match(t, /systemctl restart/);
  assert.match(t, /MAX_FAIL/);
  assert.match(t, /\/api\/healthz/);
  assert.match(read('deploy/systemd/dangqi-watchdog.timer'), /OnUnitActiveSec=1min/);
});

test('PWA 壳资产齐全：manifest / sw.js / 图标 / index 引用 / SHELL 预缓存清单全部存在', () => {
  const index = read('frontend/index.html');
  assert.match(index, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(index, /rel="apple-touch-icon"/);
  assert.match(index, /<script src="js\/pwa\.js(?:\?v=\d+)?"><\/script>/);
  assert.match(read('frontend/js/pwa.js'), /serviceWorker\.register\('sw\.js'\)/);
  const manifest = JSON.parse(read('frontend/manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);
  for (const ic of manifest.icons) {
    const f = path.join(ROOT, 'frontend', ic.src);
    assert.ok(fs.existsSync(f), '缺少图标 ' + ic.src);
    const st = fs.statSync(f);
    assert.ok(st.size > 500, '图标不应为空 ' + ic.src);
    const [w, h] = ic.sizes.split('x').map(Number);
    assert.ok(w >= 180 && w === h, '图标尺寸异常 ' + ic.sizes);
    // PNG 魔数 + IHDR 宽高
    const buf = fs.readFileSync(f);
    assert.equal(buf.slice(1, 4).toString('ascii'), 'PNG');
    assert.equal(buf.readUInt32BE(16), w);
    assert.equal(buf.readUInt32BE(20), h);
  }
  const sw = read('frontend/sw.js');
  const shellBlock = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellBlock, 'sw.js 应有 SHELL 清单');
  const urls = Array.from(shellBlock[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
  assert.ok(urls.includes('/index.html') && urls.includes('/js/app.js') && urls.includes('/css/app.css'));
  for (const u of urls) {
    const rel = u === '/' ? '/index.html' : u;
    assert.ok(fs.existsSync(path.join(ROOT, 'frontend', rel)), 'SHELL 列出了不存在的文件：' + u);
  }
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\) return/, 'sw.js 不应缓存 /api/*');
});

test('PWA 安装引导与更新提示：界面元素、脚本逻辑、SW 消息握手齐全', () => {
  const index = read('frontend/index.html');
  assert.match(index, /id="pwa-install"/);
  assert.match(index, /id="pwa-install-btn"/);
  assert.match(index, /id="pwa-ios-mask"/);
  assert.match(index, /id="update-bar"/);
  assert.match(index, /id="update-now"/);
  const pwa = read('frontend/js/pwa.js');
  assert.match(pwa, /beforeinstallprompt/);
  assert.match(pwa, /appinstalled/);
  assert.match(pwa, /isSafariIOS/);
  assert.match(pwa, /SKIP_WAITING/);
  assert.match(pwa, /updatefound/);
  assert.match(pwa, /wb_dangqi_pwa_install/);
  const sw = read('frontend/sw.js');
  assert.match(sw, /data\.type === 'SKIP_WAITING'\) self\.skipWaiting\(\)/);
  // install 阶段不能自动 skipWaiting，否则永远不会出现「等待中」的新版本可供提示
  const installBlock = sw.match(/addEventListener\('install'[\s\S]*?\}\);/);
  assert.ok(installBlock && !/skipWaiting\s*\(/.test(installBlock[0]), 'sw.js install 阶段不应调用 skipWaiting');
  assert.match(sw, /const CACHE = 'dangqi-shell-v\d+';/);
});

test('合并内核同构一致性：shared/merge.js 与 frontend/js/merge.js 逐字节相同', () => {
  const a = fs.readFileSync(path.join(ROOT, 'shared', 'merge.js'));
  const b = fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'merge.js'));
  assert.ok(a.equals(b), 'frontend/js/merge.js 与 shared/merge.js 不一致，请重新复制（否则浏览器端合并规则会落后于服务端）');
});

test('防旧缓存加固：SW 静态资源网络优先（断网才用缓存）、安装绕过 HTTP 缓存、入口 HTML no-cache、页面显示前端版本', () => {
  const sw = read('frontend/sw.js');
  const fetchBlock = sw.slice(sw.indexOf("self.addEventListener('fetch'"));
  assert.match(fetchBlock, /event\.respondWith\(\s*fetch\(req(?:,\s*\{[^}]*\})?\)[\s\S]*?\.catch\(\(\) => caches\.match\(req(?:,\s*\{[^}]*\})?\)\)/, '静态资源应以网络优先，失败才回退缓存');
  assert.ok(!/return cached \|\| network/.test(fetchBlock), '不应再使用缓存优先（stale-while-revalidate）策略');
  assert.match(sw, /cache:\s*'reload'/, 'install 预缓存应绕过浏览器 HTTP 缓存');
  assert.match(sw, /const CACHE = 'dangqi-shell-v\d+';/);
  const caddy = read('deploy/Caddyfile');
  assert.match(caddy, /@html path \/ \/index\.html/);
  assert.match(caddy, /header @html Cache-Control "no-cache"/);
  const index = read('frontend/index.html');
  assert.match(index, /id="app-ver"/, '备份区应有版本号占位（由 JS 写入，避免 HTML 新/JS 旧时误报版本）');
  const app = read('frontend/js/app.js');
  assert.match(app, /data-app-ver/);
  assert.match(app, /前端版本 v\d+ · 缓存 dangqi-shell-v\d+/, '版本号应由 app.js 写入');
});

test('发版防旧缓存：index.html 的 js/css 引用带 ?v= 版本号（穿透旧 SW 缓存），SW 回退缓存忽略查询串，Caddy 对 js/css 也设 no-cache', () => {
  const index = read('frontend/index.html');
  const css = index.match(/href="css\/app\.css\?v=(\d+)"/);
  const scripts = Array.from(index.matchAll(/<script src="js\/[a-z]+\.js\?v=(\d+)"><\/script>/g)).map((m) => m[1]);
  assert.ok(css && css[1], 'css 引用应带 ?v=N 版本号');
  assert.ok(scripts.length === 4 && scripts.every((v) => v === css[1]), '4 个本地脚本都应带同一个 ?v=N 版本号');
  const sw = read('frontend/sw.js');
  assert.match(sw, /caches\.match\(req, \{ ignoreSearch: true \}\)/, 'SW 缓存回退应按路径忽略 ?v= 查询串');
  assert.match(sw, /fetch\(req, \{ cache: 'no-cache' \}\)/, 'SW 静态资源请求应绕过浏览器 HTTP 缓存');
  const caddy = read('deploy/Caddyfile');
  assert.match(caddy, /@assets path \*\.js \*\.css/);
  assert.match(caddy, /header @assets Cache-Control "no-cache"/);
});

test('反向代理：Caddy 与 nginx 对 sw.js 设 no-cache，manifest 声明正确 MIME', () => {
  const caddy = read('deploy/Caddyfile');
  assert.match(caddy, /@sw path \/sw\.js/);
  assert.match(caddy, /header @sw Cache-Control "no-cache"/);
  assert.match(caddy, /@manifest path \/manifest\.webmanifest/);
  const nginx = read('deploy/nginx/dangqi.conf');
  assert.match(nginx, /location = \/sw\.js/);
  assert.match(nginx, /application\/manifest\+json/);
});
