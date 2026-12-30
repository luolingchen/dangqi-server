/*!
 * 档期记录工作台 · 自建服务器同步客户端（替代旧版直连 Supabase 的云端脚本）
 *
 * 对 app.js 暴露与旧版完全相同的接口：window.__dangqi_cloud.{store,signIn,signUp,signOut,syncNow,restoreSession,getMode,setMode,updateCloudUI,notifyCloud}
 *  - 本地仍以 localStorage 为离线兜底；登录后 PUT 全量快照到 /api/snapshot，由服务端做事件级 LWW 合并并返回权威快照；
 *  - GET /api/snapshot 拉取并合并；服务端把同一份数据镜像到 Supabase，mirror 状态经接口回传显示在顶部与弹窗。
 */
(function () {
  'use strict';
  var M = window.DQMerge;
  if (!M) { console.error('[cloud] DQMerge (js/merge.js) 未加载'); return; }
  var MODE_KEY = 'wb_dangqi_cloud_mode';
  var SCHEMA_VERSION = M.SCHEMA_VERSION; // 固定 1

  function readJson(key, def) { try { var raw = localStorage.getItem(key); if (raw) return JSON.parse(raw); } catch (e) {} return def; }

  function getMode() { try { var m = localStorage.getItem(MODE_KEY); if (m === 'local' || m === 'cloud') return m; } catch (e) {} return 'local'; }
  function setMode(m) { try { localStorage.setItem(MODE_KEY, m === 'cloud' ? 'cloud' : 'local'); } catch (e) {} }

  function saveTheme(t) {
    try {
      if (window.__dangqiTheme && window.__dangqiTheme.write) window.__dangqiTheme.write(t);
      else localStorage.setItem('wb_dangqi_theme', t);
    } catch (e) {}
  }

  function localData() {
    return {
      events: readJson('wb_dangqi_events', []),
      categories: readJson('wb_dangqi_categories', []),
      clients: readJson('wb_dangqi_clients', []),
      projects: readJson('wb_dangqi_projects', []),
      deletedIds: readJson('wb_dangqi_deleted_ids', []),
      trash: readJson('wb_dangqi_trash', []),
      restoredIds: readJson('wb_dangqi_restored_ids', []),
      cfgMeta: readJson('wb_dangqi_cfg_lww', null),
      theme: (function () { try { return localStorage.getItem('wb_dangqi_theme') || ''; } catch (e) { return ''; } })(),
      themeV: 2,
    };
  }

  function writeLocalData(d) {
    try {
      localStorage.setItem('wb_dangqi_events', JSON.stringify(d.events || []));
      localStorage.setItem('wb_dangqi_categories', JSON.stringify(d.categories || []));
      localStorage.setItem('wb_dangqi_clients', JSON.stringify(d.clients || []));
      localStorage.setItem('wb_dangqi_projects', JSON.stringify(d.projects || []));
      localStorage.setItem('wb_dangqi_deleted_ids', JSON.stringify(d.deletedIds || []));
      localStorage.setItem('wb_dangqi_trash', JSON.stringify(d.trash || []));
      localStorage.setItem('wb_dangqi_restored_ids', JSON.stringify(d.restoredIds || []));
      if (d.cfgMeta) localStorage.setItem('wb_dangqi_cfg_lww', JSON.stringify(d.cfgMeta));
    } catch (e) {}
    var rt = M.remoteTheme(d);
    if (rt) saveTheme(rt);
  }

  // 统一 fetch 封装：同源 Cookie 会话 + 自定义头（服务端用它做 CSRF 最小防线）
  function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    var method = opts.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') headers['X-DQ-Client'] = 'web';
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: method,
      headers: headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  }
  async function readJsonSafe(res) { try { return await res.json(); } catch (e) { return {}; } }

  function fmtAuthErr(e) {
    var msg = (e && e.message) ? e.message : String(e || '');
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) return '网络错误：无法连接服务器';
    return msg || '未知错误';
  }

  // ---------- Supabase 镜像状态自动轮询：pending 时每 2 秒问一次 /api/sync/status，成功后自动把徽标翻成「已同步」 ----------
  var _mirrorPoll = null;
  function stopMirrorPoll() { if (_mirrorPoll) { clearTimeout(_mirrorPoll); _mirrorPoll = null; } }
  function scheduleMirrorPoll(delay) {
    stopMirrorPoll();
    var cloud = window.__dangqi_cloud;
    var st = cloud && cloud.store;
    if (!st || st.mode !== 'cloud' || !st.user) return;
    var m = st._mirror;
    if (!m || !m.enabled || !m.pending) return;
    _mirrorPoll = setTimeout(pollMirrorOnce, delay || 2000);
  }
  async function pollMirrorOnce() {
    _mirrorPoll = null;
    var cloud = window.__dangqi_cloud;
    var st = cloud && cloud.store;
    if (!st || st.mode !== 'cloud' || !st.user) return;
    try {
      var res = await api('/api/sync/status');
      if (res.status === 401 || res.status === 403) return;
      if (res.ok) {
        var j = await readJsonSafe(res);
        if (j.mirror) { st._mirror = j.mirror; updateCloudUI(); }
        if (j.mirror && j.mirror.pending) {
          // 失败重试期间放慢到 5 秒，正常等待 2 秒
          scheduleMirrorPoll(j.mirror.attempts > 0 ? 5000 : 2000);
          return;
        }
        return;
      }
    } catch (e) { /* 网络抖动：稍后继续问 */ }
    scheduleMirrorPoll(5000);
  }

  function notifyCloud(msg, type) {
    var el = document.getElementById('cloud-status');
    if (el) { el.textContent = msg; el.setAttribute('data-type', type || 'idle'); }
    if (type === 'ok' || type === 'error') {
      if (typeof window.showToast === 'function') window.showToast(msg, type === 'error' ? 'error' : 'ok');
    }
    console.log('[cloud]', msg);
  }

  // 镜像是否「延迟」：服务端返回 delayed，或客户端按 pendingSince/alertAfterMs 现算（轮询间隙里阈值一过就能变色）
  function isMirrorDelayed(m) {
    if (!m || !m.pending || !m.enabled) return false;
    if (m.delayed) return true;
    var limit = Number(m.alertAfterMs) || 0;
    var since = Number(m.pendingSince) || 0;
    return !!(limit > 0 && since > 0 && (Date.now() - since) >= limit);
  }
  function mirrorDelayMinutes(m) {
    var limit = Number(m && m.alertAfterMs) || 0;
    var since = Number(m && m.pendingSince) || 0;
    var ms = since > 0 ? Math.max(Date.now() - since, limit) : limit;
    return Math.max(1, Math.round(ms / 60000));
  }

  function updateCloudUI() {
    var cloud = window.__dangqi_cloud; if (!cloud) return;
    var st = cloud.store;
    var statusEl = document.getElementById('cloud-status');
    var modeText = document.getElementById('cloud-mode-text');
    var modeToggle = document.getElementById('cloud-mode-toggle');
    var authDiv = document.getElementById('cloud-auth');
    var loggedDiv = document.getElementById('cloud-logged');
    var userEmail = document.getElementById('cloud-user-email');
    var backupSection = document.getElementById('backup-section');
    var backupBanner = document.getElementById('backup-banner');
    var mirrorInfo = document.getElementById('cloud-mirror-info');
    var retryBtn = document.getElementById('cloud-retry-mirror');
    var m = st._mirror;
    var delayed = isMirrorDelayed(m);

    if (statusEl) {
      if (st.mode === 'local') { statusEl.textContent = '单机'; statusEl.setAttribute('data-type', 'idle'); }
      else if (st.user) {
        var dt = statusEl.getAttribute('data-type');
        if (dt === 'syncing') { statusEl.textContent = '同步中…'; }
        else if (dt === 'error' && !delayed) { statusEl.textContent = '同步失败'; }
        else if (delayed) { statusEl.textContent = '镜像延迟'; statusEl.setAttribute('data-type', 'error'); }
        else if (m && m.pending) { statusEl.textContent = '镜像待同步'; statusEl.setAttribute('data-type', 'idle'); }
        else { statusEl.textContent = '已同步'; statusEl.setAttribute('data-type', 'ok'); }
      } else { statusEl.textContent = '未登录'; statusEl.setAttribute('data-type', 'error'); }
    }
    // 延迟告警 toast：同一轮 pending 只弹一次；同步恢复后复位
    if (delayed) {
      var ep = String(m.pendingSince || '1');
      if (st._mirrorAlerted !== ep) {
        st._mirrorAlerted = ep;
        if (typeof window.showToast === 'function') {
          window.showToast('Supabase 镜像已延迟超过 ' + mirrorDelayMinutes(m) + ' 分钟未同步（数据已存本服务器），可在「存储与同步」里点「重试镜像」', 'error');
        }
      }
    } else if (!m || !m.pending) {
      st._mirrorAlerted = null;
    }
    if (modeText) modeText.textContent = st.mode === 'local' ? '单机模式（仅本机浏览器）' : '云端模式（自建服务器）';
    if (modeToggle) modeToggle.textContent = st.mode === 'local' ? '切换为云端' : '切换为单机';
    if (authDiv && loggedDiv && userEmail) {
      if (st.mode === 'local') { authDiv.style.display = 'none'; loggedDiv.style.display = 'none'; }
      else if (st.user) { authDiv.style.display = 'none'; loggedDiv.style.display = 'block'; userEmail.textContent = st.user.email || ''; }
      else { authDiv.style.display = 'block'; loggedDiv.style.display = 'none'; }
    }
    if (mirrorInfo) {
      if (st.mode === 'cloud' && st.user && m) {
        if (!m.enabled) mirrorInfo.textContent = 'Supabase 镜像：服务器未配置（数据已保存在本服务器）';
        else if (delayed) mirrorInfo.textContent = 'Supabase 镜像：已延迟 ' + mirrorDelayMinutes(m) + ' 分钟未同步' + (m.lastError ? '（上次失败：' + m.lastError + '）' : '') + ' · 数据已存本服务器，正在自动重试';
        else if (m.pending) mirrorInfo.textContent = 'Supabase 镜像：待同步' + (m.lastError ? '（上次失败：' + m.lastError + '）' : '（稍后自动重试）') + ' · 数据已存本服务器';
        else mirrorInfo.textContent = 'Supabase 镜像：已同步';
      } else mirrorInfo.textContent = '';
    }
    if (retryBtn) retryBtn.style.display = (st.mode === 'cloud' && st.user && st._mirror && st._mirror.pending) ? '' : 'none';
    if (backupSection) backupSection.style.display = st.mode === 'cloud' ? 'none' : '';
    if (backupBanner) backupBanner.style.display = st.mode === 'cloud' ? 'none' : '';
  }

  window.__dangqi_cloud = {
    hooks: {},
    store: {
      mode: getMode(),
      user: null,
      session: null,
      _pushTimer: null,
      _mirror: null,
      _mirrorAlerted: null,
      _netRetry: null,
      _pushing: false,
      _pushAgain: false,

      snapshot: function () {
        return { schemaVersion: SCHEMA_VERSION, updatedAt: Date.now(), data: localData() };
      },

      // 把服务端/其他端的快照合并进本地存储（规则见 shared/merge.js）
      // 返回 true 表示本地数据确实发生了变化（需要刷新界面）；无变化返回 false（避免无谓重绘）
      mergeApply: function (payload) {
        if (!payload || payload.schemaVersion !== SCHEMA_VERSION || !payload.data) { console.warn('[cloud] 版本不兼容'); return false; }
        var cur = localData();
        var merged = M.mergeData(cur, payload.data);
        var changed = JSON.stringify(M.normalizeData(cur)) !== JSON.stringify(merged.data);
        if (changed) writeLocalData(merged.data);
        return changed;
      },

      schedulePush: function () {
        if (this.mode !== 'cloud' || !this.user) return;
        clearTimeout(this._pushTimer);
        var self = this;
        this._pushTimer = setTimeout(function () { self.pushToCloud(); }, 1500);
      },

      // 推送本地快照：服务端合并后返回权威快照，再合并回本地（等价于读-合并-写，但合并在服务端完成）
      pushToCloud: async function () {
        if (!this.user) return;
        if (this._pushing) { this._pushAgain = true; return; }
        this._pushing = true;
        var self = this;
        notifyCloud('同步中…', 'syncing');
        try {
          var res = await api('/api/snapshot', { method: 'PUT', body: this.snapshot() });
          if (res.status === 401) { this.user = null; this.session = null; updateCloudUI(); notifyCloud('登录已过期，请重新登录', 'error'); return; }
          var j = await readJsonSafe(res);
          if (!res.ok) { console.error('[cloud] 上传失败', j); notifyCloud('同步失败：' + (j.error || ('HTTP ' + res.status)), 'error'); return; }
          this._mirror = j.mirror || null;
          if (j.snapshot) {
            var before = JSON.stringify(M.normalizeData(localData()));
            this.mergeApply(j.snapshot);
            var after = JSON.stringify(M.normalizeData(localData()));
            if (before !== after && window.__dangqi_cloud.hooks && window.__dangqi_cloud.hooks.onPull) window.__dangqi_cloud.hooks.onPull();
          }
          if (this._netRetry) { clearTimeout(this._netRetry); this._netRetry = null; }
          var pend = !!(j.mirror && j.mirror.pending);
          notifyCloud(pend ? '已存本服务器（Supabase 镜像待同步）' : '已同步', 'ok');
          updateCloudUI();
          scheduleMirrorPoll(1500);
        } catch (e) {
          console.error('[cloud] 上传异常', e);
          notifyCloud('同步失败：' + fmtAuthErr(e), 'error');
          // 离线/服务器不可达：10 秒后自动重试；恢复网络时 online 事件也会立刻重推（PWA 离线壳配合）
          if (!this._netRetry) {
            this._netRetry = setTimeout(function () {
              self._netRetry = null;
              if (self.mode === 'cloud' && self.user) self.pushToCloud();
            }, 10000);
          }
        } finally {
          this._pushing = false;
          if (this._pushAgain) { this._pushAgain = false; this.schedulePush(); }
        }
      },

      pullFromCloud: async function () {
        if (!this.user) return null;
        try {
          var res = await api('/api/snapshot');
          if (res.status === 401) { this.user = null; this.session = null; updateCloudUI(); return null; }
          var j = await readJsonSafe(res);
          if (!res.ok) { notifyCloud('拉取失败：' + (j.error || ('HTTP ' + res.status)), 'error'); return null; }
          this._mirror = j.mirror || null;
          if (j.snapshot && this.mergeApply(j.snapshot)) {
            if (window.__dangqi_cloud.hooks && window.__dangqi_cloud.hooks.onPull) window.__dangqi_cloud.hooks.onPull();
          }
          notifyCloud('已同步', 'ok');
          updateCloudUI();
          scheduleMirrorPoll(1500);
          return j.snapshot;
        } catch (e) {
          console.warn('[cloud] 拉取异常', e);
          notifyCloud('离线/服务器不可达', 'idle');
          return null;
        }
      },

      // 自动拉取（多端自动同步）：前台每 15 秒、切回页面 / 窗口聚焦时立即拉一次
      // 只有合并后本地数据确实有变化才刷新界面（其他设备改了才会重绘），静默无变化不打断当前操作
      _autoPulling: false,
      _lastAutoPull: 0,
      autoPull: async function (opts) {
        opts = opts || {};
        if (this.mode !== 'cloud' || !this.user || this._autoPulling) return;
        if (this._pushing) return;                                   // 正在上传时跳过，上传返回里已带权威快照
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && !opts.force) return;
        var nowT = Date.now();
        if (!opts.force && nowT - this._lastAutoPull < 2000) return;  // 聚焦 + visibilitychange 同时触发时去抖
        this._lastAutoPull = nowT;
        this._autoPulling = true;
        try {
          var res = await api('/api/snapshot');
          if (res.status === 401) { this.user = null; this.session = null; updateCloudUI(); return; }
          if (!res.ok) return;
          var j = await readJsonSafe(res);
          this._mirror = j.mirror || this._mirror;
          if (j.snapshot && this.mergeApply(j.snapshot)) {
            if (window.__dangqi_cloud.hooks && window.__dangqi_cloud.hooks.onPull) window.__dangqi_cloud.hooks.onPull();
            updateCloudUI();                                       // 先刷新弹窗/镜像状态，再提示（避免提示文字被覆盖）
            notifyCloud('已同步 · 已更新其他设备的修改', 'ok');
          }
        } catch (e) { /* 离线/服务暂不可达：静默忽略，等下一次轮询或 online 重试 */ }
        finally { this._autoPulling = false; }
      },
    },

    signUp: async function (email, password) {
      try {
        var res = await api('/api/auth/register', { method: 'POST', body: { email: email, password: password } });
        var j = await readJsonSafe(res);
        if (!res.ok) { notifyCloud('注册失败：' + (j.error || ('HTTP ' + res.status)), 'error'); return null; }
        this.store.user = j.user; this.store.session = { user: j.user }; this.store._mirror = j.mirror || null;
        setMode('cloud'); this.store.mode = 'cloud';
        // 注册后把本机已有数据合并上云
        await this.store.pushToCloud();
        updateCloudUI();
        notifyCloud('注册成功，已自动登录', 'ok');
        return j.user;
      } catch (e) { notifyCloud('注册失败：' + fmtAuthErr(e), 'error'); return null; }
    },

    signIn: async function (email, password) {
      try {
        var res = await api('/api/auth/login', { method: 'POST', body: { email: email, password: password } });
        var j = await readJsonSafe(res);
        if (!res.ok) { notifyCloud('登录失败：' + (j.error || ('HTTP ' + res.status)), 'error'); return null; }
        this.store.user = j.user; this.store.session = { user: j.user }; this.store._mirror = j.mirror || null;
        await this.store.pullFromCloud();
        updateCloudUI();
        notifyCloud('登录成功', 'ok');
        return j.user;
      } catch (e) { notifyCloud('登录失败：' + fmtAuthErr(e), 'error'); return null; }
    },

    signOut: async function () {
      stopMirrorPoll();
      try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) { console.warn('[cloud] 退出请求失败', e); }
      this.store.user = null; this.store.session = null; this.store._mirror = null;
      updateCloudUI();
      notifyCloud('已退出登录', 'ok');
    },

    syncNow: async function () {
      if (!this.store.user) { updateCloudUI(); return; }
      await this.store.pushToCloud();
      updateCloudUI();
    },

    retryMirror: async function () {
      if (!this.store.user) return;
      try {
        var res = await api('/api/sync/retry', { method: 'POST', body: {} });
        var j = await readJsonSafe(res);
        if (res.ok && j.mirror) { this.store._mirror = j.mirror; notifyCloud('已请求重试 Supabase 镜像', 'ok'); }
        else notifyCloud('重试失败：' + (j.error || ('HTTP ' + res.status)), 'error');
      } catch (e) { notifyCloud('重试失败：' + fmtAuthErr(e), 'error'); }
      updateCloudUI();
      scheduleMirrorPoll(1200);
    },

    restoreSession: async function () {
      if (this.store.mode !== 'cloud') { updateCloudUI(); return; }
      try {
        var res = await api('/api/me');
        if (res.ok) {
          var j = await readJsonSafe(res);
          this.store.user = j.user; this.store.session = { user: j.user };
          await this.store.pullFromCloud();
        }
      } catch (e) { console.warn('[cloud] 恢复会话失败', e); }
      updateCloudUI();
    },

    getMode: getMode,
    setMode: setMode,
    updateCloudUI: updateCloudUI,
    notifyCloud: notifyCloud,
  };

  // 弹窗里的「重试镜像」按钮（app.js 的 bind 不管它，由这里直接绑定）
  var rb = document.getElementById('cloud-retry-mirror');
  if (rb) rb.onclick = function () { window.__dangqi_cloud.retryMirror(); };

  // 网络恢复（从离线变在线）→ 立刻把本地积压的改动推上去（上传返回到权威快照里也包含其他设备的新改动）
  window.addEventListener('online', function () {
    var c = window.__dangqi_cloud;
    if (c && c.store && c.store.mode === 'cloud' && c.store.user) c.store.pushToCloud();
  });

  // 多端自动同步：前台轮询 + 切回页面 / 窗口获得焦点时立即拉取
  function runAutoPull(force) {
    var c = window.__dangqi_cloud;
    if (c && c.store && c.store.mode === 'cloud' && c.store.user) c.store.autoPull({ force: !!force });
  }
  setInterval(function () { runAutoPull(false); }, 15000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') runAutoPull(true); });
  window.addEventListener('focus', function () { runAutoPull(true); });
})();
