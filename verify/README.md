# 图册预取优化 · 真实浏览器核对脚本

这些脚本在 `frontend/` 之外的独立目录安装 Playwright，只用于验收核对，不进入前端依赖与构建。

## 环境（本机容器）

- Node 22 + Playwright 1.49.1（`npm install playwright@1.49.1`）。
- 浏览器使用环境预置的 `PLAYWRIGHT_BROWSERS_PATH=/tmp/s11-tool-cache/playwright`
  下的 Chromium 131（`chromium-1148/chrome-linux/chrome`）。
- 该 Chromium 缺少系统库时，已把 bookworm 的运行时 .deb 解包到 `/tmp/chrome-libs`，
  运行脚本时加 `LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/aarch64-linux-gnu:/tmp/chrome-libs/lib/aarch64-linux-gnu`
  与 `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`。

## 启动被测服务

```bash
# 开发态（主验收目标，Makefile / Docker 均使用 npm run dev）
cd /workspace/frontend && npm run dev        # http://127.0.0.1:5173

# 生产构建态（另开）
cd /workspace/frontend && npm run build && npm run preview -- --port 5174 --host 127.0.0.1
```

## 运行

```bash
cd /workspace/verify
export LD_LIBRARY_PATH=/tmp/chrome-libs/usr/lib/aarch64-linux-gnu:/tmp/chrome-libs/lib/aarch64-linux-gnu
export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1

node baseline.mjs                         # 优化前基线：直开 /desk.html，320ms 延迟下测剖面展开
ONLY=A node verify-all.mjs                # 场景 A：并发切换入口 + 回图册 + 缓存/报告/清单对账（21 项）
ONLY=B node verify-all.mjs                # 场景 B：省流模式零预取（8 项）
node verify-all.mjs                       # A+B 全量，结果写 result-all.json（最近一次 29/29）
BASE_URL=http://127.0.0.1:5174 node verify-prod.mjs   # 生产构建哈希产物路径（12 项）
node verify-ui.mjs                        # 清单按钮/冷复测/开关/既有模块动作/导出回归（9 项）
ROUNDS=3 node verify-race.mjs             # 极限竞态：预取刚启动就切入口并立刻回图册
node probe-cache.mjs                      # Cache API 匹配语义探针
node explore-prefetch.mjs                 # /prefetch 水合与重复运行诊断（打印 [album-prefetch] 日志）
```

所有脚本都通过 CDP `Network.emulateNetworkConditions({ latency: 320 })` 模拟 4G 延迟，
并同时用 Playwright 网络事件、`PerformanceResourceTiming`、Cache Storage、
localStorage 台账与页面内 `window.__ALBUM_PREFETCH__ / __ALBUM_ALBUM__` 交叉取证。

## 最近一次结果（2026-12-09）

| 脚本 | 结果 | 关键数字 |
| --- | --- | --- |
| `baseline.mjs`（原始图册） | 复现 | 点击→渲染 ≈ 363ms（任务基线 431ms），`/profile.js` duration ≈ 324ms、transferSize 2629 |
| `verify-all.mjs` A+B（最终内联版 desk.js） | **29/29** | 并发入口就绪 63–336ms；冷预取三资源 ≈330ms/3122·50758·2629B；缓存命中后剖面模块 5–43ms、ResourceTiming transferSize=0，自动化点击墙钟 34–148ms（高负载轮询口径）；省流进图册前 0 个图册请求，点击后 338–372ms 网络加载 |
| `verify-prod.mjs`（preview，最终构建） | **12/12** | 依赖图发现 `/assets/desk-wpxW6Yxu.js`、`/assets/profile-Ozp2hvNy.js`，缓存与清单路径一致；点击展开 51ms、profile 零传输 5ms |
| `verify-ui.mjs` | **9/9** | 生成清单、冷启动复测、省流开关、`确认剖面` 流转、CSV 下载、0 pageerror |
| `verify-race.mjs` | 3/3 轮一致 | 全部 fetching 时强切+强回，点击时缓存仍就绪（5–11ms 零传输），报告结论与实际一致 |

机器可读证据：`result-all.json`、`result-prod.json`、`result-full-29of29.log`、`/tmp/baseline.json`。
