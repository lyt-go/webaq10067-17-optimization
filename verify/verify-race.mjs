// 极限并发：预取刚启动就切入口，入口一可用立刻回图册点剖面（不等预取落定）。
// 核对：任何时序下页面都不卡死、剖面都能渲染；报告结论必须与本次点击的真实缓存/传输一致。
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const ROUNDS = Number(process.env.ROUNDS || 3)
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })

for (let round = 1; round <= ROUNDS; round++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 320, downloadThroughput: -1, uploadThroughput: -1 })

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => Boolean(window.__ALBUM_PREFETCH__), null, { timeout: 10000 })
  await page.waitForFunction(() => { const s = window.__ALBUM_PREFETCH__.snapshot(); return s.phase === 'running' && s.resources.some(r => r.state !== 'pending') }, null, { timeout: 15000 })
  const runAtSwitch = await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot())

  const t0 = Date.now()
  await page.click('[data-testid="nav-entry-profile"]')
  await page.waitForSelector('[data-module="profile"] .data-table', { timeout: 10000 })
  const entryMs = Date.now() - t0

  // 立刻回图册，不等预取完成
  await Promise.all([page.waitForURL('**/desk.html', { timeout: 15000 }), page.click('[data-testid="album-entry"]')])
  await page.waitForSelector('#open', { visible: true, timeout: 20000 })
  const clickStart = await page.evaluate(() => performance.now())
  await page.click('#open')
  let expand = -1
  try {
    await page.waitForFunction(() => document.querySelectorAll('#profile ol li').length === 3, null, { timeout: 20000, polling: 16 })
    expand = Math.round(await page.evaluate(() => performance.now()) - clickStart)
  } catch {}
  await page.waitForFunction(() => Boolean(window.__ALBUM_ALBUM__?.latest), null, { timeout: 5000 }).catch(() => {})
  const visit = await page.evaluate(() => window.__ALBUM_ALBUM__?.getLatest?.() ?? null)
  const profileTiming = await page.evaluate(() => performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname === '/profile.js').map(e => ({ d: Math.round(e.duration), ts: e.transferSize })).at(-1) ?? null)
  const cachePaths = await page.evaluate(async () => (await (await caches.open('perf-desk-album-v1')).keys()).map(r => new URL(r.url).pathname))

  // 回工作台 /prefetch，让协调器水合/复跑并产出最终对账结论
  await page.goto(`${BASE}/prefetch`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('[data-testid="album-retest-checklist"]', { timeout: 15000 })
  await page.waitForFunction(() => { const s = window.__ALBUM_PREFETCH__.snapshot(); return s.phase === 'settled' && s.verdict !== 'pending' }, null, { timeout: 30000, polling: 100 })
  await page.waitForTimeout(600)
  const consumptionText = await page.locator('[data-testid="consumption-verdict"]').textContent().catch(() => null)
  const ledger = await page.evaluate(() => JSON.parse(localStorage.getItem('perf-profile-desk:album-retest:v1') || 'null'))

  const clickWasCache = Boolean(visit?.profileZeroTransfer)
  // 注意false 结论文本是「不可以」，必须匹配冒号后的肯定形式「：可以」。
  const reportSaysSuccess = /报告预取能否算作成功：可以/.test(consumptionText ?? '')
  const consistent = clickWasCache === reportSaysSuccess
  console.log(JSON.stringify({
    round,
    entryMs,
    runAtSwitch: { runId: runAtSwitch.runId, states: runAtSwitch.resources.map(r => r.state) },
    expand,
    profileTiming,
    clickWasCache,
    visitVerdict: visit ? { expandMs: visit.expandMs, profileCachePresent: visit.profileCachePresent, profileZeroTransfer: visit.profileZeroTransfer } : null,
    cachePaths,
    ledgerRuns: ledger?.visits?.length,
    finalRun: ledger?.latestRun ? { id: ledger.latestRun.runId, verdict: ledger.latestRun.verdict } : null,
    reportSaysSuccess,
    consistent,
    pageErrors: errors,
  }, null, 2))
  if (expand < 0 || errors.length || !consistent) {
    console.log(`ROUND ${round} FAILED`)
    await browser.close()
    process.exit(1)
  }
  await context.close()
}
await browser.close()
console.log('RACE OK: 所有轮次页面可用且报告结论与实际传输一致')
