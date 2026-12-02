<template>
  <section class="page" data-module="inbox">
    <header class="page-head">
      <div>
        <h2>状态动作待办</h2>
        <p class="page-desc">
          每一笔状态动作先在此登记原请求，再做真实提交并发布回执。本机拒写后可按当前点位状态重试，
          办理中的请求可由任意窗口撤销；已受理的正式确认不会被撤销。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" data-testid="reconcile" type="button" @click="reload">对账刷新</button>
      </div>
    </header>

    <div class="stat-row">
      <article class="stat-card">
        <span class="stat-label">待办总数</span>
        <strong class="stat-value">{{ summary.total }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">办理中</span>
        <strong class="stat-value">{{ summary.processing }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">存储拒绝（可重试）</span>
        <strong class="stat-value">{{ summary.rejected }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已受理</span>
        <strong class="stat-value">{{ summary.accepted }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已撤销 / 已拒绝</span>
        <strong class="stat-value">{{ summary.canceled + summary.refused }}</strong>
      </article>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label class="filter-item">
        <span>业务模块</span>
        <select v-model="filters.module" data-testid="filter-module" @change="reload">
          <option value="">全部模块</option>
          <option v-for="meta in modules" :key="meta.key" :value="meta.key">{{ meta.name }}</option>
        </select>
      </label>
      <label class="filter-item">
        <span>办理状态</span>
        <select v-model="filters.status" data-testid="filter-status" @change="reload">
          <option value="">全部状态</option>
          <option v-for="status in statuses" :key="status" :value="status">{{ status }}</option>
        </select>
      </label>
      <button class="btn" data-testid="query-inbox" type="submit">查询</button>
      <button class="btn ghost" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>模块</th>
            <th>记录编号</th>
            <th>动作</th>
            <th>原状态 → 目标状态</th>
            <th>发起窗口</th>
            <th>更新时刻</th>
            <th>办理状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in items" :key="item.id" :data-testid="`inbox-row-${item.id}`" :data-status="item.status">
            <td>{{ moduleName(item.module) }}</td>
            <td>{{ item.entryId }}</td>
            <td>{{ item.action }}</td>
            <td>{{ item.originStatus }} → {{ item.targetStatus }}</td>
            <td><code>{{ shortId(item.originWindow) }}</code></td>
            <td>{{ formatTime(item.updatedAt) }}</td>
            <td>
              <span :class="['inbox-status', `inbox-${item.status}`]">{{ item.status }}</span>
            </td>
            <td class="row-actions">
              <RouterLink class="link" :data-testid="`open-${item.id}`" :to="`/inbox/${item.id}`">
                查看详情
              </RouterLink>
            </td>
          </tr>
          <tr v-if="!items.length">
            <td colspan="8" class="empty-state">暂无状态动作待办</td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="page-foot">
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'

import { inboxSummary, queryRequests } from '@/api/local-service'
import { MODULES } from '@/data/modules'
import type { ActionRequest, RequestStatus } from '@/data/types'

const modules = MODULES
const statuses: RequestStatus[] = ['办理中', '存储拒绝', '已受理', '已撤销', '已拒绝', '已取消']
const items = ref<ActionRequest[]>([])
const errorMessage = ref('')
const summary = ref(inboxSummary())
const filters = reactive<{ module: string; status: string }>({ module: '', status: '' })

function moduleName(key: string): string {
  return modules.find((meta) => meta.key === key)?.name ?? key
}

function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8)
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function resetFilters() {
  filters.module = ''
  filters.status = ''
  void reload()
}

async function reload() {
  errorMessage.value = ''
  try {
    items.value = queryRequests({
      module: filters.module || undefined,
      status: (filters.status || undefined) as RequestStatus | undefined,
    })
    summary.value = inboxSummary()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '待办读取失败'
  }
}

onMounted(reload)
</script>
