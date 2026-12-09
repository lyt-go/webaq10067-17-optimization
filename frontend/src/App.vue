<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">性能剖析分析台</h1>
      <nav class="nav-list">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="nav-item"
          :data-testid="`nav-entry-${item.key}`"
        >
          {{ item.label }}
        </RouterLink>
        <a href="/desk.html" class="nav-item nav-album" data-testid="sidebar-album-entry">
          路线图册 · 沿线剖面
        </a>
      </nav>
    </aside>
    <main class="app-main">
      <AlbumStatusBar />
      <header class="app-head">
        <span class="head-desc">登记性能剖析剖面，核对操作前后的资源传输时间序列及脚本加载差异。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'

import AlbumStatusBar from '@/album/AlbumStatusBar.vue'
import { initAlbumPrefetch } from '@/album/prefetch-coordinator'

const navItems = [
  { label: '运营概览', path: '/', key: 'overview' },
  { label: '剖析剖面', path: '/profile', key: 'profile' },
  { label: '资源捆包', path: '/bundle', key: 'bundle' },
  { label: '拆包分片', path: '/chunk', key: 'chunk' },
  { label: '加载时序', path: '/waterfall', key: 'waterfall' },
  { label: '脚本开销', path: '/scriptcost', key: 'scriptcost' },
  { label: '布局偏移', path: '/layout', key: 'layout' },
  { label: '绘制事件', path: '/paint', key: 'paint' },
  { label: '缓存策略', path: '/cache', key: 'cache' },
  { label: '预加载项', path: '/prefetch', key: 'prefetch' },
  { label: '字体加载', path: '/font', key: 'font' },
  { label: '图片加载', path: '/image', key: 'image' },
  { label: '三方脚本', path: '/thirdparty', key: 'thirdparty' },
  { label: 'DOM节点', path: '/dom', key: 'dom' },
  { label: '懒加载项', path: '/lazy', key: 'lazy' },
  { label: '摇树结果', path: '/tree', key: 'tree' },
  { label: '性能报告', path: '/report', key: 'report' },
  { label: '性能基线', path: '/baseline', key: 'baseline' },
  { label: '对比分析', path: '/compare', key: 'compare' },
]

onMounted(() => {
  // 工作台（含全部模块路由）启动一次图册空闲预取协调器；与路由跳转解耦。
  initAlbumPrefetch()
})
</script>

<style scoped>
.nav-album {
  margin-top: 8px;
  border-top: 1px solid rgb(213 228 219 / 25%);
  padding-top: 12px;
  color: #f3e9c8;
  font-weight: 700;
}
.nav-album:hover {
  background: #254d40;
  color: #fff;
}
</style>
