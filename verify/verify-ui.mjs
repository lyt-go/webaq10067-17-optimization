// UI 交互与回归：复测清单按钮、冷启动复测、省流开关（UI 路径）、既有模块动作。
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
const page = await context.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e)))
const checks = []
const check = (name, cond, detail) => { checks.push({ name, pass: !!cond, detail }); console.log(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail ?? null)}`) }

await page.goto(`${BASE}/prefetch`, { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.waitForSelector('[data-testid="album-retest-checklist"]', { timeout: 30000 })
await page.waitForFunction(() => { const rows = [...document.querySelectorAll('[data-testid="retest-item"]')]; return rows.length === 3 && rows.every(tr => tr.dataset.verdict === 'pass') }, null, { timeout: 30000, polling: 100 })
const runIdBefore = await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot().runId)
check('UI: /prefetch 直接进入时空闲预取自动完成且三项通过', true, { runIdBefore })

// 生成复测清单按钮
await page.click('[data-testid="retest-generate"]')
await page.waitForSelector('[data-testid="retest-generated-at"]', { timeout: 5000 })
const genText = await page.textContent('[data-testid="retest-generated-at"]')
check('UI: 点击「生成复测清单」显示台账同步时间', /台账同步于/.test(genText ?? ''), { genText })
const codesInTable = await page.evaluate(() => {
  const table = [...document.querySelectorAll('section[data-module="prefetch"] table.data-table')].find(t => t.textContent.includes('登记编号'))
  return ['PREF-2001', 'PREF-2002', 'PREF-2003'].every(c => table.textContent.includes(c))
})
check('UI: 生成后预加载项表格含三条台账编号', codesInTable)

// 清缓存冷启动复测（会重新走真实传输；dev 下无节流时很快）
await page.click('[data-testid="retest-cold"]')
await page.waitForFunction((before) => {
  const s = window.__ALBUM_PREFETCH__.snapshot()
  return s.phase === 'settled' && s.verdict === 'success' && s.runId !== before
}, runIdBefore, { timeout: 30000, polling: 100 })
const cold = await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot())
const cacheAfterCold = await page.evaluate(async () => (await (await caches.open('perf-desk-album-v1')).keys()).map(r => new URL(r.url).pathname))
check('UI: 「清缓存冷启动复测」产生新运行并重新写入缓存', cold.runId !== runIdBefore && cold.resources.every(r => r.cached) && ['/desk.html', '/desk.js', '/profile.js'].every(p => cacheAfterCold.includes(p)), { newRun: cold.runId, cacheAfterCold })

// 面板内省流开关（UI 路径，非 init script）
await page.click('[data-testid="saver-mode-toggle-panel"]')
await page.waitForFunction(() => document.querySelector('[data-testid="saver-mode-toggle-panel"]').getAttribute('aria-checked') === 'true', null, { timeout: 5000 })
const modeStored = await page.evaluate(() => localStorage.getItem('perf-profile-desk:album-mode'))
const summarySaver = await page.textContent('[data-testid="retest-summary"]')
check('UI: 面板省流开关持久化并切换摘要', modeStored === 'saver' && /省流模式/.test(summarySaver ?? ''), { modeStored, summarySaver: summarySaver?.replace(/\s+/g, ' ').trim() })
// 切回普通网络会触发新预取
await page.click('[data-testid="saver-mode-toggle-panel"]')
await page.waitForFunction(() => localStorage.getItem('perf-profile-desk:album-mode') === 'normal', null, { timeout: 5000 })
await page.waitForFunction(() => { const s = window.__ALBUM_PREFETCH__.snapshot(); return s.mode === 'normal' && s.phase === 'settled' && s.verdict === 'success' }, null, { timeout: 30000, polling: 100 })
check('UI: 切回普通网络后自动恢复预取成功', true, { mode: await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot().mode) })

// 回归：既有「剖析剖面」模块的行动作仍可用（WorkbenchView 集成未破坏）
await page.click('[data-testid="nav-entry-profile"]')
await page.waitForSelector('[data-module="profile"] .data-table', { timeout: 10000 })
const beforeStatus = await page.getAttribute('[data-testid="row-1"]', 'data-status')
await page.click('[data-testid="action-1-确认剖面"]')
await page.waitForFunction(() => document.querySelector('[data-testid="row-1"]')?.getAttribute('data-status') === '已确认', null, { timeout: 10000 })
const afterStatus = await page.getAttribute('[data-testid="row-1"]', 'data-status')
check('回归: 剖析剖面行「确认剖面」动作正常流转', beforeStatus !== '已确认' && afterStatus === '已确认', { beforeStatus, afterStatus })

// 回归：导出按钮可点击且不报错（下载事件）
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.click('[data-testid="export"]'),
])
check('回归: 导出预加载/剖面 CSV 触发下载', Boolean(download), { filename: download?.suggestedFilename() })

check('全程无未捕获页面错误', pageErrors.length === 0, { pageErrors: pageErrors.slice(0, 5) })

await browser.close()
const failed = checks.filter(c => !c.pass)
console.log(`\n===== UI/回归：${checks.length - failed.length}/${checks.length} 通过 =====`)
if (failed.length) { for (const f of failed) console.log('FAIL:', f.name, JSON.stringify(f.detail)); process.exit(1) }
