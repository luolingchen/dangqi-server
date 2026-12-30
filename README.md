# 档期记录工作台 · 自建服务器版（v2）

在原「单文件 HTML + Supabase 直连」版本的基础上重新构建的**前后端分离**版本：
数据保存在**自己的服务器**（SQLite 主库，权威），同时异步镜像一份到 **Supabase Storage**（与旧版同格式、同路径，可互通/灾备）。

- 零第三方依赖：后端只用 Node 内置模块（`node:http` / `node:sqlite` / `node:crypto` / `fetch`），前端是原生 JS 静态文件（无构建步骤）。
- 自建账号体系（邮箱 + 密码，scrypt 加盐哈希；HttpOnly Cookie 会话），不依赖 Supabase Auth。
- 功能与界面 1:1 保留原版（含 2026-12-21 修复的 9 项缺陷：实收口径、改期、统计切年、同日冲突、约定回款日、逾期假阳性、配置 tombstone 等）。
- 原项目（`C:\Aiwork\档期记录工作台`）不受影响。

## 目录结构

```
dangqi-server/
├── frontend/                 # 纯静态前端（nginx/Caddy 直接托管）
│   ├── index.html
│   ├── css/app.css
│   └── js/  merge.js  api.js  app.js
├── backend/                  # 自建后端 API
│   ├── server.js  app.js  config.js  db.js  auth.js  mirror.js
│   └── scripts/  migrate-supabase.js  backup.js
├── shared/merge.js           # 前后端同构合并内核（事件级 LWW + tombstone + 配置类 LWW-Element-Set）
├── tests/                    # node:test 单测/集成测试（33 项）
│   └── e2e/                  # puppeteer 端到端（guard 18 / import 9 / dirty 7 / 缺陷回归 49）
└── deploy/                   # Docker Compose + Caddy + systemd + nginx + .env.example + deploy.sh
```

## 数据流

```
浏览器（localStorage 离线兜底）
   │  PUT /api/snapshot  （全量快照，同源 Cookie 会话）
   ▼
backend：mergeData(库内, 客户端)  → SQLite 事务写库（revision+1）→ 立即返回「已保存」
   │  mirror 表记录 pending
   ▼  （后台 worker，失败指数退避重试，可手动重试）
Supabase Storage：<SUPABASE_PREFIX>/<userId>/data.json = {schemaVersion:1, updatedAt, data}
```

- 合并规则（`shared/merge.js`，前后端同一份代码）：
  - 事件按 `id` 对齐，`updatedAt` 大者胜；`deletedIds` 作为 tombstone 永久生效；
  - 配置类（类型/客户库/项目库）是 LWW-Element-Set：每个名字带 `added/deleted` 时间戳，`added > deleted` 才在册（删除不会再被并集复活，重新添加写更新的 `added` 可复活）；
  - `SCHEMA_VERSION` 固定为 1（云端存量都是 1）。
