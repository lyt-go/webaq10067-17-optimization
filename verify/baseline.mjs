// Baseline probe: original album (desk.html + desk.js + lazy profile.js)
// under CDP-simulated 4G latency 320ms. Measures click -> rendered profile.
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const LATENCY = Number(process.env.LATENCY_MS || 320)

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()

const transfers = []
page.on('request', (req) => {
  const u = new URL(req.url())
  if (['/desk.html', '/desk.js', '/profile.js'].includes(u.pathname)) {
    transfers.push({ kind: 'request', path: u.pathname, t: performanceNow() })
  }
})
page.on('response', async (res) => {
  const u = new URL(res.url())
  if (['/desk.html', '/desk.js', '/profile.js'].includes(u.pathname)) {
    transfers.push({
      kind: 'response', path: u.pathname, status: res.status(),
      fromSW: res.fromServiceWorker?.() ?? false, t: performanceNow(),
    })
  }
})

const cdp = await context.newCDPSession(page)
await cdp.send('Network.enable')
await cdp.send('Network.emulateNetworkConditions', {
  offline: false,
  latency: LATENCY,
  downloadThroughput: -1,
  uploadThroughput: -1,
})

const t0 = performanceNow()
await page.goto(`${BASE}/desk.html`, { waitUntil: 'networkidle' })
const openBtn = page.locator('#open')
await openBtn.waitFor({ state: 'visible' })

// Measure expansion exactly: click then poll for the three rendered rows.
const clickStart = await page.evaluate(() => performance.now())
await openBtn.click()
await page.waitForFunction(() => document.querySelectorAll('#profile ol li').length === 3, null, { timeout: 15000 })
const clickEnd = await page.evaluate(() => performance.now())
const expandMs = Math.round(clickEnd - clickStart)

const timings = await page.evaluate(() => {
  return performance.getEntriesByType('resource')
    .filter((e) => ['/desk.html', '/desk.js', '/profile.js'].includes(new URL(e.name).pathname))
    .map((e) => ({
      path: new URL(e.name).pathname,
      duration: Math.round(e.duration),
      startTime: Math.round(e.startTime),
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
      initiatorType: e.initiatorType,
    }))
})

const rows = await page.locator('#profile ol li').allTextContents()
console.log(JSON.stringify({
  scenario: 'baseline-original-album',
  latencyMs: LATENCY,
  expandMs,
  rows,
  timings,
  transfers,
  pageWallMs: Math.round(performanceNow() - t0),
}, null, 2))

await browser.close()

function performanceNow() {
  // Node-side monotonic clock aligned loosely with script start
  return Number(process.hrtime.bigint() / 1000000n)
}
