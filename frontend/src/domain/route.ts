import type { CreateDecision, EntryRow } from '@/data/types'

export const MODULE = 'route'
export const ENTITY = '步行路线'
export const NAME = '步行路线'
export const OPERATION_TERM = "确认路线"
export const FIELDS = ["起始点位", "终止点位", "路段长度", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["起始点位", "终止点位", "路段长度"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认路线": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}
export const MATCH_FIELD = "起始点位"

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/**
 * 步行路线领域规则：起点必须是「已确认」的正式观察点位。
 * 待确认点位、已撤回点位都不能作为路线依据；这是登记前的领域判定，不产生副作用。
 */
export function decideCreate(
  values: Record<string, string>,
  context: { findRows: (sourceModule: string) => EntryRow[] },
): CreateDecision {
  const start = values[MATCH_FIELD]?.trim() ?? ''
  if (!start) {
    return { allowed: true } // 必填校验已覆盖空值，交给通用流程处理
  }
  const site = context.findRows('site').find((row) => String(row['点位名称']) === start)
  if (!site || site.status !== '已确认') {
    return { allowed: false, reason: `起始点位「${start}」尚未正式确认，不能作为步行路线依据` }
  }
  return { allowed: true }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