- 首次打开是**干净的空台账**（不预置演示档期）；类型 / 项目等下拉预设只是输入建议，不算档期数据。
- UI 体验：桌面端月历两栏 Dashboard（左月历 + 右「今天要处理 / 临近未结 / 本月小结+接下来 3 条」，1440×900 整月一屏可见）；移动端弹窗为底部抽屉（Bottom Sheet，按钮栏粘底）；台账筛选为「搜索（含备注）+ 状态 chips（全部/待收款/已收齐）+ 类型/年份」并带结果合计行（共 N 条 · 合同 · 已收 · 待收）；月历/统计/台账均有空状态引导；表单两列 + 带农历的自绘日期按钮（点击弹出滚轮选择器：公历+农历实时预览、今天/明天/本周六/下周六快捷）；表单实时小结（已收/待收/状态）；主题四态 `warm/light/dark/auto`（auto 跟随系统深浅色）；切月方向滑入动效与手机左右滑动切月；`@media print` 打印当前面板（白底日程表/台账）。
- UI 体验（第三批）：统计页分层（2 张主卡「当月实收 / 当年实收」带环比▲▼/同比与「新增/持平」，4 张次卡）；柱状图与客户 Top5 悬停提示（合同/已收/未收）、svg `role=img + aria-label`；桌面端月历悬停浮卡（当天几场 · 合同 · 待收 + 明细）；台账卡片可扫读（日期块含星期、类型胶囊、待收过约定回款日红字「逾期 N 天」、手机左滑展开/右滑收起）；当日抽屉头部汇总「N 场 · 合同 · 待收 / 已全部收齐」；日历格 `role=button + aria-label`（月日/农历/今天/N 条档期）；`:focus-visible` 键盘焦点环；断网时顶部离线提示条（不拦截点击）、同步中云按钮呼吸动画。
- UI 体验（第四批收尾）：金额 `¥` 符号缩小一号（`fmtMoney` 输出 `<span class="cur">¥</span>`，纯文本场景用 `fmtMoneyText`）；统计柱状图「合同额 / 实收」口径切换 chip（合同额=已收/未收堆叠，实收=单色绿柱并按当年最大月实收重新缩放；标题/图例/柱顶数值/aria-label/悬停提示同步，选择记在 localStorage `wb_dangqi_chart_mode`）；全部可点按钮 / 控件触控热区统一 ≥ 40px（月历年月、年份切换、资料库行操作、弹窗关闭、滚轮快捷日期、表单按钮、回收站、安装/更新提示条、口径 chip 等）。
- 收款口径（2026-12 调整）：不再有「无需收款」状态——新建档期合同金额为 0（或未填）时按 **待收款** 处理（月历格子橙色、抽屉/台账徽标「待收款」、表单实时小结徽标「待收款」），并在月历点日期 → 抽屉档期卡片、台账卡片、统计「今天要处理」里都带「收款」按钮；点「收款」弹「记录收款」，待收显示「待收款（金额未定）」、金额输入框为空并提示「请输入本次收款金额」，输入金额确认后即记为已收齐（0 元档期收任意金额 > 0 即为已收齐），月历格子转绿、台账/统计同步。0 元待收款档期不按「逾期 / 30 天内待结」提醒（无金额可催），台账筛选项去掉「无需收款」。
- 统计页「未结账单」：位于统计卡片下方、柱状图上方，右上角标注「截至今天 · 全部年份」——**只列截至今天（含今天）已到期/已发生的未收齐档期**（回款日在未来的、档期日期在未来的都不显示），跨全部年份。标题统计「共 N 笔 · 待收 ¥X · 另有 M 笔金额未定」。**每行只显示 日期 · 客户 · 金额（+「收款」按钮）**：日期 = 约定回款日（金额未定行用档期日期，格式 YYYY-MM-DD）；金额 = 待收余额（琥珀色），合同金额 0 的显示灰色「金额未定」；项目/档期/合同/已收/待收等完整信息放在行 `title` 悬停提示（手机为长按/无提示，点行看编辑表单）。分三组（可点组头折叠，带笔数+小计）：**已逾期**（回款日 < 今天，逾期天数多→少）→ **今天到期**（回款日 = 今天）→ **金额未定**（0 元待收款且档期日期 <= 今天，按档期日期早→晚）。**点行打开编辑表单**、**点「收款」直接弹记录收款**（0 元显示「待收款（金额未定）」、输入框为空；有金额预填待收），确认后行即时移出/刷新合计与小计。每组超过 15 条默认只显示前 5 条 + 「展开全部 N 条 / 收起」；截至今天没有未结时显示「截至今天没有未结账单」，无任何档期整卡隐藏；手机端保持单行 4 列（390/320px 无横向溢出，客户名过长省略号）；打印统计页一并输出。**导出图片分享**：卡片标题右侧「导出图片」按钮（无未结账单时隐藏）→ Canvas 生成 1080px 宽 PNG（标题 + 截至今天·全部年份·汇总、三组色点/组名/小计虚线分隔、每行 日期·客户·金额、「金额未定」灰字、页脚生成时间；导出**当前全部**未结账单，不受页面折叠或前 5 条预览限制），复用图片预览弹层（标题「未结账单图片」，手机长按保存/转发，桌面「下载图片」`未结账单-YYYY-MM-DD.png`）；弹层标题/提示/文件名由日程表图片与未结账单图片各自设置。
- 多端同步（手机 ↔ 电脑 自动同步）：两端打开同一线上地址并登录**同一账号**（右上角云按钮 → 注册/登录；顶栏状态「已同步」即已联网同步，未登录为单机模式不同步）。**上传**：任何保存（新建/编辑/收款/删除/恢复/清空/资料库/主题）后 1.5 秒防抖自动 `PUT /api/snapshot`，服务端事件级 LWW 合并后返回权威快照并回写本地；离线时改动留本地，恢复网络自动重推。**自动拉取（v17 新增）**：已登录设备在前台每 15 秒 `GET /api/snapshot` 拉取合并，切回页面（visibilitychange）或窗口获得焦点（focus）时立即拉取；仅当合并后本地数据确实有变化才重绘界面并提示「已同步 · 已更新其他设备的修改」，无变化不重绘、不打扰；上传进行中跳过拉取，上传返回里已含最新权威快照。**冲突规则**：不同档期互不影响；同一条档期按 `updatedAt` 新者胜（整条覆盖，最后修改的为准）；删除/恢复用 tombstone + restoredAt 跨端判定；类型/客户/项目按元素 LWW。**修复（v17）**：合并内核此前用 `Number(updatedAt)` 比较，而前端 `updatedAt` 是 ISO 字符串（`new Date().toISOString()`）→ 全部变 0，导致「已有档期的修改/收款」跨端同步时永远被旧值覆盖（只有新增/删除能同步）；现 `tsNum()` 同时支持数字毫秒与 ISO 字符串（含数字/ISO 混用），并统一用于 deletedAt/restoredAt/cfgMeta 比较。**注意：`shared/merge.js` 会打进后端镜像，服务器更新此版本必须重建 api 容器（`cd deploy && sudo bash deploy.sh` 或 `docker compose up -d --build`），只 `git pull` 不够。**
- 档期「添加时间」：点开某天的抽屉后，每条档期显示「添加于 YYYY-MM-DD HH:mm」（`createdAt` 本地时间）；台账卡片展开后的明细网格也有「添加时间」一格（缺失/非法时间自动隐藏）。
- 打印日程（月历右栏「打印日程」）：不再直接调 `window.print()`（微信/QQ 内置浏览器、部分手机壳会静默失效），改为先弹「打印预览」——A4 风格日程表（标题+本月汇总、7 列月历含农历与每天档期、本月档期明细、打印时间）；底部三个按钮：**打印 / 另存为 PDF**（仅打印预览里的 `.print-sheet`）、**导出图片**（Canvas 生成 1240px 宽高清 PNG，弹层内长按保存或下载，任何环境可用）、关闭。手机端预览为底部抽屉：格子里只显示公历+农历+「N 场」角标，完整信息看下方明细列表。
- 防旧缓存（v12）：Service Worker 静态资源改为 **网络优先**（拿到就返回并更新缓存，断网才回退缓存；之前是缓存优先+后台更新，导致 `git pull` 后首次刷新仍跑旧 JS、必须点「立即刷新」才生效）；install 预缓存带 `cache:'reload'` 绕过 HTTP 缓存；入口 `index.html` 在 Caddy 也加 `Cache-Control: no-cache`；页面切到后台时静默激活等待中的新 SW；备份区底部显示「前端版本 v12 · 缓存 dangqi-shell-v12」（控制台同步打印），方便判断是否旧缓存。**注意：Caddyfile 改动的 no-cache 头需要 `cd deploy && docker compose restart caddy` 才对入口 HTML 生效，其余（SW 网络优先、版本号）拉取后普通刷新即可。** v13 再加固：`index.html` 里 css/js 引用带 `?v=13` 发版号（旧 Service Worker 按 URL 匹配缓存会直接穿透，拿新 HTML 即加载新 JS/CSS，手机端不必清缓存）；SW 静态请求用 `fetch(req,{cache:'no-cache'})` 并向缓存回退时 `ignoreSearch`；Caddy 对 `*.js`/`*.css` 也设 `no-cache`；备份区版本号显示「前端版本 v14 · 缓存 dangqi-shell-v14」（每次发版把 index.html 的 `?v=`、sw.js 的 CACHE、app.js 的版本号一起 +1）。
- PWA 安装入口（醒目常驻）：页头标题右侧新增强调色实底「安装应用」按钮（手机端收起为 42px 下载图标按钮，320–390px 页头无溢出、标题单行），不随安装条「以后再说」隐藏，已安装 / 独立窗口（standalone）运行时自动隐藏，卸载后再次可安装时恢复。点击按环境自动处理：有 `beforeinstallprompt` → 调起系统安装框；iOS → 图文步骤弹窗；微信 / QQ 等内置浏览器 → 「右上角 … → 在浏览器打开」指引；HTTP 非安全上下文 → 提示需 HTTPS；其它桌面浏览器 → 手动安装步骤（地址栏安装图标 / 菜单）。原底部安装条保留（捕获安装事件后仍自动出现）。
- 外观：三主题 `warm`（护眼米黄）/ `light`（纯白）/ `dark`（中性石墨黑，品牌琥珀金仅作强调色）；日历同格双显：上排公历数字（保持原字号居中：桌面 15px / 窄屏 13px）+ 下排农历小字（桌面 11px / 平板 10px / 手机 9px / 超窄 8px；`初一` 显示月份名如「冬月」「闰四月」并用强调色高亮，其余显示「初二…三十」）；悬停给「公历 YYYY-MM-DD · 农历 冬月初二」；手机端日期双行区统一下移让开右上角客户角标。日历右上角**客户角标取客户名前 3 个字**（王女士→王女士、星河文化传媒→星河文、欧阳娜娜女士→欧阳娜；同日多个客户用 `/` 连接前两位、超过两位末尾加 `…`，title 给出完整客户+项目名单；手机端角标 9px 紧凑贴角，多客户时至少露出前 3 字 + 省略号；320–1100px 11 个宽度实测与日期双行区无重叠）。
- 主库保存**不依赖** Supabase：Supabase 未配置/不可达时只在界面提示「镜像待同步」，主库照常可用；`/api/sync/status` 可查进度与上次错误。
- 如何确认镜像完成：镜像成功后后端日志打印 `[mirror] 已同步 userId=… revision=N → dangqi-data/users/<uid>/data.json`；前端在 `pending` 期间每 2 秒轮询 `/api/sync/status`，成功后顶部徽标与弹窗自动从「镜像待同步」翻成「已同步」（失败重试期间放宽到 5 秒）。
- 自启动/自动重启：Docker Compose 的 `api`、`caddy` 均配置 `restart: unless-stopped`（进程崩溃/容器退出自动拉起，Docker 服务随系统自启）；裸机 systemd 单元为 `Restart=always` + `WantedBy=multi-user.target`。
- **进程卡死自愈**：`restart` 管不到「进程活着但接口卡死」。Docker 部署用 `autoheal` 旁路容器盯 `api` 的 HEALTHCHECK（每 30s 探测 `/api/healthz`），连续失败变 unhealthy 就自动 `docker restart`；裸机部署用 `deploy/systemd/dangqi-watchdog.{sh,service,timer}`（每分钟探活，连续 3 次失败 `systemctl restart dangqi-api`）。
- **镜像延迟告警**：镜像 `pending` 超过 `MIRROR_ALERT_MINUTES`（默认 5 分钟）→ 服务端 `mirror.delayed=true`，顶部徽标变红字「镜像延迟」并弹一次 toast，弹窗显示「已延迟 N 分钟（上次失败原因）」与「重试镜像」按钮；同步成功后自动恢复「已同步」。
- **回收站跨端**：`trash` 与 `restoredIds` 随快照同步——A 设备删除的档期，B 设备同步后在回收站能看到并点「恢复」（`restoredAt >= deletedAt` 覆盖 tombstone，两端都复活）；在任一端「彻底删除」会推新 tombstone 并清掉其它端的回收站条目。
- **PWA 离线壳**：`manifest.webmanifest` + `sw.js` 预缓存应用壳，断网/弱网时页面照常打开、可继续录单（数据写 localStorage，联网后 `online` 事件或 10 秒重试自动补推）；支持「添加到主屏幕」。Service Worker 需要 **HTTPS 或 localhost/127.0.0.1**，纯 HTTP + IP 访问时自动跳过注册、不影响使用。

