<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">野簿 · 现场记录</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">现场人员用手机离线记录点位观察和位置，回到网络后仍可核对本机留存的日志。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "状态动作待办", path: "/inbox" }, { label: "观察点位", path: "/site" }, { label: "步行路线", path: "/route" }, { label: "到访记录", path: "/visit" }, { label: "现场气象", path: "/weather" }, { label: "地表记录", path: "/surface" }, { label: "采样标记", path: "/sample" }, { label: "随手笔记", path: "/note" }, { label: "定位记录", path: "/location" }, { label: "照片索引", path: "/photo" }, { label: "手绘草图", path: "/sketch" }, { label: "物种观察", path: "/species" }, { label: "路况异常", path: "/hazard" }, { label: "随行器材", path: "/gear" }, { label: "草稿整理", path: "/draft" }, { label: "日志复核", path: "/review" }, { label: "行程汇编", path: "/bundle" }, { label: "交付记录", path: "/exportlog" }, { label: "班次交接", path: "/shift" }]
</script>
