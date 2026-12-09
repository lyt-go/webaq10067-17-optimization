# 路线图册 · 沿线剖面预取优化与复测清单

本文件说明「现场路线图册」（独立多页入口 `desk.html`）沿线剖面打开速度的优化、
预加载项模块中的**复测清单**、省流模式、并发与迟到预取语义，以及如何用真实浏览器核对。

## 1. 背景与基线

图册是与工作台（Vue SPA，`index.html` → `/`）并列的既有多页入口：

- `desk.html`：图册面板（标题「现场路线图册」、按钮「查看沿线剖面」`#open`）；
- `desk.js`：图册入口脚本，加载后绑定按钮；
- `profile.js`：沿线剖面脚本，**点击按钮时才动态 `import('./profile.js')`**，
  渲染北坡 / 山脊 / 东谷三段里程。

优化前在 Chrome  DevTools / Playwright CDP 模拟 4G 延迟 `latency=320ms` 下，
点击「查看沿线剖面」到三条 `<li>` 渲染完成约 **431ms**（本机同口径复测约 363ms，
其中 `profile.js` 的 ResourceTiming `duration≈324ms`，即一个 320ms 往返 + 开销）。

优化后（普通网络、工作台空闲预取已完成）同一口径：

- 预取阶段：三个资源并行真实传输，320ms 延迟下每个约 **327–335ms**（各一个往返）。
  最终内联版本的 dev 实测字节为 `desk.html≈3.1KB / desk.js≈50.8KB / profile.js≈2.6KB`
  （`desk.js` 变大是因为图册侧回写逻辑内联且 Vite 内联了 sourcemap；生产构建的
  `assets/desk-*.js` 仅约 5.9KB / gzip 3.2KB）；
- 图册点击剖面：`profile.js` 由 Service Worker + Cache Storage 缓存优先应答，
  ResourceTiming `duration≈5–12ms、transferSize=0`，页面内模块加载约 **5–43ms**
  （随容器负载波动），自动化点击到渲染的墙钟约 **34–148ms**（含轮询/CDP 开销），
  均远低于基线 431ms。

## 2. 实现结构

```text
frontend/
├── index.html                     工作台入口；保留既有 <a href="/desk.html"> 跳转（data-testid="album-entry"）
├── desk.html                      图册面板；新增 #profile-timing 实测行与 data-testid
├── desk.js                        图册入口；点击计时 + 内联图册侧实测回写（台账/报告/Cache 快照）
├── profile.js                     沿线剖面数据与渲染（输出内容不变）
├── public/
│   └── album-sw.js                图册资源缓存优先 Service Worker（Cache Storage: perf-desk-album-v1）
└── src/album/
    ├── contract.ts                两侧共用契约：storage key、缓存名、记录类型、window API
    ├── prefetch-coordinator.ts    工作台侧单例协调器：模式、空闲调度、真实预取、缓存复核、对账
    ├── retest-ledger.ts           把观测结果 upsert 进 prefetch / report 业务台账
    ├── album-actions.ts           组件动作门面
    ├── AlbumStatusBar.vue        工作台全局状态条（App.vue 挂载，所有路由可见）
    └── AlbumChecklistPanel.vue    「预加载项」模块内的复测清单面板（仅 /prefetch 显示）
```

> 图册侧观测逻辑直接内联在 `desk.js` 中，不新增独立模块请求，保证复测清单的三个路径
> 与图册面板的实际第一方传输严格一一对应（dev 下另有 Vite 注入的 `/@vite/client` 开发基础设施）。

### 数据流

1. 工作台 `App.vue` 挂载时调用 `initAlbumPrefetch()`（单例，与 vue-router 路由完全解耦：
   不 import router、不做任何导航、不持有阻塞渲染的锁）。
2. 协调器解析模式（见 §3），注册 `public/album-sw.js`，并在 `requestIdleCallback`
   （`timeout:1500`，降级 `setTimeout(300)`）里启动一次预取运行。
3. dev 下清单就是图册实际依赖的三个稳定路径，**并行** `fetch`（带
   `X-Album-Prefetch: 1` 标记，让 SW 对预取请求直通网络，保证耗时/字节是真实传输观测），
   每条资源记录：状态、起止时间、fetch 墙钟耗时、ResourceTiming 的
   `duration/transferSize/encodedBodySize`、HTTP 状态，并把响应写入
   Cache Storage `perf-desk-album-v1` 后用 `cache.match/keys` 复核「确实保有」。
   生产构建（`vite build`）下改为先抓取 `/desk.html` 解析 `<script type=module>`
   与入口脚本里的 `import(...)`，按真实哈希产物路径
   （`/assets/desk-*.js`、`/assets/profile-*.js`）预取与缓存。
