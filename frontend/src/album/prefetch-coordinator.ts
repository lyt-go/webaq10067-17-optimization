/**
 * 图册沿线剖面预取协调器（工作台侧单例）。
 *
 * 设计约束（对应验收场景）：
 *  1. 只在工作台空闲时预取图册面板资源，真实 fetch + Cache Storage 复核，
 *     每条记录都带耗时 / 传输字节 / 缓存保有证据，不预先谎报成功；
 *  2. 省流模式下不发起任何图册传输（用户真正进入 /desk.html 前没有 profile 传输）；
 *  3. 预取与 Vue 路由跳转完全解耦：不 import router、不做任何导航、不持有阻塞
 *     页面渲染的锁；预取迟到完成只更新自己的状态与台账，不会切换当前页面；
 *  4. 跨整页跳转（/ -> /desk.html）后，靠 Service Worker + Cache Storage 复用；
 *  5. 对外暴露 window.__ALBUM_PREFETCH__ 与响应式 albumState，供同一浏览器观察核对。
 */
import { reactive } from 'vue'
import {
  ALBUM_CACHE_NAME,
  ALBUM_LEDGER_KEY,
  ALBUM_MODE_KEY,
  type AlbumMode,
  type AlbumPrefetchApi,
  type AlbumPrefetchState,
  type AlbumResourceRecord,
  type AlbumResourceRole,
  type AlbumSnapshot,
  type AlbumVisitRecord,
  type ConsumptionVerdict,
  type ModeSource,
  type PrefetchRunSnapshot,
  type RunVerdict,
} from './contract'
import { syncChecklistRows, syncReportRow } from './retest-ledger'

// dev 下图册面板的稳定源路径（与 desk.html / desk.js 实际请求一致）。
const DEV_MANIFEST: Array<{ key: AlbumResourceRole; path: string; label: string }> = [
  { key: 'album-page', path: '/desk.html', label: '图册页面文档' },
  { key: 'entry-script', path: '/desk.js', label: '图册入口脚本' },
  { key: 'profile-script', path: '/profile.js', label: '沿线剖面脚本' },
]

const SW_URL = '/album-sw.js'

interface LedgerFile {
  schema: 1
  updatedAt: string
  mode: AlbumMode
  latestRun: PrefetchRunSnapshot | null
  visits: AlbumVisitRecord[]
}

function nowIso(): string {
  return new Date().toISOString()
}

function makeRecord(
  descriptor: { key: AlbumResourceRole; path: string; label: string },
  trigger: AlbumResourceRecord['trigger'],
): AlbumResourceRecord {
  return {
    key: descriptor.key,
    path: descriptor.path,
    url: new URL(descriptor.path, window.location.origin).href,
    label: descriptor.label,
    role: descriptor.key,
    strategy: 'prefetch',
    trigger,
    state: 'pending',
    startedAt: null,
    endedAt: null,
    durationMs: null,
    resourceTimingMs: null,
    transferSize: null,
    encodedBodySize: null,
    decodedBodySize: null,
    httpStatus: null,
    cached: false,
    cacheName: null,
    cacheCheckedAt: null,
    zeroTransfer: false,
    attempts: 0,
    error: null,
  }
}

function detectMode(): { mode: AlbumMode; source: ModeSource } {
  // 1) URL 显式参数最优先（便于复测脚本确定性进入省流模式）。
  try {
    const params = new URLSearchParams(window.location.search)
    const urlMode = params.get('mode')
    if (urlMode === 'saver' || params.get('saver') === '1' || params.get('saveData') === '1') {
      return { mode: 'saver', source: 'url' }
    }
    if (urlMode === 'normal') return { mode: 'normal', source: 'url' }
  } catch {
    /* ignore */
  }
  // 2) 用户在界面上的显式选择（持久化）。
  const stored = window.localStorage.getItem(ALBUM_MODE_KEY)
  if (stored === 'saver' || stored === 'normal') return { mode: stored, source: 'stored' }
  // 3) 浏览器 / 系统省流信号。
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (conn?.saveData) return { mode: 'saver', source: 'saveData' }
  return { mode: 'normal', source: 'default' }
}

const initialMode = detectMode()

