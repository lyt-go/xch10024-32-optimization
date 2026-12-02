import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：业务记录放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'field-notebook:entries'
// 状态动作待办（请求台账 / 收件箱）单独存放，避免业务记录拒写时把待办一起丢掉。
const REQUESTS_KEY = 'field-notebook:action-requests'

export function storageKey(): string {
  return STORAGE_KEY
}

export function requestsStorageKey(): string {
  return REQUESTS_KEY
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// ---- 本机拒写故障注入 -----------------------------------------------------
// 生产环境默认可写；测试与排障时可让指定存储键的下一次写入抛出异常，
// 用来复现「同一笔状态动作一次写入成功、一次存储拒绝」的本地结果。
const writeFaults = new Map<string, { count: number; message: string }>()

export function failNextWrites(key: string, count = 1, message = '本机存储已拒绝写入'): void {
  writeFaults.set(key, { count, message })
}

export function clearWriteFaults(): void {
  writeFaults.clear()
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function persist(key: string, serialized: string): void {
  if (!hasStorage()) {
    // 没有持久化介质时缓存即真相；与旧行为保持一致，不视为拒写。
    return
  }
  const fault = writeFaults.get(key)
  if (fault && fault.count > 0) {
    fault.count -= 1
    if (fault.count <= 0) writeFaults.delete(key)
    throw new Error(fault.message)
  }
  try {
    window.localStorage.setItem(key, serialized)
  } catch (error) {
    // 配额耗尽 / 隐私模式拒写等真实故障：原样抛出，由上层记为「存储拒绝」。
    throw error instanceof Error ? error : new Error('本机存储已拒绝写入')
  }
}

function readJSON<T>(key: string, fallback: T): T {
  if (!hasStorage()) return fallback
  const raw = window.localStorage.getItem(key)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasStorage()) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    persist(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  const parsed = readJSON<Record<string, EntryRow[]> | null>(STORAGE_KEY, null)
  if (!parsed) {
    persist(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  return { ...fallback, ...parsed }
}

let cache: Record<string, EntryRow[]> | null = null
let requestsCache: import('./types').ActionRequest[] | null = null

// 跨窗口同步：另一窗口落盘后，本窗口缓存作废，下一次读取拿到最新结果。
if (hasStorage() && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) cache = null
    if (event.key === REQUESTS_KEY) requestsCache = null
  })
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

/**
 * 真实提交：只在持久化成功后才更新缓存。
 * 存储拒绝时缓存保持原样，页面立即查询/下载看到的仍是拒写前的正式状态。
 */
export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  persist(STORAGE_KEY, JSON.stringify(next))
  cache = next
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

// ---- 状态动作待办台账 -----------------------------------------------------

export function listRequests(): import('./types').ActionRequest[] {
  if (requestsCache === null) {
    requestsCache = readJSON<import('./types').ActionRequest[]>(REQUESTS_KEY, [])
  }
  return requestsCache
}

/** 台账单独成键：业务记录被拒写时，待办仍能安全落盘并保留原输入与失败回执。 */
export function saveRequests(requests: import('./types').ActionRequest[]): void {
  persist(REQUESTS_KEY, JSON.stringify(requests))
  requestsCache = requests
}

/** 仅供测试与 resetModule 配套使用：清空内存缓存，强制下次重新从介质读取。 */
export function resetCaches(): void {
  cache = null
  requestsCache = null
}