4. 运行结论**只在全部资源真实完成且缓存复核后**才记 `success`；进行中为 `running/pending`，
   失败为 `partial/failed`，省流为 `skipped`。结果：
   - 写入台账 key `perf-profile-desk:album-retest:v1`（运行快照 + 图册访问记录）；
   - upsert 到业务数据 `perf-profile-desk:entries` 的 `prefetch` 模块
     （`PREF-2001/2002/2003` 三行复测清单，路径与图册面板一致）与 `report` 模块
     （`REPO-2001`「图册沿线剖面预取复测报告」）；
   - 派发 `album-retest-ledger-updated` 事件，`WorkbenchView` 在 `/prefetch` 自动刷新表格。
5. 用户经既有链接整页跳转到 `/desk.html` 后，SW 对图册三资源（及构建哈希产物）
   缓存优先应答；`desk.js` 点击剖面时实测耗时、读取 ResourceTiming 与 Cache keys，
   把「同一次浏览器观察」的访问记录追加进同一台账，并直接更新 `REPO-2001` 报告
   （含「预取能否算作成功：可以/不可以」）。
6. 回到工作台任意页面时，协调器从台账水合上一轮运行与图册访问，
   用「预取运行成功且剖面点击确实零传输命中缓存」双条件做消费核对，
   并刷新报告结论。迟到/未命中的预取不会被记为成功。

### 并发与迟到语义（对应验收场景）

- 预取在独立单例里跑，SPA 内切换到 `/profile` 等工作台入口只切换 `RouterView`，
  新页面数据来自同步 localStorage 读取，实测入口表格出现约 **71–336ms**，与预取并发互不阻塞。
- 预取完成回调只更新 `albumState`、台账与业务行，**绝不调用路由/ location / 点击**，
  因此迟到的预取既不会打开/冒充另一个入口，也不会让已选择的页面退回
  （自动化断言切换 1s 后 URL 仍为 `/profile`、表格仍在）。
- 若用户在预取尚未完成时就进入图册并点击剖面：SW 缓存未命中的资源会走网络兜底，
  剖面仍正常渲染（约一个延迟往返）；图册运行时如实记录 `profileZeroTransfer=false`，
  回工作台后的消费核对把该次预取判为「不可以（迟到/未消费命中）」。
  三轮极限竞态（预取三资源均 `fetching` 时立即切入口、立即回图册）实测均为
  点击时缓存已就绪（5–11ms 模块加载、零传输），报告结论与实际一致。

## 3. 省流模式

模式取值 `normal | saver`，解析优先级：

1. URL 参数：`?mode=saver` 或 `?saver=1`（复测脚本可确定性设置）；
2. 界面开关持久化：`localStorage['perf-profile-desk:album-mode'] = 'saver'|'normal'`；
   工作台全局状态条与 `/prefetch` 复测清单面板各有一个开关
   （`data-testid="saver-mode-toggle"` / `saver-mode-toggle-panel"`，`role="switch"` + `aria-checked`）；
3. `navigator.connection.saveData === true`；
4. 默认 `normal`。

省流下：**不注册 Service Worker、不发起任何图册面板资源请求**
（`/desk.html`、`/desk.js`、`/profile.js` 均为 0 请求，已用网络监听断言）；
复测清单三项显示「省流跳过 / 进入图册后实测」。用户真正打开 `/desk.html` 后
按原链路加载文档与入口脚本，`profile.js` 仍只在点击「查看沿线剖面」后请求
（320ms 延迟下约 327–420ms，与基线一致），计时行显示「网络加载 · 预取报告结论：不计成功」。

## 4. 核对入口与钩子

### 界面

- 工作台任意路由顶部状态条 `[data-testid="album-prefetch-status"]`
  （`data-phase/data-mode/data-verdict`）：三项资源芯片、阶段文案、省流开关、
  「立即预取」(`prefetch-now`)、「复测清单」(`goto-retest-checklist`，RouterLink `/prefetch`)、
  「打开路线图册」(`status-album-entry`，整页 `/desk.html`)。
- 左侧导航底部 `[data-testid="sidebar-album-entry"]`；
  `index.html` 顶部保留的既有链接 `[data-testid="album-entry"]`（文案仍为「查阅路线图册」）。
- `/prefetch` 模块内 `[data-testid="album-retest-checklist"]`：
  - 每行 `[data-testid="retest-item"]`，带 `data-key/data-path/data-state/data-verdict`；
    单元格 testid：`retest-duration`、`retest-transfer`、`retest-cache`、`retest-verdict`；
  - 摘要 `[data-testid="retest-summary"]`；消费核对 `[data-testid="consumption-verdict"]`
    （`data-counts-success="true|false"`）；
  - 按钮 `retest-generate`（生成/同步复测清单台账）、`retest-cold`（清 Cache Storage 后冷启动复测）；
  - 图册实测证据块 `[data-testid="album-visit-evidence"]`、`visit-expand-ms`；
  - 原始 JSON `<pre data-testid="retest-raw-json">`。
