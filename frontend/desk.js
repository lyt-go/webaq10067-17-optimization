// 现场路线图册入口：点击「查看沿线剖面」后按需加载剖面模块。
// 工作台空闲预取 + Service Worker 缓存优先时，这次动态 import 直接命中缓存。
//
// 本文件同时内联图册侧实测回写（与工作台 src/album/contract.ts 共用同一套
// storage key / 缓存名 / 台账编号），避免给图册面板的资源依赖图引入清单之外的额外请求。

const ALBUM_CACHE_NAME = 'perf-desk-album-v1'
const ALBUM_LEDGER_KEY = 'perf-profile-desk:album-retest:v1'
const ENTRIES_STORAGE_KEY = 'perf-profile-desk:entries'
const REPORT_ROW_ID = 9101
const REPORT_CODE = 'REPO-2001'
const ALBUM_REPORT_TITLE = '图册沿线剖面预取复测报告'

const PATH_RULES = [
  { key: 'album-page', test: (p) => p === '/desk.html' },
  { key: 'entry-script', test: (p) => p === '/desk.js' || p.startsWith('/assets/desk-') },
  { key: 'profile-script', test: (p) => p === '/profile.js' || p.startsWith('/assets/profile-') },
]

function pathOf(url) {
  try {
    return new URL(url, window.location.origin).pathname
  } catch {
    return String(url)
  }
}

function classify(pathname) {
  return PATH_RULES.find((rule) => rule.test(pathname))?.key ?? null
}

function collectResourceTiming() {
  const entries = performance.getEntriesByType('resource')
  const out = []
  for (const entry of entries) {
    const path = pathOf(entry.name)
    const key = classify(path)
    if (!key) continue
    out.push({
      key,
      path,
      durationMs: Math.round(entry.duration),
      transferSize: typeof entry.transferSize === 'number' ? entry.transferSize : null,
      encodedBodySize: typeof entry.encodedBodySize === 'number' ? entry.encodedBodySize : null,
      initiatorType: entry.initiatorType,
    })
  }
  // 同一资源可能既有预取又有页面加载记录，保留最后一条（本次图册文档的观察）。
  const latestByKey = new Map()
  for (const item of out) latestByKey.set(item.key, item)
  return [...latestByKey.values()]
}

async function collectCachePaths() {
  try {
    if (typeof caches === 'undefined') return []
    const cache = await caches.open(ALBUM_CACHE_NAME)
    const requests = await cache.keys()
    return requests.map((req) => pathOf(req.url)).filter((p) => classify(p))
  } catch {
    return []
  }
}

