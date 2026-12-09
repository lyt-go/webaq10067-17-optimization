// 诊断：复现 A 流程后进入 /prefetch，观察协调器水合与是否重复起 run。
import { chromium } from 'playwright'

const BASE = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
const page = await context.newPage()
const logs = []
page.on('console', (m) => { if (m.text().includes('album-prefetch')) logs.push(`[console] ${m.text()}`) })
page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e)}`))

const cdp = await context.newCDPSession(page)
await cdp.send('Network.enable')
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 320, downloadThroughput: -1, uploadThroughput: -1 })

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.waitForSelector('[data-testid="album-prefetch-status"]', { timeout: 30000 })
await page.waitForFunction(() => Boolean(window.__ALBUM_PREFETCH__), null, { timeout: 10000 })
await page.waitForFunction(() => {
  const s = window.__ALBUM_PREFETCH__.snapshot()
  return s.phase === 'running' && s.resources.some(r => r.state !== 'pending')
}, null, { timeout: 15000 })
await page.click('[data-testid="nav-entry-profile"]')
await page.waitForSelector('[data-module="profile"] .data-table', { timeout: 10000 })
const run1 = await page.evaluate(async () => { await window.__ALBUM_PREFETCH__.whenSettled(30000); return window.__ALBUM_PREFETCH__.snapshot() })
console.log('RUN1', run1.runId, run1.verdict, run1.resources.map(r => [r.path, r.state, r.durationMs, r.transferSize, r.cached]))
await page.waitForTimeout(800)

await Promise.all([page.waitForURL('**/desk.html'), page.click('[data-testid="album-entry"]')])
await page.waitForSelector('#open')
await page.click('#open')
const expand = await page.evaluate(async () => {
  const start = performance.now()
  await new Promise((resolve, reject) => {
    const t0 = Date.now()
    const iv = setInterval(() => {
      if (document.querySelectorAll('#profile ol li').length === 3) { clearInterval(iv); resolve() }
      if (Date.now() - t0 > 15000) { clearInterval(iv); reject(new Error('timeout')) }
    }, 16)
  })
  return Math.round(performance.now() - start)
})
console.log('album expand', expand)
await page.waitForFunction(() => Boolean(window.__ALBUM_ALBUM__?.latest), null, { timeout: 5000 })
await page.waitForTimeout(500)

console.log('=== goto /prefetch ===')
await page.goto(`${BASE}/prefetch`, { waitUntil: 'domcontentloaded', timeout: 30000 })
await page.waitForSelector('[data-testid="album-retest-checklist"]', { timeout: 15000 })

let last = ''
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(200)
  const obs = await page.evaluate(async () => {
    const s = window.__ALBUM_PREFETCH__?.snapshot()
    let cache = []
    try { const c = await caches.open('perf-desk-album-v1'); cache = (await c.keys()).map(r => new URL(r.url).pathname) } catch {}
    const ledger = JSON.parse(localStorage.getItem('perf-profile-desk:album-retest:v1') || 'null')
    return {
      runId: s?.runId, phase: s?.phase, verdict: s?.verdict,
      res: s?.resources.map(r => `${r.key}:${r.state}:${r.durationMs}`),
      cache, ledgerRun: ledger?.latestRun?.runId, visits: ledger?.visits?.length,
      sw: Boolean(navigator.serviceWorker?.controller),
    }
  })
  const sig = JSON.stringify(obs)
  if (sig !== last) { console.log(`t=${(i + 1) * 200}ms`, JSON.stringify(obs)); last = sig }
}
console.log('=== coordinator logs ===')
console.log(logs.join('\n'))
await browser.close()
