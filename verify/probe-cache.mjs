// 探测 Cache Storage 匹配语义：为什么 cache.match(绝对URL字符串) 会 miss。
import { chromium } from 'playwright'

const BASE = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
await cdp.send('Network.enable')
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 320, downloadThroughput: -1, uploadThroughput: -1 })
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.waitForFunction(() => window.__ALBUM_PREFETCH__?.snapshot().phase === 'settled', null, { timeout: 30000 })
await page.waitForTimeout(500)

const probe = await page.evaluate(async () => {
  const name = 'perf-desk-album-v1'
  const cache = await caches.open(name)
  const keys = await cache.keys()
  const out = { keys: keys.map(k => ({ url: k.url, method: k.method, vary: k.headers.get('vary') })) }
  const abs = 'http://127.0.0.1:5173/profile.js'
  const rel = '/profile.js'
  out.matchAbsString = Boolean(await cache.match(abs))
  out.matchRelString = Boolean(await cache.match(rel))
  out.matchCachesGlobal = Boolean(await caches.match(abs))
  out.matchKeyRequest = Boolean(await cache.match(keys.find(k => k.url.endsWith('/profile.js'))))
  const stored = await cache.match(keys.find(k => k.url.endsWith('/profile.js')))
  out.storedHeaders = stored ? [...stored.headers.entries()] : null
  // 模拟协调器的 verify 调用
  out.verifyLike = Boolean(await cache.match(new URL('/profile.js', window.location.origin).href))
  // 带 Origin 头的匹配请求
  out.matchWithOrigin = Boolean(await cache.match(new Request(abs, { headers: { Origin: 'http://127.0.0.1:5173' } })))
  return out
})
console.log(JSON.stringify(probe, null, 2))
await browser.close()