## 本地运行

需要 Node ≥ 22.5（使用内置 `node:sqlite`；生产镜像用 Node 24）。

```bash
# 方式 A：后端顺带托管前端（开发/自测，默认端口 8088）
STATIC_DIR=frontend PORT=8088 DB_PATH=data/dangqi.db node backend/server.js
# 打开 http://127.0.0.1:8088/

# 方式 B：任意静态服务器托管 frontend/，并把 /api 反代到后端
```

前端右上角云图标 → 「存储与同步」→ 切换为云端 → 注册/登录。之后每次保存 1.5 秒防抖自动推送；换设备登录同一账号即可拉取合并。

## 测试

```bash
node --test                       # 后端/合并内核/部署自检：52 项（merge 19 / API 15 / mirror 4 / migrate 2 / backup 4 / deploy 8）

# 前端 e2e（需 puppeteer-core 与系统 Chrome；NODE_PATH 指向含 puppeteer-core 的 node_modules）
node tests/e2e/guard.e2e.cjs          # 18 项
node tests/e2e/import.e2e.cjs         # 9 项
node tests/e2e/dirty.e2e.cjs          # 7 项
node tests/e2e/pwa.e2e.cjs            # 11 项（Service Worker / 预缓存 / 断网刷新 / 断网录单）
node tests/e2e/pwa-guide.e2e.cjs      # 18 项（安装引导：Chrome prompt / iOS 步骤 / 免打扰 / standalone；更新提示：waiting SW → 立即刷新）
node tests/e2e/lunar.e2e.cjs          # 11 项（同格双显：公历大字+农历小字、初一月份名、客户角标前 3 字、11 个视口宽度布局实测无重叠）
node tests/e2e/ui-batch.e2e.cjs       # 34 项（双栏 Dashboard / Bottom Sheet / 筛选 chips+合计 / 空状态 / 日期滚轮带农历 / 表单两列+实时小结 / 主题 auto / 打印）
node tests/e2e/ui-polish.e2e.cjs      # 30 项（统计分层+环比 / 图表悬停提示 / 月历悬停浮卡 / 台账扫读+逾期 / 抽屉汇总 / aria 与 focus-visible / 离线提示条）
node tests/e2e/ui-final.e2e.cjs       # 21 项（¥ 符号缩小 / 柱状图口径切换+记忆 / 触控热区 ≥ 40px 全量实测）
node tests/e2e/print.e2e.cjs          # 29 项（打印预览弹层 / window.print 调用 / 打印媒体只输出预览 / Canvas 导出 PNG / 空月份 / 手机端底部抽屉）
node tests/e2e/autosync.e2e.cjs      # 11 项（多端自动同步：两端登录同账号；A 修改约 1.5-2s 自动上传；B 聚焦立即拉取并重绘、无变化不重绘；B 不操作时 15s 轮询自动更新）
node tests/e2e/unsettled.e2e.cjs    # 46 项（统计页未结账单：只显示截至今天·未来隐藏；每行仅日期/客户/金额+收款；三组排序；点行编辑/点收款；折叠；超15条展开；空状态；390/320 单行布局；导出 1080px PNG 弹层与文件名、16 条全部导出、无未结时按钮隐藏）
node tests/e2e/zero-collect.e2e.cjs  # 29 项（新建 0 元档期→待收款：表单/月历/抽屉/台账/筛选/统计；日历里点收款输入金额→已收齐；今天要处理不推 0 元逾期）
node tests/e2e/pwa-button.e2e.cjs     # 24 项（页头「安装应用」按钮：帮助弹窗 / 安装事件 prompt / appinstalled 隐藏与恢复 / 微信指引 / HTTP 提示 / standalone 隐藏 / iOS 步骤 / 390·360·320 布局无溢出）
node tests/e2e/fix-regression.e2e.cjs # 66 项（UI 回归 + 单测 tombstone + 双端同步 + 跨端回收站 + 镜像延迟告警 UI）
```

