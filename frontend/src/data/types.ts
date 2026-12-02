/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
  /** 该回执对应的待办请求编号；领域判定未通过、没有生成待办时为空。 */
  requestId?: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 一次状态动作的待办请求生命周期状态。 */
export type RequestStatus =
  | '办理中' // 请求已落盘，真实提交尚未确认完成（含发起窗口未发布回执即关闭的场景）
  | '已受理' // 真实提交已写入本机，受理回执已发布
  | '存储拒绝' // 本机拒写，原请求保留，恢复可写后可重试
  | '已撤销' // 该请求被撤销；若真实提交先办成，正式状态不受影响
  | '已拒绝' // 领域判定/当前点位状态不允许，终态
  | '已取消' // 撤销请求本身的终态标记

/** 一次真实提交尝试的留痕，用来区分写入成功与存储拒绝两类本地结果。 */
export type ActionAttempt = {
  at: string
  result: 'committed' | 'rejected'
  detail: string
  /** 写入被拒时使用的存储键，便于排查具体是哪一层拒写。 */
  storageKey?: string
}

/** 状态动作待办：领域输入、真实提交结果与受理回执的统一载体。 */
export type ActionRequest = {
  id: string
  module: string
  entryId: number
  action: string
  /** 发起时记录的原始输入：动作、目标状态、记录当时的快照。 */
  targetStatus: string
  originStatus: string
  snapshot: EntryRow
  originWindow: string
  createdAt: string
  updatedAt: string
  status: RequestStatus
  attempts: ActionAttempt[]
  /** 已受理后固化的受理回执文案，任何窗口重复打开都返回同一份。 */
  receipt?: string
  /** 撤销信息。 */
  canceledAt?: string
  cancelWindow?: string
  cancelReason?: string
  /** 关联的撤销请求编号（撤销先办成时，迟到的受理结果据此失效）。 */
  cancelRequestId?: string
}

/** 领域层对一次动作的判定结果，不产生任何副作用。 */
export type ActionDecision =
  | {
      allowed: true
      target: string
      abnormal: boolean
      pending: boolean
    }
  | {
      allowed: false
      reason: string
    }

/** 领域层对一次登记的判定结果，不产生任何副作用。 */
export type CreateDecision =
  | { allowed: true }
  | { allowed: false; reason: string }
