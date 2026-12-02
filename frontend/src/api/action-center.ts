import { moduleMeta } from '@/data/modules'
import {
  listRequests as loadRequests,
  listRows,
  saveRequests,
  saveRows,
} from '@/data/local-store'
import type {
  ActionRequest,
  ActionResult,
  EntryRow,
  RequestStatus,
} from '@/data/types'
import { decideAction } from '@/domain/action-decision'

/**
 * 状态动作中心（outbox / inbox 模式）。
 *
 * 三层职责严格分开：
 * 1. 领域判定（domain/action-decision.ts）：纯函数，决定动作是否允许、目标状态。
 * 2. 真实提交（data/local-store.ts saveRows）：唯一会改动正式记录的地方，
 *    存储拒绝时正式记录保持原样并抛出异常。
 * 3. 回执发布（本文件）：每一笔请求先落盘到待办台账，提交结果与受理回执
 *    都写回同一笔请求；窗口关闭、跨窗口撤销、事后重试都围绕台账运转。
 */

const findRows = listRows
let windowId = createWindowId()

function createWindowId(): string {
  const cryptoRef = globalThis.crypto as Crypto | undefined
  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') {
    return cryptoRef.randomUUID()
  }
  return `window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 测试专用：固定窗口标识，便于复现「另一窗口打开待办」的场景。 */
export function setWindowId(id: string): void {
  windowId = id
}

export function currentWindowId(): string {
  return windowId
}

function now(): string {
  return new Date().toISOString()
}

function newRequestId(): string {
  const cryptoRef = globalThis.crypto as Crypto | undefined
  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') {
    return cryptoRef.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

// ---- 台账读写 -------------------------------------------------------------

function requests(): ActionRequest[] {
  return loadRequests()
}

function persist(updater: (items: ActionRequest[]) => ActionRequest[]): ActionRequest[] {
  const next = updater(requests())
  saveRequests(next)
  return next
}

function findIndex(items: ActionRequest[], id: string): number {
  return items.findIndex((item) => item.id === id)
}

function receiptFor(request: ActionRequest): string {
  const meta = moduleMeta(request.module)
  return `${meta.entity}已${request.action}，当前状态「${request.targetStatus}」`
}

function rejectReceipt(request: ActionRequest, detail: string): string {
  const meta = moduleMeta(request.module)
  return `本机存储拒绝写入：${detail}；${meta.entity}仍为「${request.originStatus}」，可在待办中重试`
}

// ---- 跨窗口对账 -----------------------------------------------------------

/**
 * 把「办理中」的请求与正式记录对账：
 * 真实提交已经写入本机、只是受理回执还没发布（如发起窗口已关闭）时，
 * 在本窗口补发布受理回执；点位没变化的请求继续保持办理中。
 *
 * 默认只在对外查询（待办页/详情页）时自动对账；内部动作链路显式传 false，
 * 避免一次普通读取抢先替别的窗口发布回执。
 */
export function reconcile(autoPublish = true): ActionRequest[] {
  const items = requests()
  if (!autoPublish) return items
  let changed = false
  for (const request of items) {
    if (request.status !== '办理中') continue
    const row = findRows(request.module).find((candidate) => Number(candidate.id) === request.entryId)
    if (row && String(row.status) === request.targetStatus) {
      request.status = '已受理'
      request.updatedAt = now()
      request.receipt = request.receipt ?? receiptFor(request)
      if (!request.attempts.some((attempt) => attempt.result === 'committed')) {
        request.attempts.push({
          at: now(),
          result: 'committed',
          detail: '窗口恢复后核对：正式记录已为目标状态，补发布受理回执',
        })
      }
      changed = true
    }
  }
  if (changed) saveRequests(items)
  return items
}

// ---- 真实提交 -------------------------------------------------------------

type CommitOutcome =
  | { kind: 'committed'; row: EntryRow }
  | { kind: 'rejected'; detail: string }
  | { kind: 'aborted'; reason: string }

function commit(request: ActionRequest): CommitOutcome {
  // 提交前再读一次台账：若另一窗口已把这笔请求撤销，本次提交不得再改动点位。
  const fresh = requests().find((item) => item.id === request.id)
  if (fresh && fresh.status !== '办理中') {
    return { kind: 'aborted', reason: '请求已撤销，迟到的提交不再生效' }
  }

  const rows = listRows(request.module)
  const index = rows.findIndex((row) => Number(row.id) === request.entryId)
  if (index < 0) {
    return { kind: 'aborted', reason: '正式记录已不存在' }
  }
  const decision = decideAction(request.module, rows[index], request.action, { findRows })
  if (!decision.allowed) {
    return { kind: 'aborted', reason: decision.reason }
  }
  const updated: EntryRow = {
    ...rows[index],
    status: decision.target,
    pending: decision.pending,
    abnormal: decision.abnormal,
  }
  const next = [...rows]
  next[index] = updated
  try {
    saveRows(request.module, next) // 唯一的真实提交
  } catch (error) {
    return {
      kind: 'rejected',
      detail: error instanceof Error ? error.message : '本机存储已拒绝写入',
    }
  }

  // 提交与回执发布之间仍可能插入跨窗口撤销：撤销优先，迟到结果回滚正式记录。
  const after = requests().find((item) => item.id === request.id)
  if (after && after.status === '已撤销') {
    rollback(request)
    return { kind: 'aborted', reason: '撤销先办成，迟到的提交未生效' }
  }
  return { kind: 'committed', row: updated }
}

function rollback(request: ActionRequest): void {
  try {
    const rows = listRows(request.module)
    const index = rows.findIndex((row) => Number(row.id) === request.entryId)
    if (index < 0) return
    const next = [...rows]
    next[index] = { ...request.snapshot }
    saveRows(request.module, next)
  } catch {
    // 回滚本身被拒写时保持台账撤销结论；恢复可写后的对账/重试不会让它再生效。
  }
}

function publishCommitted(request: ActionRequest): ActionResult {
  persist((items) => {
    const index = findIndex(items, request.id)
    if (index < 0) return items
    const current = items[index]
    if (current.status !== '办理中') return items // 已被撤销：撤销优先，不覆盖
    items[index] = {
      ...current,
      status: '已受理',
      updatedAt: now(),
      receipt: receiptFor(current),
      attempts: [
        ...current.attempts,
        { at: now(), result: 'committed', detail: '真实提交已写入本机，受理回执已发布' },
      ],
    }
    return items
  })
  return { ok: true, message: receiptFor(request), requestId: request.id }
}

function publishRejected(request: ActionRequest, detail: string): ActionResult {
  persist((items) => {
    const index = findIndex(items, request.id)
    if (index < 0) return items
    const current = items[index]
    items[index] = {
      ...current,
      status: '存储拒绝',
      updatedAt: now(),
      attempts: [
        ...current.attempts,
        {
          at: now(),
          result: 'rejected',
          detail,
          storageKey: 'field-notebook:entries',
        },
      ],
    }
    return items
  })
  return { ok: false, message: rejectReceipt(request, detail), requestId: request.id }
}

// ---- 对外动作 -------------------------------------------------------------

/** 发起一笔状态动作：领域判定 → 待办落盘 → 真实提交 → 回执发布。 */
export function submitAction(moduleKey: string, entryId: number, action: string): ActionResult {
  reconcile(false)
  const opened = openActionRequest(moduleKey, entryId, action)
  if (!opened.ok || !opened.request) {
    return { ok: false, message: opened.message }
  }
  return finishCommit(opened.request)
}

/**
 * 第一步：领域判定通过后把请求以「办理中」落盘，不触碰正式记录。
 * 拆出来是为了让「发起窗口在回执发布前关闭」的故障演练可以精确卡在任意一步。
 */
export function openActionRequest(
  moduleKey: string,
  entryId: number,
  action: string,
): { ok: boolean; message: string; request?: ActionRequest } {
  const meta = moduleMeta(moduleKey)
  const rows = listRows(moduleKey)
  const row = rows.find((candidate) => Number(candidate.id) === entryId)
  if (!row) {
    return { ok: false, message: `没有找到编号为 ${entryId} 的${meta.entity}` }
  }

  // 第一层：领域判定。不通过就立即拒绝，不生成待办、不触碰正式记录。
  const decision = decideAction(moduleKey, row, action, { findRows })
  if (!decision.allowed) {
    return { ok: false, message: decision.reason }
  }

  const timestamp = now()
  const request: ActionRequest = {
    id: newRequestId(),
    module: moduleKey,
    entryId,
    action,
    targetStatus: decision.target,
    originStatus: String(row.status),
    snapshot: JSON.parse(JSON.stringify(row)) as EntryRow,
    originWindow: windowId,
    createdAt: timestamp,
    updatedAt: timestamp,
    status: '办理中',
    attempts: [],
  }

  // 待办先落盘：台账独立成键，业务记录被拒写时原请求依然保留。
  try {
    persist((items) => [...items, request])
  } catch (error) {
    return {
      ok: false,
      message: `待办无法写入本机：${error instanceof Error ? error.message : '存储拒绝'}，正式记录未改动`,
    }
  }
  return { ok: true, message: '请求已登记，等待真实提交', request }
}

function finishCommit(request: ActionRequest): ActionResult {
  const outcome = commit(request)
  if (outcome.kind === 'committed') {
    return publishCommitted(request)
  }
  if (outcome.kind === 'rejected') {
    return publishRejected(request, outcome.detail)
  }
  // aborted：请求已被撤销或当前状态不再允许。台账保留办理/撤销结论，正式记录未改动。
  persist((items) => {
    const index = findIndex(items, request.id)
    if (index < 0) return items
    if (items[index].status === '办理中') {
      items[index] = { ...items[index], status: '已拒绝', updatedAt: now(), cancelReason: outcome.reason }
    }
    return items
  })
  return { ok: false, message: outcome.reason, requestId: request.id }
}

/**
 * 重试一笔「存储拒绝」的请求。按当前点位状态重新做领域判定后再提交：
 * 点位已变化导致原动作不再合法时，请求转为已拒绝，原输入与失败回执仍可查。
 */
export function retryRequest(requestId: string): ActionResult {
  reconcile(false)
  const items = requests()
  const index = findIndex(items, requestId)
  if (index < 0) {
    return { ok: false, message: '没有找到这笔待办请求' }
  }
  const request = items[index]
  if (request.status !== '存储拒绝') {
    return { ok: false, message: `当前状态为「${request.status}」，只有存储拒绝的请求可以重试`, requestId }
  }

  const row = listRows(request.module).find((candidate) => Number(candidate.id) === request.entryId)
  if (!row) {
    persist((all) => {
      const at = findIndex(all, requestId)
      if (at < 0) return all
      all[at] = {
        ...all[at],
        status: '已拒绝',
        updatedAt: now(),
        cancelReason: '重试时对应的正式记录已不存在',
      }
      return all
    })
    return { ok: false, message: '对应的正式记录已不存在，请求转为已拒绝', requestId }
  }
  // 按当前点位状态重新判定，而不是盲写旧结论。
  const decision = decideAction(request.module, row, request.action, { findRows })
  if (!decision.allowed) {
    persist((all) => {
      const at = findIndex(all, requestId)
      if (at < 0) return all
      all[at] = {
        ...all[at],
        status: '已拒绝',
        updatedAt: now(),
        cancelReason: `重试时领域判定未通过：${decision.reason}`,
      }
      return all
    })
    return { ok: false, message: `重试未通过：${decision.reason}`, requestId }
  }

  let reopened: ActionRequest = request
  try {
    persist((all) => {
      const at = findIndex(all, requestId)
      if (at < 0) return all
      reopened = {
        ...all[at],
        status: '办理中',
        targetStatus: decision.target,
        updatedAt: now(),
      }
      all[at] = reopened
      return all
    })
  } catch (error) {
    return { ok: false, message: `待办无法更新：${error instanceof Error ? error.message : '存储拒绝'}`, requestId }
  }
  return finishCommit(reopened)
}

/**
 * 撤销一笔办理中的请求（可由任意窗口发起）。
 * - 已受理：返回原受理回执，撤销不动正式确认。
 * - 办理中：请求转为已撤销，正式记录保持原状态；迟到的提交结果与重试均不再生效。
 */
export function cancelRequest(requestId: string, reason = '值班员发起撤销'): ActionResult {
  // 撤销可能从另一窗口发起：先对账，若真实提交已落盘只是回执未发布，
  // 对账会补发布受理回执，随后命中「已受理」分支，返回原回执而不是撤销正式确认。
  reconcile()
  const items = requests()
  const index = findIndex(items, requestId)
  if (index < 0) {
    return { ok: false, message: '没有找到这笔待办请求' }
  }
  const request = items[index]

  if (request.status === '已受理') {
    return { ok: true, message: request.receipt ?? receiptFor(request), requestId }
  }
  if (request.status === '已撤销') {
    return { ok: false, message: '这笔请求此前已经撤销', requestId }
  }
  if (request.status === '存储拒绝') {
    return { ok: false, message: '这笔请求处于存储拒绝状态，请重试或等待恢复可写', requestId }
  }
  if (request.status !== '办理中') {
    return { ok: false, message: `当前状态为「${request.status}」，不能撤销`, requestId }
  }

  try {
    persist((all) => {
      const at = findIndex(all, requestId)
      if (at < 0) return all
      all[at] = {
        ...all[at],
        status: '已撤销',
        updatedAt: now(),
        canceledAt: now(),
        cancelWindow: windowId,
        cancelReason: reason,
      }
      return all
    })
  } catch (error) {
    return { ok: false, message: `撤销未能写入本机：${error instanceof Error ? error.message : '存储拒绝'}`, requestId }
  }
  return { ok: false, message: '撤销已办成，正式记录保持原状态，迟到的提交结果不再生效', requestId }
}

// ---- 查询 -----------------------------------------------------------------

export function getRequest(requestId: string): ActionRequest | undefined {
  reconcile()
  return requests().find((item) => item.id === requestId)
}

export type RequestFilter = {
  module?: string
  entryId?: number
  status?: RequestStatus
}

export function queryRequests(filter: RequestFilter = {}): ActionRequest[] {
  reconcile()
  return requests()
    .filter((item) => (filter.module ? item.module === filter.module : true))
    .filter((item) => (filter.entryId !== undefined ? item.entryId === filter.entryId : true))
    .filter((item) => (filter.status ? item.status === filter.status : true))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function inboxSummary(): {
  total: number
  processing: number
  rejected: number
  accepted: number
  canceled: number
  refused: number
} {
  const items = reconcile(false)
  return {
    total: items.length,
    processing: items.filter((item) => item.status === '办理中').length,
    rejected: items.filter((item) => item.status === '存储拒绝').length,
    accepted: items.filter((item) => item.status === '已受理').length,
    canceled: items.filter((item) => item.status === '已撤销').length,
    refused: items.filter((item) => item.status === '已拒绝').length,
  }
}

/**
 * 故障演练接缝（仅测试使用）：把真实提交与回执发布拆开，
 * 精确复现「提交已写入本机、发起窗口却在发布受理回执前关闭」的时序。
 */
export const __testing = {
  /** 只做真实提交，不发布回执；返回提交结局供演练断言。 */
  commitOnly(request: ActionRequest): CommitOutcome {
    return commit(request)
  },
  /** 补发布受理回执（模拟窗口恢复后的对账动作）。 */
  publishAccepted(request: ActionRequest): ActionResult {
    return publishCommitted(request)
  },
  /** 直接写入/覆盖一笔台账请求。 */
  upsertRequest(request: ActionRequest): void {
    persist((items) => {
      const index = findIndex(items, request.id)
      if (index >= 0) items[index] = request
      else items.push(request)
      return items
    })
  },
}
