<template>
  <section class="retest-panel" data-testid="album-retest-checklist" aria-labelledby="retest-title">
    <header class="retest-head">
      <div>
        <h3 id="retest-title">图册沿线剖面 · 复测清单</h3>
        <p class="retest-sub">
          清单逐项对应图册面板（<code>/desk.html</code> → <code>/desk.js</code> → 点击后
          <code>/profile.js</code>）的真实传输；耗时、字节与缓存保有均来自本次浏览器实测，可与网络面板 / ResourceTiming 逐条核对。
        </p>
      </div>
      <div class="retest-head-actions">
        <button
          type="button"
          class="retest-toggle"
          data-testid="saver-mode-toggle-panel"
          role="switch"
          :aria-checked="albumState.mode === 'saver'"
          :class="{ on: albumState.mode === 'saver' }"
          @click="toggleMode"
        >
          <span class="rt-switch" aria-hidden="true"><span class="rt-knob" /></span>
          省流模式{{ albumState.mode === 'saver' ? '已开' : '关' }}
        </button>
        <button type="button" class="btn primary" data-testid="retest-generate" @click="generateChecklist">
          {{ generatedFlash ? '清单已生成并对账' : '生成复测清单' }}
        </button>
        <button type="button" class="btn" data-testid="retest-cold" :disabled="albumState.phase === 'running'" @click="coldRetest">
          {{ albumState.phase === 'running' ? '复测传输中…' : '清缓存冷启动复测' }}
        </button>
      </div>
    </header>

    <p class="retest-summary" data-testid="retest-summary" :data-verdict="albumState.verdict">
      <span class="rs-badge" :class="summaryClass">{{ summaryTitle }}</span>
      <span>{{ summaryDetail }}</span>
      <span v-if="generatedAt" class="rs-generated" data-testid="retest-generated-at">台账同步于 {{ generatedAt }}</span>
    </p>

    <div class="table-scroll retest-table-wrap">
      <table class="data-table retest-table">
        <thead>
          <tr>
            <th>复测项</th>
            <th>图册实际资源路径</th>
            <th>预载策略 / 时机</th>
            <th>传输状态</th>
            <th>实测耗时</th>
            <th>实际传输</th>
            <th>缓存保有</th>
            <th>复测结论</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(item, index) in albumState.resources"
            :key="item.key"
            data-testid="retest-item"
            :data-key="item.key"
            :data-path="item.path"
            :data-state="item.state"
            :data-verdict="itemVerdict(item).code"
          >
            <td>
              <strong>{{ index + 1 }}. {{ item.label }}</strong>
              <span class="rt-role">{{ roleText(item.role) }}</span>
            </td>
            <td><code class="rt-path" data-testid="retest-path">{{ item.path }}</code></td>
            <td>{{ item.strategy }} / {{ triggerText(item.trigger) }}</td>
            <td><span class="rt-state" :class="`st-${item.state}`">{{ stateText(item) }}</span></td>
            <td class="rt-num" data-testid="retest-duration">{{ item.durationMs === null ? '—' : `${item.durationMs} ms` }}</td>
            <td class="rt-num" data-testid="retest-transfer">
              {{ item.transferSize === null ? '—' : `${item.transferSize} B` }}
              <span v-if="item.zeroTransfer" class="rt-zero">零传输</span>
            </td>
            <td>
              <span :class="item.cached ? 'rt-ok' : 'rt-no'" data-testid="retest-cache">
                {{ item.cached ? `已写入 ${item.cacheName ?? 'Cache Storage'}` : item.state === 'skipped' ? '未预取' : '未复核到' }}
              </span>
            </td>
            <td><span class="rt-verdict" :class="itemVerdict(item).tone" data-testid="retest-verdict">{{ itemVerdict(item).text }}</span></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="latestVisit" class="visit-evidence" data-testid="album-visit-evidence">
      <h4>同一次浏览器观察 · 图册点击剖面实测</h4>
      <div class="ve-grid">
        <article><span>点击→剖面渲染</span><strong data-testid="visit-expand-ms">{{ latestVisit.expandMs }} ms</strong></article>
        <article><span>剖面脚本模块加载</span><strong>{{ latestVisit.importMs ?? '—' }} ms</strong></article>
        <article><span>剖面脚本缓存</span><strong :class="latestVisit.profileCachePresent ? 'rt-ok' : 'rt-no'">
          {{ latestVisit.profileCachePresent ? '缓存中保有' : '缓存中未保有' }}
        </strong></article>
        <article><span>剖面请求传输</span><strong :class="latestVisit.profileZeroTransfer ? 'rt-ok' : 'rt-no'">
          {{ latestVisit.profileZeroTransfer ? '零传输（缓存应答）' : '发生网络传输' }}
        </strong></article>
      </div>
      <p class="ve-cache-paths">缓存清单：<code>{{ latestVisit.cachePaths.join('、') || '（空）' }}</code></p>
      <p v-if="albumState.consumption" class="ve-reason" :data-counts-success="String(albumState.consumption.countsAsPrefetchSuccess)" data-testid="consumption-verdict">
        报告预取能否算作成功：<strong :class="albumState.consumption.countsAsPrefetchSuccess ? 'rt-ok' : 'rt-no'">
          {{ albumState.consumption.countsAsPrefetchSuccess ? '可以（预取真实成功且本次命中缓存）' : '不可以（' + albumState.consumption.reason + '）' }}
        </strong>
      </p>
    </div>

    <details class="rt-raw">
      <summary>查看对账原始记录（window.__ALBUM_PREFETCH__.snapshot()）</summary>
      <pre data-testid="retest-raw-json">{{ rawJson }}</pre>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { albumState, retest, setMode } from './album-actions'
