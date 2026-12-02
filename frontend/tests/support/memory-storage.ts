/**
 * 测试用最小 localStorage 垫片：支持真实 getItem/setItem/removeItem 语义，
 * 并允许按存储键注入下一次写入故障，用来复现本机拒写。
 */
export type MemoryStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
  clear: () => void
  key: (index: number) => string | null
  readonly length: number
  /** 让指定键接下来的 count 次 setItem 抛出异常。 */
  failNextWrites: (key: string, count?: number, message?: string) => void
  clearFaults: () => void
}

export function createMemoryStorage(): MemoryStorage {
  const map = new Map<string, string>()
  const faults = new Map<string, { count: number; message: string }>()

  const storage: MemoryStorage = {
    getItem(key) {
      return map.has(key) ? (map.get(key) as string) : null
    },
    setItem(key, value) {
      const fault = faults.get(key)
      if (fault && fault.count > 0) {
        fault.count -= 1
        if (fault.count <= 0) faults.delete(key)
        throw new Error(fault.message)
      }
      map.set(key, value)
    },
    removeItem(key) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
    key(index) {
      return [...map.keys()][index] ?? null
    },
    get length() {
      return map.size
    },
    failNextWrites(key, count = 1, message = '本机存储已拒绝写入') {
      faults.set(key, { count, message })
    },
    clearFaults() {
      faults.clear()
    },
  }
  return storage
}

/** 每个用例前安装全新存储并清掉模块缓存，保证互相隔离。 */
export function installFreshStorage(): MemoryStorage {
  const storage = createMemoryStorage()
  ;(globalThis as { window?: unknown }).window = { localStorage: storage }
  return storage
}

/** 清掉当前存储垫片上残留的写入故障（存储模块有自己的故障表，垫片这张也要清）。 */
export function clearStorageFaults(): void {
  const storage = (globalThis as { window?: { localStorage?: MemoryStorage } }).window?.localStorage
  storage?.clearFaults()
}