export const albumState = reactive<AlbumPrefetchState>({
  ready: false,
  mode: initialMode.mode,
  modeSource: initialMode.source,
  swRegistered: false,
  swControlled: false,
  runId: '',
  trigger: 'idle',
  phase: 'idle',
  startedAt: null,
  settledAt: null,
  verdict: 'pending',
  message: '工作台初始化中，空闲后准备图册资源',
  resources: DEV_MANIFEST.map((d) => makeRecord(d, 'idle')),
  visits: [],
  consumption: null,
})

let initialized = false
let runPromise: Promise<PrefetchRunSnapshot> | null = null
let abortController: AbortController | null = null
let listeners = new Set<(state: AlbumPrefetchState) => void>()

function debugLog(...args: unknown[]): void {
  if (typeof console !== 'undefined') console.info('[album-prefetch]', ...args)
}

function emitChange(): void {
  for (const listener of listeners) {
    try {
      listener(albumState)
    } catch {
      /* 监听器异常不影响预取 */
    }
  }
  window.dispatchEvent(new CustomEvent('album-prefetch-change', { detail: snapshot() }))
}

export function snapshot(): AlbumSnapshot {
  return {
    runId: albumState.runId,
    trigger: albumState.trigger,
    phase: albumState.phase,
    mode: albumState.mode,
    modeSource: albumState.modeSource,
    startedAt: albumState.startedAt,
    settledAt: albumState.settledAt,
    verdict: albumState.verdict,
    message: albumState.message,
    resources: albumState.resources.map((r) => ({ ...r })),
    visits: albumState.visits.map((v) => ({ ...v })),
    consumption: albumState.consumption ? { ...albumState.consumption } : null,
  }
}

function readLedgerFile(): LedgerFile {
  const fallback: LedgerFile = { schema: 1, updatedAt: nowIso(), mode: albumState.mode, latestRun: null, visits: [] }
  try {
    const raw = window.localStorage.getItem(ALBUM_LEDGER_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<LedgerFile>
    return {
      schema: 1,
      updatedAt: parsed.updatedAt ?? nowIso(),
      mode: parsed.mode ?? albumState.mode,
      latestRun: parsed.latestRun ?? null,
      visits: Array.isArray(parsed.visits) ? parsed.visits : [],
    }
  } catch {
    return fallback
  }
}

function persistLedger(patch?: Partial<LedgerFile>): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  // 只在运行落定 / 模式切换时调用，直接同步落盘，保证随后整页跳转（去图册）前证据已持久化。
  try {
    const current = readLedgerFile()
    const next: LedgerFile = {
      schema: 1,
      updatedAt: nowIso(),
      mode: albumState.mode,
      latestRun: {
        runId: albumState.runId,
        trigger: albumState.trigger,
        phase: albumState.phase === 'idle' ? 'idle' : albumState.phase,
        mode: albumState.mode,
        startedAt: albumState.startedAt,
        settledAt: albumState.settledAt,
        verdict: albumState.verdict,
        message: albumState.message,
        resources: albumState.resources.map((r) => ({ ...r })),
      },
      visits: albumState.visits.length ? albumState.visits : current.visits,
      ...patch,
    }
    window.localStorage.setItem(ALBUM_LEDGER_KEY, JSON.stringify(next))
  } catch {
    /* 存储不可用时仅保留内存状态 */
  }
}

async function registerServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  if (!window.isSecureContext && window.location.hostname !== '127.0.0.1' && window.location.hostname !== 'localhost') {
    return
  }
  try {
    const registration = await navigator.serviceWorker.register(SW_URL)
    albumState.swRegistered = true
    emitChange()
    // 不无限等待：注册成功即可；ready/controller 状态用于观测。
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ])
    void ready
    albumState.swControlled = Boolean(navigator.serviceWorker.controller)
    registration.addEventListener?.('updatefound', () => {
      albumState.swControlled = Boolean(navigator.serviceWorker.controller)
      emitChange()
    })
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      albumState.swControlled = Boolean(navigator.serviceWorker.controller)
      emitChange()
    })
  } catch (error) {
    albumState.message = `Service Worker 注册失败（仍可走普通预取）：${error instanceof Error ? error.message : String(error)}`
  }
}

function resourceTimingFor(path: string): PerformanceResourceTiming | null {
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    const target = new URL(path, window.location.origin).href
    const matches = entries.filter((e) => e.name === target || e.name.startsWith(target + '?'))
    return matches.length ? matches[matches.length - 1] : null
  } catch {
    return null
  }
}

