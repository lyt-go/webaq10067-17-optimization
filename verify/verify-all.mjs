// 端到端核对脚本：按任务叙述跑两个场景，所有结论都来自同一次真实浏览器观察。
//   A. 普通网络：空闲预取 -> 刚启动就切到另一个工作台入口（不得阻塞/回退）
//      -> 入口可用后回图册点剖面 -> 核对等待时长 / Cache Storage 保有 / 报告成败
//      -> /prefetch 复测清单与实际传输对账 -> /report 报告记录核对
//   B. 省流模式：进图册前不得有任何 profile/图册面板传输；进图册后点击才加载剖面。
//
// 运行：LD_LIBRARY_PATH=<chrome libs> node verify-all.mjs
import { chromium } from 'playwright'
import fs from 'node:fs'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const LATENCY = Number(process.env.LATENCY_MS || 320)
const ONLY = process.env.ONLY || 'ALL'
const CHROME_LAUNCH = {
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
}

const results = { startedAt: new Date().toISOString(), base: BASE, latencyMs: LATENCY, scenarios: {} }
const checks = []
function check(group, name, cond, detail) {
  const row = { group, name, pass: Boolean(cond), detail: detail ?? null }
  checks.push(row)
  console.log(`${cond ? 'PASS' : 'FAIL'} [${group}] ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`)
}

function attachNetworkLog(context, bucket) {
  context.on('request', (req) => {
    const u = new URL(req.url())
    if (u.origin === BASE || u.hostname === '127.0.0.1') {
      bucket.requests.push({ method: req.method(), path: u.pathname + (u.search || ''), type: req.resourceType(), at: Date.now() })
    }
  })
  context.on('response', (res) => {
    const u = new URL(res.url())
    if (u.hostname === '127.0.0.1') {
      bucket.responses.push({
        path: u.pathname + (u.search || ''),
        status: res.status(),
        fromSW: typeof res.fromServiceWorker === 'function' ? res.fromServiceWorker() : false,
        at: Date.now(),
      })
    }
  })
}

async function throttle(page, latency = LATENCY) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  return cdp
}

const ALBUM_PATHS = ['/desk.html', '/desk.js', '/profile.js']
function albumHits(bucket, phase) {
  const prefix = phase?.from
  return bucket.requests.filter((r) => ALBUM_PATHS.some((p) => r.path === p || r.path.startsWith(p + '?')))
}