## 部署到你的云服务器（Ubuntu）

### 方式一：Docker Compose + Caddy（推荐，一条命令）

**在云服务器（Ubuntu，root 或 sudo）上依次执行**（公开仓库，无需登录）：

```bash
# 0) 还没装 Docker 的话先装（已装可跳过）
curl -fsSL https://get.docker.com | sudo sh -s -- --mirror Aliyun

# 1) 拉代码
sudo git clone https://github.com/luolingchen/dangqi-server.git /opt/dangqi-server

# 2) 生成配置（DOMAIN=:80、HTTP_PORT=8088 已是默认；只需补 Supabase 两项）
cd /opt/dangqi-server/deploy && sudo cp .env.example .env
sudo nano .env
#   SUPABASE_URL=https://stiohfqxwytymkhigemb.supabase.co
#   SUPABASE_SERVICE_KEY=sb_secret_你的key

# 3) 放行端口（云厂商安全组里也要放行 8088/TCP）
sudo ufw allow 8088/tcp 2>/dev/null || true

# 4) 启动
sudo bash deploy.sh      # 等价于 docker compose up -d --build

# 5) 验收
curl http://127.0.0.1:8088/api/healthz
#   浏览器打开 http://<服务器公网IP>:8088
```

也可以继续用 `scp -r dangqi-server root@<公网IP>:/opt/` 上传本地目录（`.env` 与 `data/` 不会被 .dockerignore 打进镜像，但请确认没有误传到公开位置）。