async function verifyCachePresent(path: string): Promise<{ cached: boolean; cacheName: string | null; error?: string }> {
  try {
    if (typeof caches === 'undefined') return { cached: false, cacheName: null, error: 'caches-undefined' }
    const cache = await caches.open(ALBUM_CACHE_NAME)
    const matchUrl = new URL(path, window.location.origin).href
    const hit = await cache.match(matchUrl)
    return { cached: Boolean(hit), cacheName: ALBUM_CACHE_NAME }
  } catch (error) {
    debugLog('cache match probe threw', error)
    return { cached: false, cacheName: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 列出图册缓存中实际保有的路径（用 keys 路径名核对，比首次 match 更稳）。 */
async function listCachePathnames(): Promise<string[]> {
  try {
    if (typeof caches === 'undefined') return []
    const cache = await caches.open(ALBUM_CACHE_NAME)
    const keys = await cache.keys()
    return keys.map((req) => {
      try {
        return new URL(req.url).pathname
      } catch {
        return req.url
      }
    })
  } catch {
    return []
  }
}

/** 确认给定资源路径都在 Cache Storage 中；跨整页跳转后首次访问可能有瞬时延迟，重试两次。 */
async function cacheHasAllPaths(paths: string[]): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const names = await listCachePathnames()
    if (paths.every((p) => names.includes(p))) return true
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return false
}

async function fetchOne(record: AlbumResourceRecord, signal: AbortSignal): Promise<void> {
  record.attempts += 1
  record.state = 'fetching'
  record.startedAt = Date.now()
  record.error = null
  emitChange()

  const startedPerf = performance.now()
  try {
    const response = await fetch(record.url, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
      // 默认缓存语义；跨文档复用由 Service Worker + Cache Storage 保证。
      // 标记头让 SW 对本次预取直通网络，保证耗时/字节是真实传输观测。
      headers: { 'X-Album-Prefetch': '1' },
      cache: 'default',
    })
    record.httpStatus = response.status
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    // 同时保留响应体用于解析（生产态发现依赖图）与写入 Cache Storage。
    const clone = response.clone()
    const buffer = await response.arrayBuffer()
    record.durationMs = Math.round(performance.now() - startedPerf)

    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(ALBUM_CACHE_NAME)
        await cache.put(record.url, new Response(buffer, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        }))
      }
    } catch {
      /* 缓存写入失败不影响传输成功判定，但 cached 复核会体现 */
    }
    void clone

    const timing = resourceTimingFor(record.path)
    if (timing) {
      record.resourceTimingMs = Math.round(timing.duration)
      record.transferSize = timing.transferSize
      record.encodedBodySize = timing.encodedBodySize
      record.decodedBodySize = timing.decodedBodySize
      record.zeroTransfer = timing.transferSize === 0
    }

    const cacheCheck = await verifyCachePresent(record.path)
    record.cached = cacheCheck.cached
    record.cacheName = cacheCheck.cacheName
    record.cacheCheckedAt = Date.now()
    record.state = 'done'
    record.endedAt = Date.now()
  } catch (error) {
    record.endedAt = Date.now()
    record.durationMs = Math.round(performance.now() - startedPerf)
    if ((error as Error)?.name === 'AbortError') {
      record.state = 'skipped'
      record.error = 'aborted-by-mode-switch'
    } else {
      record.state = 'error'
      record.error = error instanceof Error ? error.message : String(error)
    }
  }
  emitChange()
}

/** 生产构建下从 /desk.html 依赖图解析真实产物路径（dev 用固定清单并行预取）。 */
async function discoverProductionManifest(signal: AbortSignal): Promise<Array<{ key: AlbumResourceRole; path: string; label: string }>> {
  const descriptors: Array<{ key: AlbumResourceRole; path: string; label: string }> = [
    { key: 'album-page', path: '/desk.html', label: '图册页面文档' },
  ]
  const htmlResp = await fetch('/desk.html', { signal, credentials: 'same-origin' })
  const html = await htmlResp.text()
  const scriptSrcs = [...html.matchAll(/<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/g)]
    .map((m) => m[1])
    .filter((src) => !src.includes('/@vite/') && !src.startsWith('http'))
  const entrySrc = scriptSrcs[0] ?? './desk.js'
  const entryUrl = new URL(entrySrc, window.location.origin + '/desk.html').pathname
  descriptors.push({ key: 'entry-script', path: entryUrl, label: '图册入口脚本' })

  try {
    const entryResp = await fetch(entryUrl, { signal, credentials: 'same-origin' })
    const entryText = await entryResp.text()
    const imports = [...entryText.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1])
    const profileSpec = imports.find((spec) => spec.includes('profile')) ?? './profile.js'
    const profileUrl = new URL(profileSpec, window.location.origin + entryUrl).pathname
    descriptors.push({ key: 'profile-script', path: profileUrl, label: '沿线剖面脚本' })
  } catch {
    descriptors.push({ key: 'profile-script', path: '/profile.js', label: '沿线剖面脚本' })
  }
  return descriptors
}

