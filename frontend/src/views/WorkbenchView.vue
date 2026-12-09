<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button class="btn" data-testid="export-json" type="button" @click="exportJson">
          导出JSON
        </button>
        <button class="btn" data-testid="batch-action" type="button" @click="batchAction">
          批量确认
        </button>
        <button class="btn ghost" data-testid="reset-module" type="button" @click="resetModule">
          重置数据
        </button>
      </div>
    </header>

    <AlbumChecklistPanel v-if="meta.key === 'prefetch'" />

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <div v-if="crossModuleData" class="cross-module-panel">
      <h3>跨模块关联分析</h3>
      <div class="cross-grid">
        <article v-for="item in crossModuleData" :key="item.name" class="cross-card">
          <span class="cross-label">{{ item.name }}</span>
          <strong class="cross-value">{{ item.count }}</strong>
        </article>
      </div>
    </div>

    <div v-if="aggregationData" class="aggregation-panel">
      <h3>领域聚合摘要</h3>
      <div class="agg-grid">
        <article v-for="(value, key) in flatAggregations" :key="key" class="agg-card">
          <span class="agg-label">{{ key }}</span>
          <strong class="agg-value">{{ value }}</strong>
        </article>
      </div>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '-' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="anomalies.length" class="anomaly-panel">
      <h3>异常检测</h3>
      <ul>
        <li v-for="a in anomalies" :key="a.rowId + a.message" class="anomaly-item">{{ a.message }}</li>
      </ul>
    </div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import {
  createEntry,
  crossModuleAnalysis,
  detectAnomalies,
  downloadEntries,
  exportJSON,
  getAggregations,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  batchAction as batchActionService,
  resetModule as resetModuleService,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import AlbumChecklistPanel from '@/album/AlbumChecklistPanel.vue'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const crossModuleData = ref<{ name: string; count: number }[]>([])
const aggregationData = ref<Record<string, unknown> | null>(null)
const anomalies = ref<{ rowId: number; message: string }[]>([])

const flatAggregations = computed(() => {
  if (!aggregationData.value) return {}
  const flat: Record<string, string> = {}
  const walk = (obj: unknown, prefix: string) => {
    if (typeof obj !== 'object' || obj === null) {
      flat[prefix] = String(obj)
      return
    }
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      walk(value, prefix ? `${prefix}_${key}` : key)
    }
  }
  walk(aggregationData.value, '')
  return Object.fromEntries(Object.entries(flat).slice(0, 8))
})

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出CSV失败'
  }
}

async function exportJson() {
  errorMessage.value = ''
  try {
    const json = exportJSON(meta.key, filters.value)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${meta.key}.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出JSON失败'
  }
}

async function batchAction() {
  errorMessage.value = ''
  try {
    const action = meta.actions[0]
    const result = batchActionService(meta.key, action)
    errorMessage.value = result.successCount > 0 ? `批量操作完成，成功${result.successCount}条` : '批量操作失败'
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批量操作失败'
  }
}

async function resetModule() {
  errorMessage.value = ''
  if (!confirm(`确认重置${meta.name}所有数据？`)) return
  try {
    resetModuleService(meta.key)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '重置失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function loadCrossModuleData() {
  try {
    const analysis = crossModuleAnalysis()
    const item = analysis.find(a => a.key === meta.key)
    if (item && item.crossCheckCount > 0) {
      crossModuleData.value = analysis
        .filter(a => a.key !== meta.key && a.crossCheckCount > 0)
        .slice(0, 6)
        .map(a => ({ name: a.name, count: a.crossCheckCount }))
    }
  } catch { /* ignore */ }
}

async function loadAggregations() {
  try {
    aggregationData.value = getAggregations(meta.key)
  } catch { /* ignore */ }
}

async function loadAnomalies() {
  try {
    anomalies.value = detectAnomalies(meta.key)
  } catch { /* ignore */ }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    await Promise.all([loadCrossModuleData(), loadAggregations(), loadAnomalies()])
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

function handleLedgerUpdated() {
  // 图册复测清单 / 报告由预取协调器写入台账后，刷新预加载项表格。
  if (props.moduleKey === 'prefetch') void reload()
}

onMounted(() => {
  void reload()
  window.addEventListener('album-retest-ledger-updated', handleLedgerUpdated)
})

onUnmounted(() => {
  window.removeEventListener('album-retest-ledger-updated', handleLedgerUpdated)
})
</script>

<style scoped>
.cross-module-panel, .aggregation-panel, .anomaly-panel {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.cross-module-panel h3, .aggregation-panel h3, .anomaly-panel h3 {
  margin: 0 0 12px;
  font-size: 14px;
  color: #475569;
}
.cross-grid, .agg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}
.cross-card, .agg-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  padding: 10px 14px;
  text-align: center;
}
.cross-label, .agg-label {
  display: block;
  font-size: 12px;
  color: #64748b;
  margin-bottom: 4px;
}
.cross-value, .agg-value {
  display: block;
  font-size: 18px;
  font-weight: 700;
  color: #0f172a;
}
.anomaly-item {
  color: #dc2626;
  font-size: 13px;
  padding: 4px 0;
}
.page-actions button {
  margin-right: 6px;
}
</style>