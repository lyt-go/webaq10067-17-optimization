<template>
  <section
    class="album-prefetch-bar"
    data-testid="album-prefetch-status"
    :data-phase="albumState.phase"
    :data-mode="albumState.mode"
    :data-verdict="albumState.verdict"
  >
    <div class="apb-left">
      <span class="apb-dot" :class="dotClass" data-testid="album-prefetch-dot" />
      <div class="apb-text">
        <strong>路线图册 · 沿线剖面预取</strong>
        <span class="apb-state" data-testid="album-prefetch-phase">{{ phaseLabel }}</span>
        <span v-if="albumState.message" class="apb-message" data-testid="album-prefetch-message">{{ albumState.message }}</span>
      </div>
    </div>

    <div class="apb-progress" data-testid="album-prefetch-progress">
      <span v-for="r in albumState.resources" :key="r.key" class="apb-chip" :data-state="r.state" :data-path="r.path" :title="r.error ?? ''">
        {{ r.label }}<em>{{ chipText(r) }}</em>
      </span>
    </div>

    <div class="apb-actions">
      <button
        type="button"
        class="apb-toggle"
        data-testid="saver-mode-toggle"
        role="switch"
        :aria-checked="albumState.mode === 'saver'"
        :class="{ on: albumState.mode === 'saver' }"
        @click="toggleMode"
      >
        <span class="apb-switch" aria-hidden="true"><span class="apb-knob" /></span>
        省流模式{{ albumState.mode === 'saver' ? '已开' : '关' }}
      </button>
      <button type="button" class="btn apb-btn" data-testid="prefetch-now" :disabled="albumState.phase === 'running'" @click="runNow">
        {{ albumState.phase === 'running' ? '预取中…' : '立即预取' }}
      </button>
      <RouterLink class="btn apb-btn link-like" to="/prefetch" data-testid="goto-retest-checklist">复测清单</RouterLink>
      <a class="btn apb-btn primary-like" href="/desk.html" data-testid="status-album-entry">打开路线图册</a>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { albumState, setMode, startManual } from './album-actions'

const phaseLabel = computed(() => {
  if (albumState.mode === 'saver' || albumState.phase === 'skipped') return '省流模式：不预取'
  switch (albumState.phase) {
    case 'running': {
      const done = albumState.resources.filter((r) => r.state === 'done').length
      return `空闲预取中 ${done}/${albumState.resources.length}`
    }
    case 'settled':
      return albumState.verdict === 'success'
        ? `预取就绪（${albumState.resources.every((r) => r.cached) ? '缓存已保有' : '部分缓存'}）`
        : '预取结束（见复测清单）'
    default:
      return '待空闲预取'
  }
})

const dotClass = computed(() => ({
  'is-running': albumState.phase === 'running',
  'is-success': albumState.phase === 'settled' && albumState.verdict === 'success',
  'is-warn': albumState.phase === 'settled' && albumState.verdict !== 'success',
  'is-saver': albumState.mode === 'saver' || albumState.phase === 'skipped',
}))

function chipText(r: (typeof albumState.resources)[number]): string {
  if (r.state === 'fetching') return '传输中'
  if (r.state === 'done') return r.cached ? `已缓存 ${r.durationMs ?? ''}ms` : `已完成 ${r.durationMs ?? ''}ms`
  if (r.state === 'error') return '失败'
  if (r.state === 'skipped') return '省流跳过'
  return '等待'
}

function toggleMode() {
  setMode(albumState.mode === 'saver' ? 'normal' : 'saver')
}

function runNow() {
  void startManual()
}
</script>

<style scoped>
.album-prefetch-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  background: linear-gradient(180deg, #ffffff, #f3f8f4);
  border: 1px solid var(--border, #cfdbd5);
  border-left: 4px solid #175849;
  border-radius: 12px;
  padding: 12px 16px;
  margin: 0 0 18px;
  box-shadow: 0 1px 2px rgb(23 60 50 / 6%);
}
.apb-left { display: flex; align-items: center; gap: 10px; min-width: 240px; }
.apb-dot { width: 12px; height: 12px; border-radius: 50%; background: #94a3b8; flex: none; }
.apb-dot.is-running { background: #2563eb; box-shadow: 0 0 0 4px rgb(37 99 235 / 15%); animation: apb-pulse 1s infinite; }
.apb-dot.is-success { background: #16a34a; }
.apb-dot.is-warn { background: #d97706; }
.apb-dot.is-saver { background: #64748b; }
@keyframes apb-pulse { 50% { opacity: 0.45; } }
.apb-text { display: flex; flex-direction: column; gap: 2px; }
.apb-text strong { font-size: 13.5px; color: #163e32; }
.apb-state { font-size: 12.5px; color: #175849; font-weight: 600; }
.apb-message { font-size: 12px; color: #50665e; }
.apb-progress { display: flex; gap: 8px; flex-wrap: wrap; flex: 1; }
.apb-chip {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 12px; color: #344e40; background: #e6ede7;
  border: 1px solid #cfdbd5; border-radius: 999px; padding: 4px 10px;
}
.apb-chip em { font-style: normal; color: #50665e; font-family: 'IBM Plex Mono', monospace; font-size: 11px; }
.apb-chip[data-state='fetching'] { background: #e8f0fe; border-color: #bcd0f5; }
.apb-chip[data-state='done'] { background: #e7f6ec; border-color: #bfe3cb; }
.apb-chip[data-state='error'] { background: #fdecec; border-color: #f3c2c2; }
.apb-chip[data-state='skipped'] { background: #eef2f7; }
.apb-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.apb-btn { min-height: 36px; padding: 6px 12px; font-size: 13px; text-decoration: none; display: inline-flex; align-items: center; }
.apb-btn.link-like { background: #fff; color: #175849; }
.apb-btn.primary-like { background: #175849; border-color: #175849; color: #fff; }
.apb-toggle {
  display: inline-flex; align-items: center; gap: 8px; min-height: 36px;
  border: 1px solid #9eafa4; background: #fff; border-radius: 999px;
  padding: 4px 12px 4px 8px; font-size: 13px; color: #344e40; cursor: pointer;
}
.apb-toggle.on { background: #eef2f7; border-color: #64748b; color: #1f2937; font-weight: 600; }
.apb-switch { width: 34px; height: 20px; border-radius: 999px; background: #b6c2bb; position: relative; transition: background 0.15s; }
.apb-knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform 0.15s; box-shadow: 0 1px 2px rgb(0 0 0 / 25%); }
.apb-toggle.on .apb-switch { background: #175849; }
.apb-toggle.on .apb-knob { transform: translateX(14px); }
@media (max-width: 720px) {
  .album-prefetch-bar { gap: 10px; }
  .apb-progress { order: 3; width: 100%; }
}
</style>
