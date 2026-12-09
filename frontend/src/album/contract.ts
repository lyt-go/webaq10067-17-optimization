/**
 * 图册沿线剖面预取 —— 前后台共用的契约定义（工作台 TS 侧）。
 *
 * 图册是独立的多页入口（/desk.html + /desk.js + 按需 import 的 /profile.js），
 * 工作台在空闲时预取这三个面板资源并写入 Cache Storage（见 public/album-sw.js）。
 * 图册页脚本（desk.js 内联的实测回写）按同一套 storage key / 编号
 * 回写实测访问记录，两侧数据因此可以在同一次浏览器观察里互相对账。
 */

export const ALBUM_CACHE_NAME = 'perf-desk-album-v1'
export const ALBUM_LEDGER_KEY = 'perf-profile-desk:album-retest:v1'
export const ALBUM_MODE_KEY = 'perf-profile-desk:album-mode'
export const ENTRIES_STORAGE_KEY = 'perf-profile-desk:entries'

/** 预加载项模块里的复测清单台账行（稳定编号，便于和图册实际传输逐条对账）。 */
export const CHECKLIST_ROW_IDS: Record<AlbumResourceRole, { rowId: number; code: string }> = {
  'album-page': { rowId: 2001, code: 'PREF-2001' },
  'entry-script': { rowId: 2002, code: 'PREF-2002' },
  'profile-script': { rowId: 2003, code: 'PREF-2003' },
}

export const REPORT_ROW_ID = 9101
export const REPORT_CODE = 'REPO-2001'
export const ALBUM_REPORT_TITLE = '图册沿线剖面预取复测报告'

export type AlbumMode = 'normal' | 'saver'
export type ModeSource = 'default' | 'stored' | 'url' | 'saveData' | 'user'

export type AlbumResourceRole = 'album-page' | 'entry-script' | 'profile-script'

export type ResourceState = 'pending' | 'fetching' | 'done' | 'error' | 'skipped'

export type RunPhase = 'idle' | 'running' | 'settled' | 'skipped'

export type RunVerdict = 'pending' | 'success' | 'partial' | 'failed' | 'skipped'

export interface AlbumResourceRecord {
  /** 稳定角色键，同时对应复测清单的一行。 */
  key: AlbumResourceRole
  /** 实际请求路径（dev 为 /desk.html 等；构建态为 /assets/desk-*.js）。 */
  path: string
  /** 完整请求 URL，用于 Cache API 核对。 */
  url: string
  label: string
  role: AlbumResourceRole
  strategy: 'prefetch'
  trigger: 'idle' | 'manual' | 'mode-switch' | 'retest'
  state: ResourceState
  /** 本次预取发起时间（epoch ms）。 */
  startedAt: number | null
  endedAt: number | null
  /** 协调器实测的 fetch 墙钟耗时 ms。 */
  durationMs: number | null
  /** PerformanceResourceTiming 中的 duration ms（若可取）。 */
  resourceTimingMs: number | null
  /** 实际传输字节（ResourceTiming.transferSize；缓存命中时为 0）。 */
  transferSize: number | null
  encodedBodySize: number | null
  decodedBodySize: number | null
  httpStatus: number | null
  /** 预取后是否在 Cache Storage 中核对到该资源。 */
  cached: boolean
  cacheName: string | null
  cacheCheckedAt: number | null
  /** ResourceTiming 显示该请求是否零传输（缓存/SW 应答）。 */
  zeroTransfer: boolean
  attempts: number
  error: string | null
}

export interface AlbumVisitRecord {
  visitId: string
  at: string
  /** 图册页点击「查看沿线剖面」到三条剖面渲染完成的耗时 ms（页面内实测）。 */
  expandMs: number
  /** 动态 import(profile 脚本) 耗时 ms。 */
  importMs: number | null
  renderMs: number | null
  clickAtEpoch: number
  /** 图册页 ResourceTiming 快照。 */
  resources: Array<{
    path: string
    durationMs: number | null
    transferSize: number | null
    encodedBodySize: number | null
    initiatorType: string
  }>
  /** 点击后 Cache Storage 中实际保有的路径列表。 */
  cachePaths: string[]
  profileCachePresent: boolean
  /** 剖面脚本在图册点击时是否零传输（缓存/SW 命中）。 */
  profileZeroTransfer: boolean
  mode: AlbumMode
}

export interface AlbumLedger {
  schema: 1
  updatedAt: string
  mode: AlbumMode
  latestRun: PrefetchRunSnapshot | null
  visits: AlbumVisitRecord[]
}

export interface PrefetchRunSnapshot {
  runId: string
  trigger: string
  phase: RunPhase
  mode: AlbumMode
  startedAt: number | null
  settledAt: number | null
  verdict: RunVerdict
  message: string
  resources: AlbumResourceRecord[]
}

export interface AlbumSnapshot extends PrefetchRunSnapshot {
  modeSource: ModeSource
  visits: AlbumVisitRecord[]
  consumption: ConsumptionVerdict | null
}

export interface AlbumPrefetchApi {
  version: number
  getState: () => AlbumPrefetchState
  snapshot: () => AlbumSnapshot
  setMode: (mode: AlbumMode) => void
  start: (trigger?: string) => Promise<PrefetchRunSnapshot>
  retestCold: () => Promise<PrefetchRunSnapshot>
  clearCache: () => Promise<string[]>
  whenSettled: (timeoutMs?: number) => Promise<PrefetchRunSnapshot>
  on: (listener: (state: AlbumPrefetchState) => void) => () => void
}

export interface AlbumPrefetchState extends PrefetchRunSnapshot {
  ready: boolean
  mode: AlbumMode
  modeSource: ModeSource
  swRegistered: boolean
  swControlled: boolean
  visits: AlbumVisitRecord[]
  /** 最近一次图册访问对预取成功性的消费核对结论。 */
  consumption: ConsumptionVerdict | null
}

export interface ConsumptionVerdict {
  at: string
  visitId: string
  expandMs: number
  profileCachePresent: boolean
  profileZeroTransfer: boolean
  /**
   * 预取记录能否算作成功：
   * 只有预取运行本身 verdict=success（资源真实传输且写入缓存并复核），
   * 且图册点击时剖面脚本确实由缓存应答（零传输/缓存保有），才为 true。
   * 迟到预取若在点击后才完成、或点击仍走网络，则为 false（late/miss）。
   */
  countsAsPrefetchSuccess: boolean
  reason: string
}

declare global {
  interface Window {
    __ALBUM_PREFETCH__?: AlbumPrefetchApi
    __ALBUM_ALBUM__?: {
      latest: AlbumVisitRecord | null
      getLatest: () => AlbumVisitRecord | null
    }
  }
}