import { syncChecklistRows, syncReportRow } from './retest-ledger'
import type { AlbumResourceRecord } from './contract'

const generatedAt = ref('')
const generatedFlash = ref(false)

const latestVisit = computed(() => (albumState.visits.length ? albumState.visits[albumState.visits.length - 1] : null))

const summaryTitle = computed(() => {
  if (albumState.mode === 'saver' || albumState.verdict === 'skipped') return '省流模式 · 未传输'
  if (albumState.phase === 'running') return '复测进行中'
  if (albumState.verdict === 'success') {
    return albumState.consumption && !albumState.consumption.countsAsPrefetchSuccess
      ? '预取完成 · 消费未命中'
      : '复测通过 · 预取可计成功'
  }
  if (albumState.verdict === 'partial') return '部分通过'
  if (albumState.verdict === 'failed') return '复测失败'
  return '待复测'
})

const summaryClass = computed(() => {
  if (albumState.mode === 'saver' || albumState.verdict === 'skipped') return 'badge-muted'
  if (albumState.verdict === 'success' && (!albumState.consumption || albumState.consumption.countsAsPrefetchSuccess)) return 'badge-ok'
  if (albumState.phase === 'running') return 'badge-running'
  return 'badge-warn'
})

const summaryDetail = computed(() => {
  const total = albumState.resources.length
  const cached = albumState.resources.filter((r) => r.cached).length
  const transferred = albumState.resources.filter((r) => r.state === 'done').length
  if (albumState.mode === 'saver') {
    return '省流模式下工作台不预取图册任何资源；用户真正打开 /desk.html 并点击剖面时才产生 profile 传输。'
  }
  if (albumState.phase === 'running') return `已完成真实传输 ${transferred}/${total}，缓存复核 ${cached}/${total}。`
  return albumState.message || `清单 ${total} 项，缓存复核 ${cached}/${total}。`
})

const rawJson = computed(() => JSON.stringify({
  runId: albumState.runId,
  phase: albumState.phase,
  verdict: albumState.verdict,
  mode: albumState.mode,
  resources: albumState.resources.map((r) => ({
    key: r.key, path: r.path, state: r.state, durationMs: r.durationMs,
    transferSize: r.transferSize, cached: r.cached, httpStatus: r.httpStatus,
  })),
  consumption: albumState.consumption,
}, null, 2))

function roleText(role: AlbumResourceRecord['role']): string {
  return { 'album-page': '图册面板文档', 'entry-script': '图册入口脚本', 'profile-script': '沿线剖面入口' }[role]
}

function triggerText(trigger: AlbumResourceRecord['trigger']): string {
  return { idle: '工作台空闲', manual: '手动触发', 'mode-switch': '模式切换', retest: '冷启动复测' }[trigger]
}

function stateText(item: AlbumResourceRecord): string {
  return {
    pending: '等待预取',
    fetching: '传输中…',
    done: item.cached ? '传输完成并入缓存' : '传输完成',
    error: '传输失败',
    skipped: '省流跳过',
  }[item.state]
}

function itemVerdict(item: AlbumResourceRecord): { code: string; text: string; tone: string } {
  if (item.state === 'skipped') return { code: 'saver-skip', text: '省流：进入图册后实测', tone: 'vt-muted' }
  if (item.state === 'fetching' || item.state === 'pending') return { code: 'pending', text: '复测中…', tone: 'vt-running' }
  if (item.state === 'error') return { code: 'fail', text: '不通过：' + (item.error ?? '传输失败'), tone: 'vt-bad' }
  if (item.state === 'done' && !item.cached) return { code: 'cache-missing', text: '传输成功但缓存未保有', tone: 'vt-bad' }
  if (item.key === 'profile-script' && albumState.consumption && !albumState.consumption.countsAsPrefetchSuccess) {
    return { code: 'late-consume', text: '预取成功但图册消费未命中', tone: 'vt-warn' }
  }
  if (item.state === 'done' && item.cached) return { code: 'pass', text: '通过：传输与缓存均核对一致', tone: 'vt-ok' }
  return { code: 'unknown', text: '待核对', tone: 'vt-muted' }
}

function toggleMode() {
  setMode(albumState.mode === 'saver' ? 'normal' : 'saver')
}

