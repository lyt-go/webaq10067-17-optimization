// 生产构建（vite preview，哈希产物）下的端到端冒烟：
// 验证清单路径来自依赖图发现（/desk.html + /assets/desk-*.js + /assets/profile-*.js），
// SW 缓存规则与跨页复用同样生效。
import { chromium } from 'playwright'
import fs from 'node:fs'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5174'
const LATENCY = Number(process.env.LATENCY_MS || 320)
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const checks = []
const check = (name, cond, detail) => { checks.push({ name, pass: !!cond, detail }); console.log(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail ?? null)}`) }

const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
const net = { requests: [], responses: [] }
context.on('request', (req) => { const u = new URL(req.url()); if (u.hostname === '127.0.0.1') net.requests.push({ path: u.pathname, type: req.resourceType() }) })
context.on('response', (res) => { const u = new URL(res.url()); if (u.hostname === '127.0.0.1') net.responses.push({ path: u.pathname, status: res.status(), fromSW: typeof res.fromServiceWorker === 'function' ? res.fromServiceWorker() : false }) })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
await cdp.send('Network.enable')
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: LATENCY, downloadThroughput: -1, uploadThroughput: -1 })

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.waitForSelector('[data-testid="album-prefetch-status"]', { timeout: 30000 })
await page.waitForFunction(() => Boolean(window.__ALBUM_PREFETCH__), null, { timeout: 10000 })
await page.waitForFunction(() => { const s = window.__ALBUM_PREFETCH__.snapshot(); return s.phase === 'running' && s.resources.some(r => r.state !== 'pending') }, null, { timeout: 15000 })

const clickAt = Date.now()
await page.click('[data-testid="nav-entry-profile"]')
let entryMs = -1
try { await page.waitForSelector('[data-module="profile"] .data-table', { timeout: 10000 }); entryMs = Date.now() - clickAt } catch {}
check('prod: 另一工作台入口即时可用', entryMs >= 0 && entryMs < 3000, { entryMs, url: new URL(page.url()).pathname })

const run = await page.evaluate(async () => { try { await window.__ALBUM_PREFETCH__.whenSettled(30000) } catch (e) { return { __timeout: String(e), ...window.__ALBUM_PREFETCH__.snapshot() } } return window.__ALBUM_PREFETCH__.snapshot() })
check('prod: 依赖图发现的三资源预取成功且入缓存', run.verdict === 'success' && run.resources.length === 3 && run.resources.every(r => r.state === 'done' && r.cached && r.httpStatus === 200),
  { runId: run.runId, resources: run.resources.map(r => ({ path: r.path, ms: r.durationMs, bytes: r.transferSize, cached: r.cached })) })
const paths = run.resources.map(r => r.path)
check('prod: 路径形态为 desk.html + 哈希 desk/profile 产物', paths[0] === '/desk.html' && /^\/assets\/desk-.*\.js$/.test(paths[1] ?? '') && /^\/assets\/profile-.*\.js$/.test(paths[2] ?? ''), { paths })

await page.waitForTimeout(800)
check('prod: 迟到预取不导致页面回退', new URL(page.url()).pathname === '/profile' && await page.locator('[data-module="profile"] .data-table').count() === 1, { url: page.url() })

const prefetchReqs = net.requests.map(r => r.path)
check('prod: 网络观察到 /desk.html 与两个哈希产物的真实传输', ['/desk.html', ...paths.slice(1)].every(p => prefetchReqs.includes(p)), { prefetchReqs: prefetchReqs.filter(p => p.includes('desk') || p.includes('profile')) })

await Promise.all([page.waitForURL('**/desk.html', { timeout: 15000 }), page.click('[data-testid="album-entry"]')])
await page.waitForSelector('#open', { visible: true, timeout: 15000 })
const clickStart = await page.evaluate(() => performance.now())
await page.click('#open')
let expand = -1
try {
  await page.waitForFunction(() => document.querySelectorAll('#profile ol li').length === 3, null, { timeout: 15000, polling: 16 })
  expand = Math.round(await page.evaluate(() => performance.now()) - clickStart)
} catch {}
const rows = await page.locator('#profile ol li').allTextContents()
const timingLine = await page.textContent('[data-testid="profile-timing"]')
const cachePaths = await page.evaluate(async () => (await (await caches.open('perf-desk-album-v1')).keys()).map(r => new URL(r.url).pathname))
const profTiming = await page.evaluate((target) => performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname === target).map(e => ({ duration: Math.round(e.duration), transferSize: e.transferSize })), paths[2])
check('prod: 图册剖面渲染正确且点击耗时 < 150ms（缓存复用）', rows.length === 3 && expand > 0 && expand < 150, { expand, rows })
check('prod: Cache Storage 保有与清单一致的哈希路径', paths.every(p => cachePaths.includes(p)), { cachePaths })
check('prod: 哈希剖面产物点击时零传输/极快', profTiming.length && (profTiming[profTiming.length - 1].transferSize === 0 || profTiming[profTiming.length - 1].duration < 120), { profTiming })
check('prod: 图册计时行报告缓存命中且可计成功', /缓存命中（零传输）/.test(timingLine ?? '') && /可计成功/.test(timingLine ?? ''), { timingLine })

await page.goto(`${BASE}/prefetch`, { waitUntil: 'domcontentloaded', timeout: 30000 })
await page.waitForSelector('[data-testid="album-retest-checklist"]', { timeout: 15000 })
await page.waitForFunction(() => { const rows = [...document.querySelectorAll('[data-testid="retest-item"]')]; return rows.length === 3 && rows.every(tr => ['pass', 'saver-skip', 'fail', 'cache-missing', 'late-consume'].includes(tr.dataset.verdict)) }, null, { timeout: 20000, polling: 100 })
const checklist = await page.evaluate(() => [...document.querySelectorAll('[data-testid="retest-item"]')].map(tr => ({ path: tr.dataset.path, verdict: tr.dataset.verdict })))
check('prod: 复测清单与构建产物路径一一对应且全部通过', checklist.length === 3 && checklist.every(c => c.verdict === 'pass') && checklist.some(c => /profile-.*\.js$/.test(c.path)), { checklist })
const consumption = await page.locator('[data-testid="consumption-verdict"]').textContent().catch(() => null)
check('prod: 清单消费核对判定预取可计成功', consumption?.includes('可以'), { consumption })

await page.goto(`${BASE}/report`, { waitUntil: 'domcontentloaded', timeout: 30000 })
await page.waitForFunction(() => (document.querySelector('[data-module="report"]')?.textContent ?? '').includes('预取能否算作成功：可以'), null, { timeout: 20000 }).catch(() => {})
const reportText = await page.locator('[data-module="report"]').textContent()
check('prod: 性能报告含成功结论', reportText?.includes('图册沿线剖面预取复测报告') && reportText.includes('预取能否算作成功：可以'), {})

fs.writeFileSync('/workspace/verify/result-prod.json', JSON.stringify({ checks, run, checklist, cachePaths, expand }, null, 2))
await browser.close()
const failed = checks.filter(c => !c.pass)
console.log(`\n===== PROD 核对：${checks.length - failed.length}/${checks.length} 通过 =====`)
if (failed.length) { for (const f of failed) console.log('FAIL ITEM:', f.name, JSON.stringify(f.detail)); process.exit(1) }