`.env` 两种典型填法：

| 场景 | DOMAIN | HTTP_PORT / HTTPS_PORT | 访问方式 |
|---|---|---|---|
| 有域名 | `dangqi.example.com`（A 记录指向服务器公网 IP，安全组放行 80/443） | `80` / `443` | `https://dangqi.example.com`（Caddy 自动证书） |
| 只有公网 IP / 自定义端口 | `:80`（保持默认，纯 HTTP） | `HTTP_PORT=8088`（默认），HTTPS_PORT 随意 | `http://<公网IP>:8088` |

- `api` 容器不直接暴露端口，只经 Caddy 反代 `/api/*`；前端静态文件由 Caddy 以只读方式直接托管（前后端分离）。
- 数据库文件在命名卷 `dangqi-data`（容器内 `/data/dangqi.db`）。
- 日志：`docker compose -f deploy/docker-compose.yml logs -f api`。

### 方式二：裸机（Node + systemd + nginx）

```bash
# 1) 安装 Node 24（NodeSource 或 nvm），拷贝项目到 /opt/dangqi-server
sudo useradd -r -s /usr/sbin/nologin dangqi
sudo mkdir -p /opt/dangqi-server/data && sudo chown -R dangqi:dangqi /opt/dangqi-server
sudo cp deploy/.env.example /opt/dangqi-server/.env   # 后端会读取进程环境，修改：PORT=8080 DB_PATH=/opt/dangqi-server/data/dangqi.db 等
sudo cp deploy/systemd/dangqi-api.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now dangqi-api
# 卡死自愈看门狗（每分钟探活，连续 3 次失败自动重启 dangqi-api）
sudo cp deploy/systemd/dangqi-watchdog.sh /usr/local/bin/ && sudo chmod +x /usr/local/bin/dangqi-watchdog.sh
sudo cp deploy/systemd/dangqi-watchdog.service deploy/systemd/dangqi-watchdog.timer /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now dangqi-watchdog.timer
sudo cp deploy/nginx/dangqi.conf /etc/nginx/sites-available/dangqi.conf   # 改 server_name / 证书
sudo ln -s /etc/nginx/sites-available/dangqi.conf /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
```

