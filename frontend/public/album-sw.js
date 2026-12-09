/*
 * 路线图册（现场路线图册 / 沿线剖面）预取 Service Worker。
 *
 * 作用：
 *  - 工作台空闲预取把 /desk.html、/desk.js、/profile.js（生产构建下为
 *    /assets/desk-*.js、/assets/profile-*.js 等带哈希产物）写入 Cache Storage；
 *  - 用户经既有 <a href="/desk.html"> 整页跳转到图册后，图册面板的文档、入口脚本与
 *    沿线剖面脚本一律缓存优先，点击「查看沿线剖面」时不再产生 320ms 量级的网络往返；
 *  - 缓存是否真实保有资源，可在浏览器里用 caches.open('perf-desk-album-v1').keys() 核对。
 *
 * 该文件同时被 Vite dev（public 目录原样 serving）与生产构建（复制到 dist 根目录）使用。
 */
const CACHE_NAME = 'perf-desk-album-v1'
const CACHE_PREFIX = 'perf-desk-album-'

// 图册面板自身的资源路径特征。开发态是根目录源文件，构建态是 assets 下的哈希产物。
const ALBUM_PATH_RULES = [
  (pathname) => pathname === '/desk.html',
  (pathname) => pathname === '/desk.js',
  (pathname) => pathname === '/profile.js',
  (pathname) => pathname.startsWith('/assets/desk-') && pathname.endsWith('.js'),
  (pathname) => pathname.startsWith('/assets/profile-') && pathname.endsWith('.js'),
]

function isAlbumResource(url) {
  if (url.origin !== self.location.origin) return false
  return ALBUM_PATH_RULES.some((rule) => {
    try {
      return rule(url.pathname)
    } catch {
      return false
    }
  })
}

self.addEventListener('install', (event) => {
  // 立即激活，保证工作台注册后就能接管随后的 /desk.html 跳转。
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (!isAlbumResource(url)) return // 非图册资源（含 Vite HMR、工作台模块）一律直通

  // 工作台空闲预取自己带 X-Album-Prefetch 标记：让请求直接走网络，
  // 以便 ResourceTiming / 浏览器网络观察拿到真实传输字节与耗时；
  // 预取协调器会自行把响应写入 Cache Storage。
  if (request.headers.get('x-album-prefetch') === '1') return

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      const cached = await cache.match(request)
      if (cached) {
        // 缓存命中：这正是预取要保证的「跨页面跳转后仍在缓存中」。
        return cached
      }
      try {
        const network = await fetch(request)
        if (network && network.ok) {
          // 运行期首次访问（例如未经过工作台预取直接打开图册）也顺手入缓存。
          cache.put(request, network.clone()).catch(() => {})
        }
        return network
      } catch (error) {
        const fallback = await cache.match(request)
        if (fallback) return fallback
        throw error
      }
    })(),
  )
})

// 允许页面主动清空图册缓存后做「冷启动复测」。
self.addEventListener('message', (event) => {
  const data = event.data || {}
  if (data.type === 'ALBUM_CACHE_CLEAR') {
    event.waitUntil(
      caches.delete(CACHE_NAME).then(() => {
        event.source?.postMessage?.({ type: 'ALBUM_CACHE_CLEARED', ok: true })
      }),
    )
  }
  if (data.type === 'ALBUM_CACHE_KEYS') {
    event.waitUntil(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.keys())
        .then((requests) =>
          event.source?.postMessage?.({
            type: 'ALBUM_CACHE_KEYS',
            keys: requests.map((req) => new URL(req.url).pathname),
          }),
        )
        .catch(() => {}),
    )
  }
})