async function scenarioA(browser) {
  const group = 'A-普通网络并发与迟到预取'
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const net = { requests: [], responses: [] }
  attachNetworkLog(context, net)
  const page = await context.newPage()
  await throttle(page)
  const t0 = Date.now()

  // 从 about:blank 已挂好节流，再打开工作台，保证空闲预取在 320ms 延迟下发生。
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('[data-testid="album-prefetch-status"]', { timeout: 30000 })
  await page.waitForFunction(() => Boolean(window.__ALBUM_PREFETCH__), null, { timeout: 10000 })

  // 等待空闲预取「刚开始」（running + 至少一条资源进入 fetching/done）。
  let startObservedAt = null
  try {
    await page.waitForFunction(() => {
      const s = window.__ALBUM_PREFETCH__?.snapshot()
      return s && s.phase === 'running' && s.resources.some((r) => r.state !== 'pending')
    }, null, { timeout: 15000, polling: 30 })
    startObservedAt = Date.now()
  } catch {
    // 可能极快完成；继续用快照判断
  }
  const stateAtSwitch = await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot())
  console.log('A: 切换前预取状态', JSON.stringify({ phase: stateAtSwitch.phase, verdict: stateAtSwitch.verdict, resources: stateAtSwitch.resources.map(r => [r.path, r.state]) }))

  // 用户转而点击另一个工作台入口：剖析剖面（/profile）。
  const clickEntryAt = Date.now()
  await page.click('[data-testid="nav-entry-profile"]')
  let entryReadyMs = null
  try {
    await page.waitForSelector('[data-module="profile"] .data-table', { timeout: 10000 })
    entryReadyMs = Date.now() - clickEntryAt
  } catch (e) {
    entryReadyMs = -1
  }
  const urlAfterClick = new URL(page.url()).pathname
  check(group, '新点的工作台入口在 3s 内可办理（不被预取阻塞）', entryReadyMs >= 0 && entryReadyMs < 3000, { entryReadyMs, urlAfterClick })
  check(group, '点击后路由确实进入 /profile', urlAfterClick === '/profile', { urlAfterClick })

  // 等预取整体落定（含迟到完成）。
  let run = null
  try {
    run = await page.evaluate(async () => {
      try { await window.__ALBUM_PREFETCH__.whenSettled(30000) } catch (e) {
        return { __timeout: String(e), ...window.__ALBUM_PREFETCH__.snapshot() }
      }
      return window.__ALBUM_PREFETCH__.snapshot()
    })
  } catch (e) { run = { __fatal: String(e) } }
  const swControlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller) || window.__ALBUM_PREFETCH__.getState().swControlled)

  // 再等 1s，让「迟到的预取」回调全部落地，确认当前页面不退回。
  await page.waitForTimeout(1000)
  const urlAfterLate = new URL(page.url()).pathname
  const profileStillThere = await page.locator('[data-module="profile"] .data-table').count()
  check(group, '迟到预取完成后已选择的页面不退回（仍在 /profile 且表格在）', urlAfterLate === '/profile' && profileStillThere > 0, { urlAfterLate, profileStillThere })
  check(group, '预取运行最终成功（三资源真实完成且缓存复核）', run?.verdict === 'success' && run.resources?.length === 3 && run.resources.every(r => r.state === 'done' && r.cached && r.httpStatus === 200),
    { verdict: run?.verdict, message: run?.message, resources: run?.resources?.map(r => ({ path: r.path, state: r.state, ms: r.durationMs, bytes: r.transferSize, cached: r.cached, status: r.httpStatus })) })
  check(group, 'Service Worker 已接管（跨页缓存复用前提）', Boolean(swControlled), { swControlled })

  // 预取阶段实际网络传输（工作台页面发出的三个面板请求）。
  const prefetchRequests = net.requests.filter(r => ALBUM_PATHS.some(p => r.path === p))
  check(group, '工作台空闲阶段确实发出图册三资源传输（desk.html/desk.js/profile.js）',
    ['/desk.html', '/desk.js', '/profile.js'].every(p => prefetchRequests.some(r => r.path === p)),
    { paths: prefetchRequests.map(r => r.path) })

  // 回图册：走既有整页跳转入口（index.html 里的原始链接）。
  const albumClickAt = Date.now()
  await Promise.all([
    page.waitForURL('**/desk.html', { timeout: 15000 }),
    page.click('[data-testid="album-entry"]'),
  ])
  await page.waitForSelector('#open', { state: 'visible', timeout: 15000 })
  const albumNavMs = Date.now() - albumClickAt

  // 同一次浏览器观察：点击剖面并计时（与 baseline.mjs 同口径）。
  const clickStart = await page.evaluate(() => performance.now())
  await page.click('#open')
  let expandMs = null
  try {
    await page.waitForFunction(() => document.querySelectorAll('#profile ol li').length === 3, null, { timeout: 15000, polling: 16 })
    const clickEnd = await page.evaluate(() => performance.now())
    expandMs = Math.round(clickEnd - clickStart)
  } catch { expandMs = -1 }
  const renderedRows = await page.locator('#profile ol li').allTextContents()
  const timingLine = await page.textContent('#profile-timing').catch(() => '')
  await page.waitForFunction(() => Boolean(window.__ALBUM_ALBUM__?.latest), null, { timeout: 5000 }).catch(() => {})
  const albumApi = await page.evaluate(() => window.__ALBUM_ALBUM__?.getLatest?.() ?? null)

  const cachePaths = await page.evaluate(async () => {
    if (typeof caches === 'undefined') return []
    const c = await caches.open('perf-desk-album-v1')
    return (await c.keys()).map(r => new URL(r.url).pathname)
  })
  const albumTimings = await page.evaluate(() =>
    performance.getEntriesByType('resource')
      .filter(e => ['/desk.html', '/desk.js', '/profile.js'].includes(new URL(e.name).pathname))
      .map(e => ({ path: new URL(e.name).pathname, duration: Math.round(e.duration), transferSize: e.transferSize, encoded: e.encodedBodySize })))
  const swControllerOnAlbum = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller))

  check(group, '图册点击剖面后三段路线正确渲染', renderedRows.length === 3 && renderedRows[0].includes('北坡'), { renderedRows })
  check(group, '优化后剖面展开显著快于基线 431ms（< 150ms，缓存复用）', expandMs > 0 && expandMs < 150, { expandMs, baselineMs: 431, timingLine })
  check(group, '图册页 Service Worker 控制中', swControllerOnAlbum, { swControllerOnAlbum })
  check(group, 'Cache Storage 中确实保有三资源', ['/desk.html', '/desk.js', '/profile.js'].every(p => cachePaths.includes(p)), { cachePaths })
  const profileTiming = albumTimings.find(t => t.path === '/profile.js')
  check(group, '图册侧 profile.js 为缓存零传输（transferSize=0 或 SW 应答极快）',
    Boolean(profileTiming) && (profileTiming.transferSize === 0 || profileTiming.duration < 120),
    { profileTiming, albumTimings })
  check(group, '图册运行时回写了同次访问记录（window.__ALBUM_ALBUM__）', Boolean(albumApi), { albumApi: albumApi ? { expandMs: albumApi.expandMs, profileCachePresent: albumApi.profileCachePresent, profileZeroTransfer: albumApi.profileZeroTransfer, cachePaths: albumApi.cachePaths } : null })
  check(group, '图册计时行明确给出预取报告结论（可计成功）', /预取报告结论：可计成功/.test(timingLine ?? ''), { timingLine })

  // 台账 localStorage（跨整页跳转共享）。
  const ledgerOnDesk = await page.evaluate(() => JSON.parse(localStorage.getItem('perf-profile-desk:album-retest:v1') || 'null'))
  const entriesOnDesk = await page.evaluate(() => JSON.parse(localStorage.getItem('perf-profile-desk:entries') || 'null'))
  const reportRowOnDesk = entriesOnDesk?.report?.find(r => String(r['登记编号']) === 'REPO-2001')
  check(group, '复测台账文件记录了本次运行与图册访问', Boolean(ledgerOnDesk?.latestRun && ledgerOnDesk?.visits?.length),
    { runVerdict: ledgerOnDesk?.latestRun?.verdict, visitExpand: ledgerOnDesk?.visits?.at(-1)?.expandMs })
  check(group, '性能报告模块已写入图册预取复测报告且结论为可计成功',
    Boolean(reportRowOnDesk) && String(reportRowOnDesk['附注']).includes('可以'),
    { status: reportRowOnDesk?.status, note: reportRowOnDesk?.['附注'] })

  // 到 /prefetch 核对复测清单面板与标准表格。
  await page.goto(`${BASE}/prefetch`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('[data-testid="album-retest-checklist"]', { timeout: 15000 })
  // 等待台账水合 / 可能的暖复跑落定：三项都进入终态结论。
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('[data-testid="retest-item"]')]
    const terminal = ['pass', 'saver-skip', 'fail', 'cache-missing', 'late-consume']
    return rows.length === 3 && rows.every((tr) => terminal.includes(tr.dataset.verdict))
  }, null, { timeout: 20000, polling: 100 })
  await page.waitForSelector('[data-testid="consumption-verdict"][data-counts-success="true"]', { timeout: 10000 }).catch(() => {})
  const checklist = await page.evaluate(() => [...document.querySelectorAll('[data-testid="retest-item"]')].map(tr => ({
    key: tr.dataset.key, path: tr.dataset.path, state: tr.dataset.state, verdict: tr.dataset.verdict,
    duration: tr.querySelector('[data-testid="retest-duration"]')?.textContent?.trim(),
    transfer: tr.querySelector('[data-testid="retest-transfer"]')?.textContent?.trim(),
    cache: tr.querySelector('[data-testid="retest-cache"]')?.textContent?.trim(),
    conclusion: tr.querySelector('[data-testid="retest-verdict"]')?.textContent?.trim(),
  })))
  const summary = await page.locator('[data-testid="retest-summary"]').textContent()
  const consumptionDom = await page.locator('[data-testid="consumption-verdict"]').textContent().catch(() => null)
  const tableHasCodes = await page.evaluate(() => {
    // 工作台模块表格（含登记编号列）；清单面板自带的表格不含 PREF 编号。
    const table = [...document.querySelectorAll('section[data-module="prefetch"] table.data-table')]
      .find((t) => t.textContent.includes('登记编号'))
    const text = table?.textContent || ''
    return {
      found: Boolean(table),
      p2001: text.includes('PREF-2001'), p2002: text.includes('PREF-2002'), p2003: text.includes('PREF-2003'),
      paths: ['/desk.html', '/desk.js', '/profile.js'].map(p => text.includes(p)),
    }
  })
  check(group, '复测清单列出 3 个与图册面板一致的资源路径', checklist.length === 3 && ['/desk.html', '/desk.js', '/profile.js'].every(p => checklist.some(c => c.path === p)), { checklist })
  check(group, '清单每项结论为通过（传输与缓存一致）', checklist.every(c => c.verdict === 'pass'), { verdicts: checklist.map(c => [c.path, c.verdict, c.duration, c.transfer, c.conclusion]) })
  check(group, '清单记录了真实传输字节（与网络观察可对账，非 0B 误报）', checklist.every(c => /B/.test(c.transfer ?? '') && !/^0 B/.test(c.transfer ?? '')), { transfers: checklist.map(c => [c.path, c.transfer]) })
  check(group, '预加载项标准表格包含 PREF-2001/2002/2003 台账行与路径', tableHasCodes.found && tableHasCodes.p2001 && tableHasCodes.p2002 && tableHasCodes.p2003 && tableHasCodes.paths.every(Boolean), tableHasCodes)
  check(group, '清单摘要与消费核对显示预取可计成功', /复测通过|可计成功/.test(summary) && consumptionDom?.includes('可以'), { summary: summary?.replace(/\s+/g, ' ').trim(), consumptionDom: consumptionDom?.replace(/\s+/g, ' ').trim() })

  // 到 /report 核对报告记录（等待协调器水合 + 表格刷新到含消费结论的版本）。
  await page.goto(`${BASE}/report`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('[data-module="report"] .data-table', { timeout: 15000 })
  await page.waitForFunction(() =>
    (document.querySelector('[data-module="report"]')?.textContent ?? '').includes('预取能否算作成功：可以'),
  null, { timeout: 20000, polling: 200 }).catch(() => {})
  const reportDom = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-module="report"] .data-table tbody tr')]
    const hit = rows.find(tr => tr.textContent.includes('图册沿线剖面预取复测报告'))
    return hit ? hit.textContent.replace(/\s+/g, ' ').trim().slice(0, 800) : null
  })
  check(group, '性能报告页面可见图册预取复测报告且记录成功结论', Boolean(reportDom) && reportDom.includes('预取能否算作成功：可以'), { reportDom })

  results.scenarios.A = {
    elapsedMs: Date.now() - t0,
    entryReadyMs, urlAfterClick, urlAfterLate,
    run: run ? { verdict: run.verdict, phase: run.phase, message: run.message, resources: run.resources } : null,
    prefetchRequests: prefetchRequests.map(r => ({ path: r.path, at: r.at - t0 })),
    album: { expandMs, renderedRows, timingLine, albumNavMs, cachePaths, albumTimings, swControllerOnAlbum, albumApi },
    checklist, summary: summary?.replace(/\s+/g, ' ').trim(), consumptionDom, tableHasCodes, reportDom,
    network: net,
  }
  await context.close()
}