> systemd 的 `EnvironmentFile` 直接读取 KEY=VALUE，不接受 `deploy/.env.example` 里的中文注释行以外的特殊语法，删掉注释行即可。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | 后端监听 |
| `DB_PATH` | `data/dangqi.db` | SQLite 文件（Docker 内为 `/data/dangqi.db`） |
| `STATIC_DIR` | 空 | 设置后后端顺带托管前端静态目录（开发/测试用；生产由 Caddy/nginx 托管） |
| `SESSION_TTL_HOURS` | `720` | 会话有效期 |
| `COOKIE_SECURE` | `auto` | Cookie Secure 标记：auto（按 `X-Forwarded-Proto`/HTTPS 自动）/ always / never |
| `SUPABASE_URL` | 空 | 如 `https://xxxx.supabase.co`；留空 = 不启用镜像 |
| `SUPABASE_SERVICE_KEY` | 空 | Supabase **service_role** key（只放服务器 `.env`，绝不进前端） |
| `SUPABASE_BUCKET` / `SUPABASE_PREFIX` | `dangqi-data` / `users` | 镜像对象路径 `<prefix>/<userId>/data.json` |
| `MIRROR_INTERVAL_MS` | `5000` | 镜像轮询间隔 |
| `MIRROR_ALERT_MINUTES` | `5` | 镜像延迟告警阈值（分钟）；pending 超过该时长标红「镜像延迟」 |
| `BACKUP_INTERVAL_HOURS` | `24` | 自动备份间隔（小时）；`0` 关闭；`:memory:` 库自动不启用 |
| `BACKUP_KEEP` | `14` | 自动备份保留份数（更旧的自动清理） |
| `BACKUP_DIR` | `<DB_PATH 目录>/backups` | 自动备份目录（Docker 内固定 `/data/backups`，随命名卷持久化） |