function readLedger() {
  const fallback = { schema: 1, updatedAt: new Date().toISOString(), mode: 'normal', latestRun: null, visits: [] }
  try {
    const raw = window.localStorage.getItem(ALBUM_LEDGER_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return {
      schema: 1,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      mode: parsed.mode ?? 'normal',
      latestRun: parsed.latestRun ?? null,
      visits: Array.isArray(parsed.visits) ? parsed.visits : [],
    }
  } catch {
    return fallback
  }
}

function writeLedger(ledger) {
  try {
    window.localStorage.setItem(ALBUM_LEDGER_KEY, JSON.stringify(ledger))
  } catch {
    /* 配额或隐私模式下静默 */
  }
}

function computeConsumption(latestRun, visit) {
  const profileRun = latestRun?.resources?.find((r) => r.key === 'profile-script') ?? null
  const runSuccess = latestRun?.verdict === 'success' && Boolean(profileRun?.cached)
  const consumedFromCache = visit.profileCachePresent && visit.profileZeroTransfer
  let countsAsPrefetchSuccess = false
  let reason
  if (runSuccess && consumedFromCache) {
    countsAsPrefetchSuccess = true
    reason = `预取运行 ${latestRun?.runId ?? ''} 已把剖面脚本写入缓存，图册点击零传输展开 ${visit.expandMs}ms`
  } else if (runSuccess && !consumedFromCache) {
    reason = `预取虽完成，但图册点击剖面仍发生网络传输（${visit.expandMs}ms），缓存未被本次消费`
  } else if (!runSuccess && consumedFromCache) {
    reason = '图册点击命中缓存，但对应预取运行没有完整成功记录，不能记为该次预取成功'
  } else {
    reason = `预取未完整成功且图册点击仍走网络（展开 ${visit.expandMs}ms），属迟到/未完成预取，不计成功`
  }
  return { countsAsPrefetchSuccess, reason }
}

/** 把图册实测结论同步进性能报告台账（与工作台 retest-ledger 同一行 REPO-2001）。 */
function syncReportFromVisit(visit, consumption, mode) {
  try {
    const raw = window.localStorage.getItem(ENTRIES_STORAGE_KEY)
    const store = raw ? JSON.parse(raw) : {}
    const reports = Array.isArray(store.report) ? store.report : []
    const idx = reports.findIndex((row) => Number(row.id) === REPORT_ROW_ID || row['登记编号'] === REPORT_CODE)
    const resourcesText = visit.resources
      .map((r) => `${r.path} ${r.durationMs ?? '-'}ms/传输${r.transferSize ?? '-'}B`)
      .join('；')
    const note =
      `图册沿线剖面复测｜图册页同次观察：点击展开 ${visit.expandMs}ms（模块加载 ${visit.importMs ?? '-'}ms）；` +
      `面板资源计时：${resourcesText || '无'}；Cache Storage 保有：${visit.cachePaths.join('、') || '空'}；` +
      `剖面${visit.profileZeroTransfer ? '零传输缓存命中' : '发生网络传输'}；` +
      `预取能否算作成功：${consumption.countsAsPrefetchSuccess ? '可以' : '不可以'}（${consumption.reason}）` +
      `｜模式：${mode === 'saver' ? '省流' : '普通网络'}｜访问 ${visit.at}`
    const row = {
      id: REPORT_ROW_ID,
      status: consumption.countsAsPrefetchSuccess ? '已确认' : '待确认',
      pending: !consumption.countsAsPrefetchSuccess,
      abnormal: !consumption.countsAsPrefetchSuccess,
      报告标题: ALBUM_REPORT_TITLE,
      覆盖版本: '1.3.0',
      生成时刻: visit.at.slice(0, 10),
      登记编号: REPORT_CODE,
      负责人: 'system',
      生效版本: '1.3.0',
      附注: note,
    }
    if (idx >= 0) reports[idx] = { ...reports[idx], ...row }
    else reports.push(row)
    store.report = reports
    window.localStorage.setItem(ENTRIES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 台账写入失败不影响图册本身使用 */
  }
}

async function recordVisit({ expandMs, importMs, renderMs }) {
  const timing = collectResourceTiming()
  const cachePaths = await collectCachePaths()
  const profileTiming = timing.find((t) => t.key === 'profile-script') ?? null
  const profileCachePresent = cachePaths.some((p) => classify(p) === 'profile-script')
  // SW/Cache Storage 应答时 ResourceTiming 通常 transferSize=0；
  // 若浏览器对 SW 应答上报了非零值，只要缓存中确有该资源且控制器存在且极快，也按缓存消费处理。
  const swControlled = Boolean(navigator.serviceWorker?.controller)
  const profileZeroTransfer =
    profileTiming?.transferSize === 0 ||
    (profileCachePresent && swControlled && (profileTiming?.durationMs ?? Infinity) < 200)

  const visit = {
    visitId: `album-visit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    expandMs: Math.round(expandMs),
    importMs: importMs === null || importMs === undefined ? null : Math.round(importMs),
    renderMs: renderMs === null || renderMs === undefined ? null : Math.round(renderMs),
    clickAtEpoch: Date.now(),
    resources: timing.map((t) => ({
      path: t.path,
      durationMs: t.durationMs,
      transferSize: t.transferSize,
      encodedBodySize: t.encodedBodySize,
      initiatorType: t.initiatorType,
    })),
    cachePaths,
    profileCachePresent,
    profileZeroTransfer,
    mode: readLedger().mode === 'saver' ? 'saver' : 'normal',
  }

  const ledger = readLedger()
  ledger.mode = visit.mode
  ledger.visits = [...ledger.visits, visit].slice(-20)
  ledger.updatedAt = visit.at
  writeLedger(ledger)

  const consumption = computeConsumption(ledger.latestRun, visit)
  syncReportFromVisit(visit, consumption, visit.mode)

  window.__ALBUM_ALBUM__ = { latest: visit, getLatest: () => visit }
  window.dispatchEvent(new CustomEvent('album-visit-recorded', { detail: { visit, consumption } }))
  return { visit, consumption }
}

const button = document.querySelector('#open')
const profileSection = document.querySelector('#profile')
const timingLine = document.querySelector('#profile-timing')

function setTiming(text, ok) {
  if (!timingLine) return
  timingLine.textContent = text
  timingLine.dataset.cache = ok === undefined ? '' : ok ? 'hit' : 'network'
}

button.addEventListener('click', async () => {
  if (button.dataset.busy === '1') return
  button.dataset.busy = '1'
  button.disabled = true
  const clickStart = performance.now()
  try {
    const moduleStart = performance.now()
    const { renderProfile } = await import('./profile.js')
    const importMs = performance.now() - moduleStart

    const renderStart = performance.now()
    renderProfile(profileSection)
    const renderMs = performance.now() - renderStart
    const expandMs = performance.now() - clickStart

    const { visit, consumption } = await recordVisit({ expandMs, importMs, renderMs })
    const cacheText = visit.profileZeroTransfer ? '缓存命中（零传输）' : '网络加载'
    setTiming(
      `沿线剖面展开耗时 ${Math.round(expandMs)} ms｜剖面模块 ${Math.round(importMs)} ms｜${cacheText}｜预取报告结论：${
        consumption.countsAsPrefetchSuccess ? '可计成功' : '不计成功'
      }`,
      visit.profileZeroTransfer,
    )
  } catch (error) {
    setTiming(`剖面加载失败：${error instanceof Error ? error.message : String(error)}`, false)
  } finally {
    button.dataset.busy = ''
    button.disabled = false
  }
})