async function scenarioB(browser) {
  const group = 'B-省流模式'
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  // 在任何页面脚本前写入省流偏好（等价于用户在界面打开省流开关后的持久化）。
  await context.addInitScript(() => {
    try { localStorage.setItem('perf-profile-desk:album-mode', 'saver') } catch {}
  })
  const net = { requests: [], responses: [] }
  attachNetworkLog(context, net)
  const page = await context.newPage()
  await throttle(page, LATENCY)
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('[data-testid="album-prefetch-status"]', { timeout: 30000 })
  await page.waitForFunction(() => Boolean(window.__ALBUM_PREFETCH__), null, { timeout: 10000 })
  await page.waitForTimeout(2500) // 覆盖 idle 调度窗口，确认没有任何预取传输
  const state = await page.evaluate(() => window.__ALBUM_PREFETCH__.snapshot())
  const modeAttr = await page.locator('[data-testid="album-prefetch-status"]').getAttribute('data-mode')
  const albumReqsBeforeVisit = net.requests.filter(r => ALBUM_PATHS.some(p => r.path === p))
  const profileReqsBeforeVisit = net.requests.filter(r => r.path === '/profile.js')
  check(group, '协调器处于省流模式且跳过预取', state.mode === 'saver' && state.phase === 'skipped' && modeAttr === 'saver', { mode: state.mode, phase: state.phase, modeAttr })
  check(group, '用户去图册前没有 /profile.js 传输', profileReqsBeforeVisit.length === 0, { profileReqs: profileReqsBeforeVisit })
  check(group, '用户去图册前没有图册面板三资源传输', albumReqsBeforeVisit.length === 0, { albumReqs: albumReqsBeforeVisit.map(r => r.path) })

  // 界面开关也应同步为开启。
  const toggleAria = await page.locator('[data-testid="saver-mode-toggle"]').getAttribute('aria-checked')
  check(group, '工作台省流开关 aria-checked=true', toggleAria === 'true', { toggleAria })

  // 真正进入图册（既有跳转）。
  await Promise.all([
    page.waitForURL('**/desk.html', { timeout: 15000 }),
    page.click('[data-testid="album-entry"]'),
  ])
  await page.waitForSelector('#open', { visible: true, timeout: 15000 })
  await page.waitForTimeout(500)
  const profileReqsAtAlbumOpen = net.requests.filter(r => r.path === '/profile.js')
  check(group, '图册页面打开后、点击剖面按钮前仍无 /profile.js 传输（省流不预取剖面）', profileReqsAtAlbumOpen.length === 0, { profileReqs: profileReqsAtAlbumOpen })
  const deskReqs = net.requests.filter(r => r.path === '/desk.html' || r.path === '/desk.js').map(r => r.path)
  check(group, '图册自身文档与入口脚本按原链路正常加载', deskReqs.includes('/desk.html') && deskReqs.includes('/desk.js'), { deskReqs })

  // 点击剖面：此时才允许产生 profile 传输，功能正常渲染。
  const clickStart = await page.evaluate(() => performance.now())
  await page.click('#open')
  let expandMs = -1
  try {
    await page.waitForFunction(() => document.querySelectorAll('#profile ol li').length === 3, null, { timeout: 15000, polling: 16 })
    const clickEnd = await page.evaluate(() => performance.now())
    expandMs = Math.round(clickEnd - clickStart)
  } catch {}
  const profileReqsAfterClick = net.requests.filter(r => r.path === '/profile.js')
  const rows = await page.locator('#profile ol li').count()
  check(group, '点击剖面后才发起 /profile.js 传输且三段渲染成功', profileReqsAfterClick.length >= 1 && rows === 3 && expandMs > 0, { profileReqs: profileReqsAfterClick.map(r => ({ path: r.path, at: r.at })), rows, expandMs })
  const timing = await page.textContent('[data-testid="profile-timing"]').catch(() => '')
  check(group, '图册计时行如实显示网络加载（非缓存）', /网络加载/.test(timing ?? ''), { timing })

  results.scenarios.B = { state: { mode: state.mode, phase: state.phase }, expandMs, rows, timing, network: net }
  await context.close()
}

const browser = await chromium.launch(CHROME_LAUNCH)
try {
  if (ONLY === 'ALL' || ONLY === 'A') await scenarioA(browser)
  if (ONLY === 'ALL' || ONLY === 'B') await scenarioB(browser)
} catch (e) {
  console.error('SCENARIO FATAL', e)
  results.fatal = String(e && e.stack || e)
} finally {
  await browser.close()
}

const failed = checks.filter(c => !c.pass)
results.summary = { total: checks.length, passed: checks.length - failed.length, failed: failed.length, failures: failed }
fs.writeFileSync('/workspace/verify/result-all.json', JSON.stringify(results, null, 2))
console.log(`\n===== 核对结果：${results.summary.passed}/${results.summary.total} 通过，${failed.length} 失败 =====`)
if (failed.length) {
  console.log('失败项：')
  for (const f of failed) console.log(` - [${f.group}] ${f.name} :: ${JSON.stringify(f.detail)}`)
  process.exit(1)
}