## Supabase 镜像与旧数据迁移

1. 在 Supabase 控制台 → Project Settings → API 取 `service_role` key，填入 `.env` 的 `SUPABASE_SERVICE_KEY`，重启服务即开启镜像（同一份数据同时存服务器与 Supabase）。
2. 迁移旧数据（二选一，均幂等）：
   ```bash
   # A. 旧页面「导出 JSON」→ 新页面里「导入恢复」（自动合并并同步上服务器）
   # B. 服务器上直接拉旧 Supabase 的 users/<旧uid>/data.json 合并进某自建账号：
   node backend/scripts/migrate-supabase.js --email 你的新账号@example.com --old-uid <旧Supabase uid>
   #    或从文件导入：
   node backend/scripts/migrate-supabase.js --email 你的新账号@example.com --file ./data.json
   ```
   迁移后队列自动把合并结果镜像回 Supabase（写到新 uid 路径）。
3. 旧链接页面保留作只读备份即可，不再作为写入入口（避免双写冲突）。

## 备份（自动 + 手动）

**自动备份（内置，无需 cron）**：后端进程内定时器按 `BACKUP_INTERVAL_HOURS`（默认 24h）用 `VACUUM INTO` 生成 SQLite 一致性快照到 `BACKUP_DIR`（Docker 为 `/data/backups`，在 `dangqi-data` 卷里；裸机默认 `data/backups/`），文件名 `dangqi-YYYYMMDD-HHMMSS.db`，保留最近 `BACKUP_KEEP`（默认 14）份并自动清理更旧的。服务启动时若距上次备份已超过间隔，会在 2 秒后立刻补一份。状态见 `GET /api/healthz` 的 `backup` 字段（`lastBackupAt / lastFile / lastError`），成功日志 `[backup] 已生成备份 …`。

**手动 / 脚本备份**（同一套逻辑，适合迁移前手工留一份）：

```bash
# 在线一致性备份（VACUUM INTO，运行中也安全）
DB_PATH=/data/dangqi.db BACKUP_DIR=/data/backups node backend/scripts/backup.js
```