function verdictFor(resources: AlbumResourceRecord[], mode: AlbumMode): RunVerdict {
  if (mode === 'saver') return 'skipped'
  if (resources.every((r) => r.state === 'done' && r.httpStatus === 200 && r.cached)) return 'success'
  if (resources.some((r) => r.state === 'done')) return 'partial'
  if (resources.every((r) => r.state === 'error')) return 'failed'
  return 'partial'
}

function messageFor(verdict: RunVerdict, resources: AlbumResourceRecord[], mode: AlbumMode): string {
  if (mode === 'saver') return '省流模式：进入图册前不预取任何图册资源'
  const ok = resources.filter((r) => r.state === 'done' && r.cached).length
  const total = resources.length
  switch (verdict) {
    case 'success':
      return `图册资源已在工作台空闲时预取并写入缓存（${ok}/${total} 复核命中）`
    case 'partial':
      return `部分图册资源预取成功（${ok}/${total} 缓存复核命中），未完成项可在图册中按需加载`
    case 'failed':
      return '图册资源预取失败，进入图册后将按原链路加载'
    default:
      return '预取未完成'
  }
}

async function runPrefetch(trigger: AlbumResourceRecord['trigger'] = 'idle', force = false): Promise<PrefetchRunSnapshot> {
  if (runPromise && !force) return runPromise
  if (abortController) abortController.abort()
  const controller = new AbortController()
  abortController = controller

  const runId = `album-run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const mode = albumState.mode
  albumState.runId = runId
  albumState.trigger = trigger
  albumState.phase = mode === 'saver' ? 'skipped' : 'running'
  albumState.startedAt = Date.now()
  albumState.settledAt = null
  albumState.verdict = mode === 'saver' ? 'skipped' : 'pending'
  albumState.message = mode === 'saver' ? '省流模式：已跳过图册预取' : '工作台空闲预取图册资源中…'
  // consumption 不在开跑时清空：落定后会结合最近图册访问重新核对。

  if (mode === 'saver') {
    // 省流模式：保留三条清单项作为「待复测」描述，但不发起任何网络传输。
    albumState.resources = DEV_MANIFEST.map((d) => ({
      ...makeRecord(d, trigger),
      state: 'skipped',
      error: 'saver-mode',
    }))
    albumState.settledAt = Date.now()
    albumState.verdict = 'skipped'
    emitChange()
    persistLedger()
    syncChecklistRows(albumState.resources, { mode, phase: albumState.phase, verdict: 'skipped', runId })
    syncReportRow({ verdict: 'skipped', phase: 'skipped', mode, resources: albumState.resources, message: albumState.message, consumption: null })
    const snapshot0 = snapshot()
    runPromise = Promise.resolve(snapshot0)
    return snapshot0
  }

  runPromise = (async () => {
    let descriptors = DEV_MANIFEST
    if (!import.meta.env.DEV) {
      try {
        descriptors = await discoverProductionManifest(controller.signal)
      } catch (error) {
        descriptors = DEV_MANIFEST
        albumState.message = `生产清单解析失败，回退固定路径：${error instanceof Error ? error.message : String(error)}`
      }
    }
    albumState.resources = descriptors.map((d) => makeRecord(d, trigger))
    emitChange()

    // 三个面板资源并行预取（同域，浏览器连接池可承载）；各自独立计时与复核。
    await Promise.all(albumState.resources.map((record) => fetchOne(record, controller.signal)))

    const verdict = verdictFor(albumState.resources, mode)
    albumState.verdict = verdict
    albumState.phase = 'settled'
    albumState.settledAt = Date.now()
    albumState.message = messageFor(verdict, albumState.resources, mode)
    // 若本会话已从台账水合到图册访问记录（例如从 /desk.html 回到工作台），
    // 用本次运行与最近一次点击实测重新核对「预取能否算作成功」，避免暖重复跑把结论清空。
    const latestVisit = albumState.visits.length ? albumState.visits[albumState.visits.length - 1] : null
    albumState.consumption = reconcileConsumption(snapshot(), latestVisit)
    emitChange()
    persistLedger()

    syncChecklistRows(albumState.resources, { mode, phase: albumState.phase, verdict, runId })
    syncReportRow({
      verdict,
      phase: albumState.phase,
      mode,
      resources: albumState.resources,
      message: albumState.message,
      consumption: albumState.consumption,
    })

    window.dispatchEvent(new CustomEvent('album-prefetch:settled', { detail: snapshot() }))
    return snapshot()
  })()

  return runPromise
}

/** 用最近一次图册访问记录核对预取是否真正被消费、能否算作成功。 */
function reconcileConsumption(previousRun: PrefetchRunSnapshot | null, visit: AlbumVisitRecord | null): ConsumptionVerdict | null {
  if (!visit) return null
  const profile = previousRun?.resources.find((r) => r.key === 'profile-script') ?? null
  const runSuccess = previousRun?.verdict === 'success' && Boolean(profile?.cached)
  const consumedFromCache = visit.profileCachePresent && visit.profileZeroTransfer
  let reason: string
  let countsAsPrefetchSuccess: boolean
  if (runSuccess && consumedFromCache) {
    countsAsPrefetchSuccess = true
    reason = `预取运行 ${previousRun?.runId ?? ''} 已把剖面脚本写入缓存，图册点击时零传输展开 ${visit.expandMs}ms`
  } else if (runSuccess && !consumedFromCache) {
    countsAsPrefetchSuccess = false
    reason = `预取虽已完成，但图册点击剖面时剖面脚本仍发生网络传输（${visit.expandMs}ms），缓存未被本次消费`
  } else if (!runSuccess && consumedFromCache) {
    countsAsPrefetchSuccess = false
    reason = '图册点击命中了缓存，但对应预取运行没有完整成功记录，不能把缓存来源记为该次预取成功'
  } else {
    countsAsPrefetchSuccess = false
    reason = `预取未完整成功且图册点击仍走网络（展开 ${visit.expandMs}ms），属于迟到/未完成预取，不计成功`
  }
  return {
    at: visit.at,
    visitId: visit.visitId,
    expandMs: visit.expandMs,
    profileCachePresent: visit.profileCachePresent,
    profileZeroTransfer: visit.profileZeroTransfer,
    countsAsPrefetchSuccess,
    reason,
  }
}

async function hydrateFromLedger(): Promise<void> {
  const ledger = readLedgerFile()
  debugLog('hydrate ledger: latestRun =', ledger.latestRun?.runId, ledger.latestRun?.phase, ledger.latestRun?.verdict, 'visits =', ledger.visits.length)
  albumState.visits = ledger.visits
  const latestVisit = ledger.visits.length ? ledger.visits[ledger.visits.length - 1] : null
  const consumption = reconcileConsumption(ledger.latestRun, latestVisit)
  albumState.consumption = consumption

  // 上一轮 Vue 会话留下的预取运行：先把台账结论补全（含图册实测消费证据）。
  if (ledger.latestRun && ledger.latestRun.resources.length) {
    albumState.runId = ledger.latestRun.runId
    albumState.trigger = ledger.latestRun.trigger
    albumState.phase = ledger.latestRun.phase === 'running' ? 'settled' : ledger.latestRun.phase
    albumState.startedAt = ledger.latestRun.startedAt
    albumState.settledAt = ledger.latestRun.settledAt
    albumState.verdict = ledger.latestRun.verdict
    albumState.message = ledger.latestRun.message
    albumState.resources = ledger.latestRun.resources.map((r) => ({ ...r }))
    if (consumption) {
      syncReportRow({
        verdict: ledger.latestRun.verdict,
        phase: albumState.phase,
        mode: ledger.latestRun.mode,
        resources: albumState.resources,
        message: albumState.message,
        consumption,
      })
    }
  }
  emitChange()
}

function scheduleIdleStart(): void {
  const start = () => {
    // 已有完整成功且缓存仍在的运行时，不重复预取；用 Cache Storage keys 复核全部资源。
    if (albumState.phase === 'settled' && albumState.verdict === 'success') {
      const paths = albumState.resources.map((r) => r.path)
      void cacheHasAllPaths(paths).then((hasAll) => {
        debugLog('idle schedule: hydrated success, cache keys check =', hasAll, paths)
        if (!hasAll) void runPrefetch('idle', true)
      })
      return
    }
    debugLog('idle schedule: starting run, phase =', albumState.phase, 'verdict =', albumState.verdict, 'mode =', albumState.mode)
    if (albumState.mode === 'saver') {
      void runPrefetch('idle')
      return
    }
    void runPrefetch('idle')
  }
  const ric = window.requestIdleCallback?.bind(window)
  if (ric) {
    ric(() => start(), { timeout: 1500 })
  } else {
    setTimeout(start, 300)
  }
}

export function setAlbumMode(mode: AlbumMode): void {
  if (albumState.mode === mode && albumState.modeSource === 'user') return
  albumState.mode = mode
  albumState.modeSource = 'user'
  try {
    window.localStorage.setItem(ALBUM_MODE_KEY, mode)
  } catch {
    /* ignore */
  }
  if (mode === 'saver') {
    // 切换省流：中止仍在飞行的预取，绝不继续消耗流量。
    abortController?.abort()
    albumState.phase = 'skipped'
    albumState.verdict = 'skipped'
    albumState.settledAt = Date.now()
    albumState.message = '已切换省流模式：图册预取已停止，进入图册前不传输剖面资源'
    for (const r of albumState.resources) {
      if (r.state === 'fetching' || r.state === 'pending') {
        r.state = 'skipped'
        r.error = 'saver-mode'
      }
    }
    emitChange()
    persistLedger()
    syncChecklistRows(albumState.resources, { mode, phase: 'skipped', verdict: 'skipped', runId: albumState.runId })
    syncReportRow({ verdict: 'skipped', phase: 'skipped', mode, resources: albumState.resources, message: albumState.message, consumption: albumState.consumption })
  } else {
    // 从省流切回普通网络：补注册 SW 并立即开始一次预取。
    void registerServiceWorker()
    void runPrefetch('mode-switch', true)
  }
  emitChange()
}

export async function clearAlbumCache(): Promise<string[]> {
  try {
    if (typeof caches === 'undefined') return []
    await caches.delete(ALBUM_CACHE_NAME)
  } catch {
    /* ignore */
  }
  // 通知 SW 同步清理（若其消息通道可用）。
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.()
    reg?.active?.postMessage({ type: 'ALBUM_CACHE_CLEAR' })
  } catch {
    /* ignore */
  }
  return []
}

export async function retestCold(): Promise<PrefetchRunSnapshot> {
  await clearAlbumCache()
  return runPrefetch('retest', true)
}

export function subscribe(listener: (state: AlbumPrefetchState) => void): () => void {
  listeners.add(listener)
  listener(albumState)
  return () => listeners.delete(listener)
}

export function whenSettled(timeoutMs = 20000): Promise<PrefetchRunSnapshot> {
  if (runPromise) {
    return Promise.race([
      runPromise,
      new Promise<PrefetchRunSnapshot>((_, reject) => setTimeout(() => reject(new Error('预取等待超时')), timeoutMs)),
    ])
  }
  return Promise.resolve(snapshot())
}

function installGlobalApi(): void {
  const api: AlbumPrefetchApi = {
    version: 1,
    getState: () => albumState,
    snapshot,
    setMode: setAlbumMode,
    start: (trigger = 'manual') => runPrefetch(trigger as AlbumResourceRecord['trigger'], true),
    retestCold,
    clearCache: clearAlbumCache,
    whenSettled,
    on: subscribe,
  }
  window.__ALBUM_PREFETCH__ = api
}

/** App.vue 挂载时调用一次。 */
export function initAlbumPrefetch(): void {
  if (initialized) return
  initialized = true
  installGlobalApi()
  // 省流模式下连 Service Worker 都不注册、不预取，把进入图册前的流量降到零。
  const swBootstrap = albumState.mode === 'saver' ? Promise.resolve() : registerServiceWorker()
  void swBootstrap.finally(() => {
    albumState.ready = true
    emitChange()
    void hydrateFromLedger().then(() => {
      // 水合完成后再安排空闲预取，避免覆盖上一轮已核对的结论。
      scheduleIdleStart()
    })
  })

  // 跨标签页 / 同域其他文档（图册页）写入台账时，本页若仍存活可感知。
  window.addEventListener('storage', (event) => {
    if (event.key === ALBUM_LEDGER_KEY) {
      void hydrateFromLedger()
    }
  })
}
