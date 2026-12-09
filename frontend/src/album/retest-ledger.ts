/**
 * 把图册预取的真实观测结果同步进既有业务台账：
 *  - prefetch（预加载项）模块：每个图册面板资源一条「复测清单」行，
 *    路径与图册面板实际请求一一对应；
 *  - report（性能报告）模块：一条复测报告，结论只由真实传输 + 缓存复核证据决定。
 *
 * 直接走 local-store 的统一持久化（localStorage `perf-profile-desk:entries`），
 * 与工作台表格、CSV/JSON 导出、重置数据保持同一套数据源。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  ALBUM_REPORT_TITLE,
  CHECKLIST_ROW_IDS,
  REPORT_CODE,
  REPORT_ROW_ID,
  type AlbumMode,
  type AlbumResourceRecord,
  type ConsumptionVerdict,
  type RunVerdict,
  type RunPhase,
} from './contract'

function today(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

function evidenceNote(r: AlbumResourceRecord): string {
  const parts = [
    '图册沿线剖面复测清单',
    `实测耗时${r.durationMs ?? '-'}ms`,
    r.transferSize !== null ? `实际传输${r.transferSize}B` : '传输未测',
    r.cached ? `缓存已保有(${r.cacheName ?? 'Cache Storage'})` : '缓存未复核到',
    r.httpStatus !== null ? `HTTP ${r.httpStatus}` : '无HTTP状态',
  ]
  if (r.state === 'skipped') parts.push('省流模式未发起传输')
  if (r.state === 'error') parts.push(`传输失败：${r.error ?? '未知错误'}`)
  return parts.join('；')
}

/**
 *  upsert 复测清单行。按稳定登记编号 PREF-2001..2003 对账，
 *  不会动示例种子行与用户手工登记的其他预加载项。
 */
export function syncChecklistRows(
  resources: AlbumResourceRecord[],
  ctx: { mode: AlbumMode; phase: RunPhase; verdict: RunVerdict; runId: string },
): void {
  const rows = listRows('prefetch').map((row) => ({ ...row }))
  for (const record of resources) {
    const identity = CHECKLIST_ROW_IDS[record.key]
    if (!identity) continue
    const existingIndex = rows.findIndex(
      (row) => Number(row.id) === identity.rowId || String(row['登记编号']) === identity.code,
    )
    const done = record.state === 'done' && record.cached
    const skipped = record.state === 'skipped'
    const failed = record.state === 'error' || (record.state === 'done' && !record.cached)
    const status = skipped ? '草稿' : done ? '已确认' : failed ? '待确认' : '待确认'
    const row: EntryRow = {
      id: identity.rowId,
      status,
      pending: status !== '已确认',
      abnormal: failed,
      目标路径: record.path,
      预载策略: 'prefetch',
      触发时机: 'idle',
      登记编号: identity.code,
      负责人: 'system',
      生效版本: '1.3.0',
      附注: `${evidenceNote(record)}｜运行${ctx.runId}｜${ctx.mode === 'saver' ? '省流模式' : '普通网络'}`,
    }
    if (existingIndex >= 0) rows[existingIndex] = row
    else rows.push(row)
  }
  saveRows('prefetch', rows)
  notifyLedgerChanged()
}

export function buildReportNote(args: {
  verdict: RunVerdict
  phase: RunPhase
  mode: AlbumMode
  resources: AlbumResourceRecord[]
  message: string
  consumption: ConsumptionVerdict | null
}): { status: string; abnormal: boolean; note: string; countsAsSuccess: boolean } {
  const { verdict, mode, resources, message, consumption } = args
  const total = resources.length
  const transferred = resources.filter((r) => r.state === 'done' && r.httpStatus === 200).length
  const cachedCount = resources.filter((r) => r.cached).length
  const profile = resources.find((r) => r.key === 'profile-script')

  let countsAsSuccess = false
  let label: string
  if (mode === 'saver' || verdict === 'skipped') {
    label = '不计预取成功（省流模式：进入图册前未发起剖面传输）'
  } else if (verdict === 'success' && cachedCount === total) {
    countsAsSuccess = true
    label = `预取成功：${transferred}/${total} 个图册面板资源真实完成传输并写入缓存复核（${resources
      .map((r) => `${r.path} ${r.durationMs ?? '-'}ms/${r.transferSize ?? '-'}B`)
      .join('；')}）`
  } else if (args.phase === 'running') {
    label = `预取进行中：已完成 ${transferred}/${total}，缓存保有 ${cachedCount}/${total}，暂不能判定成功`
  } else {
    label = `预取未完全成功：完成传输 ${transferred}/${total}，缓存复核 ${cachedCount}/${total}（${message}）`
  }

  if (consumption) {
    label += `；图册点击剖面实测展开 ${consumption.expandMs}ms，剖面脚本${
      consumption.profileZeroTransfer ? '零传输缓存命中' : '仍发生网络传输'
    }，缓存保有=${consumption.profileCachePresent ? '是' : '否'}。消费核对：${consumption.reason}`
    label += `；报告记录的预取能否算作成功：${consumption.countsAsPrefetchSuccess ? '可以' : '不可以'}`
    // 最终能否算作成功，必须同时满足预取成功与实际消费命中；迟到预取不算。
    countsAsSuccess = countsAsSuccess && consumption.countsAsPrefetchSuccess
  } else if (profile && profile.durationMs !== null) {
    label += `；剖面脚本预取耗时 ${profile.durationMs}ms`
  }

  const status = countsAsSuccess ? '已确认' : verdict === 'success' ? '待确认' : '草稿'
  return { status, abnormal: verdict === 'failed' || verdict === 'partial', note: `图册沿线剖面复测｜${label}`, countsAsSuccess }
}

/** upsert 性能报告模块里的图册复测报告行。 */
export function syncReportRow(args: {
  verdict: RunVerdict
  phase: RunPhase
  mode: AlbumMode
  resources: AlbumResourceRecord[]
  message: string
  consumption: ConsumptionVerdict | null
}): { countsAsSuccess: boolean } {
  const built = buildReportNote(args)
  const rows = listRows('report').map((row) => ({ ...row }))
  const existingIndex = rows.findIndex(
    (row) => Number(row.id) === REPORT_ROW_ID || String(row['登记编号']) === REPORT_CODE,
  )
  const row: EntryRow = {
    id: REPORT_ROW_ID,
    status: built.status,
    pending: built.status !== '已确认',
    abnormal: built.abnormal,
    报告标题: ALBUM_REPORT_TITLE,
    覆盖版本: '1.3.0',
    生成时刻: today(),
    登记编号: REPORT_CODE,
    负责人: 'system',
    生效版本: '1.3.0',
    附注: built.note,
  }
  if (existingIndex >= 0) rows[existingIndex] = row
  else rows.push(row)
  saveRows('report', rows)
  notifyLedgerChanged()
  return { countsAsSuccess: built.countsAsSuccess }
}

/** 供 WorkbenchView 监听后刷新表格。 */
export function notifyLedgerChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('album-retest-ledger-updated'))
}
