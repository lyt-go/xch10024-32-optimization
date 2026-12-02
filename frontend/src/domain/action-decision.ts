import { moduleMeta } from '@/data/modules'
import type { ActionDecision, CreateDecision, EntryRow } from '@/data/types'
import { domainFor } from './index'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function isNegativeAction(action: string): boolean {
  return NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
}

/**
 * 领域判定：一条记录上的某个动作是否允许、目标状态与异常/待办标记是什么。
 * 纯函数，不读写任何存储；真实提交与回执发布由 api/action-center 负责。
 */
export function decideAction(
  moduleKey: string,
  row: EntryRow,
  action: string,
  context: { findRows: (sourceModule: string) => EntryRow[] },
): ActionDecision {
  const meta = moduleMeta(moduleKey)
  const target = domainFor(moduleKey).actionTarget(action)
  if (!target) {
    return { allowed: false, reason: `${meta.entity}没有登记「${action}」这个动作` }
  }
  // 模块元数据里的联动规则（如步行路线登记要求起点为正式确认点位）。
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = row[hold.match_field]
    if (!link || context.findRows(hold.source).some((candidate) =>
      candidate[hold.match_field] === link && candidate.status === hold.source_status)) {
      return { allowed: false, reason: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  return {
    allowed: true,
    target,
    abnormal: isNegativeAction(action),
    pending: target !== lastStatus && target !== '已确认',
  }
}

/**
 * 领域判定：一次登记是否满足模块自身规则（必填字段 + 模块专属联动）。
 * 纯函数，不产生任何副作用。
 */
type CreateContext = { findRows: (sourceModule: string) => EntryRow[] }
type DomainWithCreateRule = {
  decideCreate?: (values: Record<string, string>, context: CreateContext) => CreateDecision
}

export function decideCreate(
  moduleKey: string,
  values: Record<string, string>,
  context: CreateContext,
): CreateDecision {
  const domain = domainFor(moduleKey)
  const missing = domain.validate(values)
  if (missing.length) {
    return { allowed: false, reason: `缺少必填字段：${missing.join('、')}` }
  }
  const rule = (domain as DomainWithCreateRule).decideCreate
  return rule ? rule(values, context) : { allowed: true }
}
