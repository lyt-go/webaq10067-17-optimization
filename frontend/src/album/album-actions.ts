/** 组件层使用的图册预取动作门面，避免组件直接依赖协调器内部。 */
import {
  albumState,
  retestCold,
  setAlbumMode,
  whenSettled,
  clearAlbumCache,
} from './prefetch-coordinator'
import type { AlbumMode, AlbumSnapshot, PrefetchRunSnapshot } from './contract'

export { albumState }
export type { AlbumMode, AlbumSnapshot, PrefetchRunSnapshot }

export function setMode(mode: AlbumMode): void {
  setAlbumMode(mode)
}

export function startManual(): Promise<PrefetchRunSnapshot> {
  return window.__ALBUM_PREFETCH__?.start('manual') ?? Promise.reject(new Error('预取协调器尚未初始化'))
}

export function retest(): Promise<PrefetchRunSnapshot> {
  return retestCold()
}

export function clearCache(): Promise<string[]> {
  return clearAlbumCache()
}

export function waitSettled(timeoutMs?: number): Promise<PrefetchRunSnapshot> {
  return whenSettled(timeoutMs)
}