- 图册页：`#open`（兼 `data-testid="open-profile"`）、`#profile ol li` 三段、
  `#profile-timing[data-cache="hit|network"]`（`data-testid="profile-timing"`）。
- `/report` 模块表格中 `REPO-2001`「图册沿线剖面预取复测报告」附注含逐资源
  耗时/字节与「预取能否算作成功：可以/不可以」。

### 浏览器控制台 / 程序化

```js
// 工作台页面（/ 或任意 /:moduleKey）
window.__ALBUM_PREFETCH__.snapshot()
// { runId, phase:'running'|'settled'|'skipped', verdict, mode, resources:[{key,path,state,
//   durationMs,transferSize,cached,httpStatus,...}], visits, consumption }
window.__ALBUM_PREFETCH__.getState()
await window.__ALBUM_PREFETCH__.whenSettled(20000)
window.__ALBUM_PREFETCH__.setMode('saver')   // 或 'normal'
await window.__ALBUM_PREFETCH__.retestCold() // 清缓存 + 重新冷预取
window.__ALBUM_PREFETCH__.on((s) => {})

// 图册页面（/desk.html）
window.__ALBUM_ALBUM__.getLatest() // 最近一次点击的实测访问记录

// 缓存中实际保有的内容
const cache = await caches.open('perf-desk-album-v1')
(await cache.keys()).map(r => new URL(r.url).pathname)
// dev: ['/desk.html','/desk.js','/profile.js']
// build: ['/desk.html','/assets/desk-<hash>.js','/assets/profile-<hash>.js']

// 跨页面共享台账
JSON.parse(localStorage.getItem('perf-profile-desk:album-retest:v1'))
JSON.parse(localStorage.getItem('perf-profile-desk:entries')).prefetch // PREF-2001..2003
JSON.parse(localStorage.getItem('perf-profile-desk:entries')).report   // REPO-2001
```

控制台还有 `[album-prefetch]` 前缀的诊断日志（水合、调度决策、缓存 keys 核对）。

### DevTools 手动复测（320ms）

1. `npm run dev` 后打开 `http://127.0.0.1:5173/`；
2. DevTools → Network → 节流选「自定义」：延迟 320ms（或用 CDP
   `Network.emulateNetworkConditions { latency: 320 }`）；
3. 刷新工作台，观察状态条进入「空闲预取中 3/3 → 预取就绪」，Network 中可见
   `/desk.html`、`/desk.js`、`/profile.js` 三个 fetch（约 320ms 级）；
4. 点左侧「剖析剖面」（或任意工作台入口），表格应即时出现；等待预取完成；
5. 点顶部「查阅路线图册」进入图册，点「查看沿线剖面」：计时行应为
   「缓存命中（零传输）… 可计成功」，Network 中三个图册资源 `from ServiceWorker`、
   `profile.js` `transferSize=0`；Application → Cache Storage → `perf-desk-album-v1`
   可见三资源；
6. 打开 `/prefetch` 查看复测清单（路径/耗时/字节/缓存/结论与 Network 逐条一致），
   打开 `/report` 查看 REPO-2001 结论。
7. 省流：在状态条或清单面板打开「省流模式」（或
   `localStorage.setItem('perf-profile-desk:album-mode','saver')` 后刷新），
   刷新工作台并等待 2s，Network 中无任何图册资源请求；再进图册点击剖面，
   此时才有 `/profile.js` 传输。

## 5. 自动化核对脚本

见 `../verify/README.md`（位于仓库外的 `/workspace/verify/`，使用独立安装的 Playwright，
不影响 `frontend` 依赖）。已在本机用 Chromium 131 + CDP 320ms 延迟跑通：

- `verify-all.mjs`：场景 A 普通网络并发/迟到/对账 21 项 + 场景 B 省流 8 项 = **29/29**；
- `verify-prod.mjs`：`npm run build` + `vite preview`（5174）哈希产物路径 **12/12**；
- `verify-ui.mjs`：清单按钮/冷复测/开关/既有模块动作/导出回归 **9/9**；
- `verify-race.mjs`：极限竞态 3 轮，结论与真实传输一致；
- `baseline.mjs`：优化前基线复现（展开 ≈363ms，profile.js ≈324ms）。

## 6. 兼容性

- 既有路由全部保留：vue-router `/:moduleKey` 与 19 个模块导航不变；
  `/` 运营概览不变；`index.html` 中既有 `/desk.html` 整页链接保留原文案与地址。
- 图册 `profile.js` 的三段数据与渲染文案不变；`desk.html` 的「返回工作台」链接不变。
- 所有新台账行使用独立稳定编号（`PREF-2001..2003`、`REPO-2001`、行 id 2001–2003/9101），
  不覆盖种子数据与用户手工记录；「重置数据」恢复种子后，协调器会在下次空闲时重新生成清单。
- 非安全上下文（如直接用容器 IP 的 http 访问）下 SW/Cache API 不可用，
  功能降级为普通预取 + 原链路按需加载，页面不报错。