**恢复**：停掉 api → 把某个 `dangqi-*.db` 备份拷成 `DB_PATH` 指向的文件（覆盖前先另存当前库）→ 启动 api。Docker：`docker compose stop api`，用 `docker run --rm -v <卷名>:/data alpine cp /data/backups/dangqi-xxx.db /data/dangqi.db` 之类替换后再 `up -d`。
也可随时在新页面「数据备份 → 导出 JSON」或 `GET /api/export.json` 导出。

## PWA 离线壳

- `frontend/manifest.webmanifest` + `frontend/sw.js` + `frontend/icons/*`（192 / 512 / maskable 512 / apple-touch-icon）。
- Service Worker：预缓存应用壳（HTML/CSS/JS/manifest/图标）；页面导航网络优先、断网回退缓存；静态资源缓存优先 + 后台更新；`/api/*` 永不缓存。
- 安装条件：**HTTPS**（或 localhost / 127.0.0.1）。用域名 + Caddy 自动证书后，手机浏览器会出现「添加到主屏幕 / 安装应用」。纯 HTTP + IP 访问时 SW 不会注册（页面照常用，只是没有离线壳）。
- **安装引导**（`frontend/js/pwa.js`）：Chrome / Edge / Android 接管 `beforeinstallprompt`，页面底部出现「安装到桌面 · 离线也能用 [安装] [以后再说]」，点安装调起系统安装框；iOS Safari 没有该事件，1.5 秒后出现「安装到主屏幕 [怎么安装]」，点开是 3 步图文（分享 → 添加到主屏幕 → 添加）；`display-mode: standalone`（已安装）不显示；点「以后再说 / 知道了」7 天内免打扰（`localStorage.wb_dangqi_pwa_install`）。
- **更新提示**：`sw.js` 安装后**不再自动 skipWaiting**，新版本进入 waiting → 页面底部（移动端在导航栏上方）出现「发现新版本，刷新后生效 [立即刷新] [×]」；点「立即刷新」→ 通知新 SW `SKIP_WAITING` 激活并自动刷新页面（约 1 秒）。页面每 30 分钟、切回前台、网络恢复时自动 `reg.update()` 检查新版本；如果用户点了 × 稍后，下次打开/刷新仍会提示。
- 发布新版本前端时：把 `frontend/sw.js` 里的 `CACHE = 'dangqi-shell-v2'` 改成 `v3`…（版本号 +1）——这就是触发「发现新版本」的信号，**不需要**用户手动清缓存；`index.html`、`sw.js` 在 Caddy/nginx/后端都已设 `no-cache`。

## API 摘要

所有 `/api/*`（除 `healthz`、`auth/*`）需要登录 Cookie `dq_sid`；非 GET 请求需带请求头 `X-DQ-Client: web`（前端已自动带上，防 CSRF）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/healthz` | 健康检查 |
| POST | `/api/auth/register` `/api/auth/login` `/api/auth/logout` | 注册 / 登录 / 退出 |
| GET | `/api/me` | 当前用户 |
| GET | `/api/snapshot` | `{snapshot:{schemaVersion,revision,updatedAt,data}, mirror}` |
| PUT | `/api/snapshot` | 推送本地快照 → 服务端合并 → 返回权威快照与镜像状态 |
| GET | `/api/sync/status` · POST `/api/sync/retry` | Supabase 镜像状态 / 立即重试 |
| GET | `/api/export.json` | 导出旧版兼容的 JSON |

## 安全说明

- 密码用 `scrypt`（N=16384, r=8, p=1）+ 随机盐；会话令牌只存 `sha256`，Cookie 为 `HttpOnly + SameSite=Lax`，HTTPS 下加 `Secure`。
- `service_role` key 只存在服务器环境变量，上传 Supabase 由后端完成，前端拿不到。
- 数据为明文存储（SQLite 文件 + Supabase 对象），请限制 `data/` 与 `.env` 的文件权限并做好服务器自身的安全（防火墙、SSH 密钥、定期更新）。
- 现有已知边界：镜像为最终一致（失败自动重试），不是强一致双写；如需「Supabase 失败即保存失败」可改造成强一致（见 `backend/app.js` 的 `handlePutSnapshot`）。