function generateChecklist() {
  syncChecklistRows(albumState.resources, {
    mode: albumState.mode,
    phase: albumState.phase,
    verdict: albumState.verdict,
    runId: albumState.runId || 'manual-checklist',
  })
  syncReportRow({
    verdict: albumState.verdict,
    phase: albumState.phase,
    mode: albumState.mode,
    resources: albumState.resources,
    message: albumState.message,
    consumption: albumState.consumption,
  })
  const now = new Date()
  generatedAt.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
  generatedFlash.value = true
  setTimeout(() => { generatedFlash.value = false }, 2000)
}

async function coldRetest() {
  await retest()
  generateChecklist()
}
</script>

<style scoped>
.retest-panel {
  background: #fff;
  border: 1px solid var(--border, #cfdbd5);
  border-radius: 14px;
  padding: 18px 20px;
  margin: 0 0 18px;
  box-shadow: 0 2px 10px rgb(23 60 50 / 5%);
}
.retest-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
.retest-head h3 { margin: 0 0 6px; font-size: 18px; color: #163e32; }
.retest-sub { margin: 0; font-size: 12.5px; color: #50665e; max-width: 760px; line-height: 1.7; }
.retest-sub code, .rt-path, .ve-cache-paths code {
  background: #eef2f7; border-radius: 4px; padding: 1px 5px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; color: #175849;
}
.retest-head-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.retest-toggle {
  display: inline-flex; align-items: center; gap: 8px; min-height: 40px;
  border: 1px solid #9eafa4; background: #fff; border-radius: 999px; padding: 4px 14px 4px 8px;
  font-size: 13px; color: #344e40; cursor: pointer;
}
.retest-toggle.on { background: #eef2f7; border-color: #64748b; font-weight: 600; }
.rt-switch { width: 34px; height: 20px; border-radius: 999px; background: #b6c2bb; position: relative; transition: background 0.15s; }
.rt-knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform 0.15s; }
.retest-toggle.on .rt-switch { background: #175849; }
.retest-toggle.on .rt-knob { transform: translateX(14px); }
.retest-summary {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  margin: 14px 0; padding: 10px 14px; border-radius: 10px;
  background: #f6f9f6; border: 1px dashed #b9ccbf; font-size: 13px; color: #344e40;
}
.rs-badge { border-radius: 999px; padding: 3px 12px; font-weight: 700; font-size: 12.5px; white-space: nowrap; }
.badge-ok { background: #e7f6ec; color: #15803d; }
.badge-warn { background: #fdf3e3; color: #b45309; }
.badge-running { background: #e8f0fe; color: #1d4ed8; }
.badge-muted { background: #eef2f7; color: #475569; }
.rs-generated { margin-left: auto; font-size: 12px; color: #64748b; font-family: 'IBM Plex Mono', monospace; }
.retest-table-wrap { margin: 0; }
.retest-table th { white-space: nowrap; }
.retest-table td { vertical-align: middle; }
.rt-role { display: block; font-size: 11.5px; color: #64748b; margin-top: 2px; }
.rt-num { font-family: 'IBM Plex Mono', ui-monospace, monospace; white-space: nowrap; }
.rt-zero { display: inline-block; margin-left: 6px; font-size: 10.5px; background: #e7f6ec; color: #15803d; border-radius: 4px; padding: 0 5px; }
.rt-state { font-size: 12.5px; white-space: nowrap; }
.st-done { color: #15803d; font-weight: 600; }
.st-fetching, .st-pending { color: #1d4ed8; }
.st-error { color: #b42318; font-weight: 600; }
.st-skipped { color: #64748b; }
.rt-ok { color: #15803d; font-weight: 600; font-size: 12.5px; }
.rt-no { color: #b42318; font-weight: 600; font-size: 12.5px; }
.rt-verdict { font-size: 12.5px; }
.vt-ok { color: #15803d; font-weight: 600; }
.vt-warn { color: #b45309; font-weight: 600; }
.vt-bad { color: #b42318; font-weight: 600; }
.vt-running { color: #1d4ed8; }
.vt-muted { color: #64748b; }
.visit-evidence { margin-top: 16px; border: 1px solid #cfdbd5; border-radius: 10px; padding: 14px 16px; background: #fbfdfb; }
.visit-evidence h4 { margin: 0 0 10px; font-size: 14px; color: #163e32; }
.ve-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.ve-grid article { background: #fff; border: 1px solid #e2e8e4; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.ve-grid span { font-size: 12px; color: #64748b; }
.ve-grid strong { font-size: 17px; font-family: 'IBM Plex Mono', monospace; }
.ve-cache-paths { font-size: 12.5px; color: #50665e; margin: 10px 0 4px; word-break: break-all; }
.ve-reason { font-size: 13px; color: #344e40; margin: 8px 0 0; line-height: 1.7; }
.rt-raw { margin-top: 12px; }
.rt-raw summary { cursor: pointer; font-size: 12.5px; color: #175849; }
.rt-raw pre {
  background: #1e293b; color: #dbeafe; border-radius: 8px; padding: 12px;
  font-size: 11.5px; line-height: 1.5; overflow-x: auto; max-height: 320px; overflow-y: auto;
}
@media (max-width: 720px) {
  .retest-panel { padding: 14px; }
  .retest-head-actions .btn, .retest-toggle { min-height: 40px; }
}
</style>
