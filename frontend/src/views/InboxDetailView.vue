<template>
  <section class="page" data-module="inbox-detail">
    <header class="page-head">
      <div>
        <h2>待办详情</h2>
        <p class="page-desc">
          可在此查明原输入、每次真实提交的本地结果与实际回执；存储拒绝的请求按当前点位状态重试，
          办理中的请求可撤销。已受理的请求只返回原受理回执，正式确认不会被撤销。
        </p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn" to="/inbox">返回待办列表</RouterLink>
      </div>
    </header>

    <div v-if="!request" class="table-scroll">
      <p class="empty-state">没有找到这笔待办，可能已被清理。</p>
    </div>

    <template v-else>
      <div class="stat-row">
        <article class="stat-card">
          <span class="stat-label">办理状态</span>
          <strong class="stat-value">{{ request.status }}</strong>
        </article>
        <article class="stat-card">
          <span class="stat-label">业务模块 / 记录</span>
          <strong class="stat-value">{{ moduleName }} #{{ request.entryId }}</strong>
        </article>
        <article class="stat-card">
          <span class="stat-label">动作</span>
          <strong class="stat-value">{{ request.action }}</strong>
        </article>
        <article class="stat-card">
          <span class="stat-label">状态流转</span>
          <strong class="stat-value">{{ request.originStatus }} → {{ request.targetStatus }}</strong>
        </article>
      </div>

      <div class="table-scroll detail-grid">
        <dl>
          <dt>待办编号</dt>
          <dd><code>{{ request.id }}</code></dd>
          <dt>发起窗口</dt>
          <dd><code>{{ request.originWindow }}</code></dd>
          <dt>发起时刻</dt>
          <dd>{{ formatTime(request.createdAt) }}</dd>
          <dt>最近更新</dt>
          <dd>{{ formatTime(request.updatedAt) }}</dd>
          <dt v-if="request.canceledAt">撤销时刻</dt>
          <dd v-if="request.canceledAt">{{ formatTime(request.canceledAt) }}（窗口 <code>{{ request.cancelWindow }}</code>）</dd>
          <dt v-if="request.cancelReason">撤销 / 拒绝说明</dt>
          <dd v-if="request.cancelReason">{{ request.cancelReason }}</dd>
        </dl>
      </div>

      <h3>原输入（发起时记录快照）</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>字段</th><th>原值</th></tr>
          </thead>
          <tbody>
            <tr v-for="field in meta.fields" :key="field">
              <td>{{ field }}</td>
              <td>{{ request.snapshot[field] ?? '—' }}</td>
            </tr>
            <tr>
              <td>当前状态（发起时）</td>
              <td>{{ request.snapshot.status }}<span v-if="request.snapshot.abnormal"> · 异常标记</span></td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3>本地提交结果与回执</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>时刻</th><th>本地结果</th><th>说明</th></tr>
          </thead>
          <tbody>
            <tr v-for="(attempt, index) in request.attempts" :key="`${attempt.at}-${index}`">
              <td>{{ formatTime(attempt.at) }}</td>
              <td :data-testid="`attempt-${index}`">
                <span :class="['inbox-status', attempt.result === 'committed' ? 'inbox-已受理' : 'inbox-存储拒绝']">
                  {{ attempt.result === 'committed' ? '写入成功' : '存储拒绝' }}
                </span>
              </td>
              <td>{{ attempt.detail }}<template v-if="attempt.storageKey">（{{ attempt.storageKey }}）</template></td>
            </tr>
            <tr v-if="!request.attempts.length">
              <td colspan="3" class="empty-state">请求已登记，尚未产生真实提交结果（办理中）。</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="request.receipt" class="receipt-box" data-testid="receipt">
        <strong>受理回执：</strong>{{ request.receipt }}
      </div>

      <div class="page-actions detail-actions">
        <button
          v-if="request.status === '存储拒绝'"
          class="btn primary"
          data-testid="retry"
          type="button"
          :disabled="busy"
          @click="retry"
        >
          按当前点位状态重试
        </button>
        <button
          v-if="request.status === '办理中'"
          class="btn"
          data-testid="cancel"
          type="button"
          :disabled="busy"
          @click="cancel"
        >
          撤销这笔申请
        </button>
        <p v-if="request.status === '已受理'" class="page-desc">
          该申请已受理，正式状态以受理回执为准；撤销不会取消已生效的确认。
        </p>
        <p v-if="request.status === '已撤销'" class="page-desc">
          该申请已撤销，正式记录保持原状态；迟到的提交结果与原请求重试都不会再生效。
        </p>
      </div>

      <footer class="page-foot">
        <span v-if="message" :class="messageOk ? '' : 'error-text'" data-testid="detail-message">{{ message }}</span>
      </footer>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'

import { cancelRequest, getRequest, moduleMeta, retryRequest } from '@/api/local-service'
import type { ActionRequest } from '@/data/types'

const route = useRoute()
const requestId = String(route.params.requestId)
const request = ref<ActionRequest | undefined>(undefined)
const busy = ref(false)
const message = ref('')
const messageOk = ref(false)

const meta = computed(() =>
  request.value ? moduleMeta(request.value.module) : { fields: [] as string[], name: '' },
)
const moduleName = computed(() => meta.value.name)

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function reload(): void {
  request.value = getRequest(requestId)
}

async function retry(): Promise<void> {
  busy.value = true
  message.value = ''
  try {
    const result = retryRequest(requestId)
    messageOk.value = result.ok
    message.value = result.message
    reload()
  } catch (error) {
    messageOk.value = false
    message.value = error instanceof Error ? error.message : '重试失败'
  } finally {
    busy.value = false
  }
}

async function cancel(): Promise<void> {
  busy.value = true
  message.value = ''
  try {
    const result = cancelRequest(requestId)
    messageOk.value = result.ok
    message.value = result.message
    reload()
  } catch (error) {
    messageOk.value = false
    message.value = error instanceof Error ? error.message : '撤销失败'
  } finally {
    busy.value = false
  }
}

onMounted(reload)
</script>
