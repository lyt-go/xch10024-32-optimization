import {
  __testing,
  cancelRequest,
  getRequest,
  openActionRequest,
  queryRequests,
  retryRequest,
  setWindowId,
} from '@/api/action-center'
import {
  createEntry,
  exportEntries,
  inboxSummary,
  listEntries,
  loadOverview,
  runAction,
} from '@/api/local-service'
import {
  failNextWrites,
  clearWriteFaults,
  requestsStorageKey,
  resetCaches,
  saveRows,
  storageKey,
} from '@/data/local-store'
import { clearStorageFaults, installFreshStorage } from './support/memory-storage'
import type { ActionResult } from '@/data/types'

// ---- 极简断言框架 ---------------------------------------------------------

let passed = 0
const failures: string[] = []

function check(condition: boolean, label: string): void {
  if (condition) {
    passed += 1
  } else {
    failures.push(label)
    console.error(`  ✗ ${label}`)
  }
}

function eq(actual: unknown, expected: unknown, label: string): void {
  check(JSON.stringify(actual) === JSON.stringify(expected), `${label}（实际：${JSON.stringify(actual)}）`)
}

function ok(result: ActionResult, label: string): void {
  check(result.ok === true, `${label} 应成功：${result.message}`)
}

function failed(result: ActionResult, label: string): void {
  check(result.ok === false, `${label} 应失败：${result.message}`)
}

function statusOf(moduleKey: string, id: number): string {
  const row = listEntries(moduleKey).items.find((item) => Number(item.id) === id)
  if (!row) throw new Error(`测试夹具缺少 ${moduleKey}#${id}`)
  return String(row.status)
}

function rowOf(moduleKey: string, id: number) {
  const row = listEntries(moduleKey).items.find((item) => Number(item.id) === id)
  if (!row) throw new Error(`测试夹具缺少 ${moduleKey}#${id}`)
  return row
}

function findRequest(moduleKey: string, entryId: number, status?: string) {
  const match = queryRequests({ module: moduleKey, entryId, ...(status ? { status: status as never } : {}) })
  return match[0]
}

function setup(): void {
  installFreshStorage()
  resetCaches()
  clearWriteFaults()
  clearStorageFaults()
  // 先触发一次读取，让空存储完成示例数据播种；之后注入的写入故障才会准确落在动作提交上。
  listEntries('site')
}

/** 绕过对账，直接读取介质上的台账（验证窗口关闭后磁盘上的真实状态）。 */
function rawLedgerStatus(id: string): string | undefined {
  const storage = (globalThis as { window: { localStorage: Storage } }).window.localStorage
  const raw = storage.getItem(REQUESTS_KEY)
  const items = raw ? (JSON.parse(raw) as { id: string; status: string }[]) : []
  return items.find((item) => item.id === id)?.status
}

function test(name: string, body: () => void): void {
  setup()
  try {
    body()
    console.log(`✓ ${name}`)
  } catch (error) {
    failures.push(name)
    console.error(`✗ ${name} 抛出异常：`, error)
  }
}

const ENTRIES_KEY = storageKey()
const REQUESTS_KEY = requestsStorageKey()

// ---- 1. 成功办理的原有行为不变 --------------------------------------------

test('成功动作保持原状态、原回执文案，CSV 表头与列顺序不变', () => {
  // 观察点位确认：待确认 → 已确认
  const confirm = runAction('site', 2, '确认点位')
  ok(confirm, '点位确认')
  eq(confirm.message, '观察点位已确认点位，当前状态「已确认」', '受理回执文案')
  eq(statusOf('site', 2), '已确认', '点位确认后状态')
  eq(rowOf('site', 2).pending, false, '已确认不再待办')
  eq(rowOf('site', 2).abnormal, false, '确认不标异常')

  // 步行路线撤回：仍为已撤回并标记异常
  const withdraw = runAction('route', 2, '撤回记录')
  ok(withdraw, '路线撤回')
  eq(withdraw.message, '步行路线已撤回记录，当前状态「已撤回」', '撤回回执文案')
  eq(statusOf('route', 2), '已撤回', '撤回后状态')
  eq(rowOf('route', 2).abnormal, true, '撤回标记异常')

  // 未知动作 / 不存在记录
  failed(runAction('site', 2, '不存在的动作'), '未知动作')
  failed(runAction('site', 999, '确认点位'), '不存在记录')

  // 登记：必填校验与成功回执
  failed(createEntry('site', { 点位名称: '', 区域名称: '甲', 路径编号: 'P1' }), '缺少必填字段')
  const created = createEntry('site', { 点位名称: '新点位', 区域名称: '甲区', 路径编号: 'P9' })
  ok(created, '登记新点位')
  eq(created.message, '观察点位已登记', '登记回执文案')
  eq(rowOf('site', 4).status, '草稿', '新登记记录为草稿')

  // CSV：BOM + id、业务字段（原顺序）、status
  const csv = exportEntries('site').content
  const [bomHeader, ...rest] = csv.split('\n')
  eq(
    bomHeader,
    '﻿"id","点位名称","区域名称","路径编号","登记编号","负责人","生效版本","附注","status"',
    'CSV 表头列顺序',
  )
  const confirmedLine = rest.find((line) => line.startsWith('"2",'))
  check(confirmedLine?.endsWith('"已确认"') ?? false, 'CSV 中已确认点位状态正确')
})

test('登记时真实提交被拒写会抛出且不留半截记录', () => {
  failNextWrites(ENTRIES_KEY, 1)
  let threw = false
  try {
    createEntry('site', { 点位名称: '写不进的点位', 区域名称: '甲区', 路径编号: 'PX' })
  } catch {
    threw = true
  }
  check(threw, '拒写时登记抛出异常')
  eq(listEntries('site').total, 3, '拒写没有产生新记录')
})

// ---- 2/3. 同笔动作两类本地结果；失败后本页立即下载仍为待确认 --------------

test('一次写入成功、一次存储拒绝：失败点位仍待确认，撤回别的记录不牵连它', () => {
  setWindowId('window-A')
  failNextWrites(ENTRIES_KEY, 1)
  const failedConfirm = runAction('site', 2, '确认点位')
  failed(failedConfirm, '点位确认显示失败')
  check(failedConfirm.message.includes('存储拒绝'), '失败回执说明存储拒绝')

  // 本页立即下载：仍是待确认
  const csv = exportEntries('site').content
  const line2 = csv.split('\n').find((line) => line.startsWith('"2",'))
  check(line2?.endsWith('"待确认"') ?? false, '立即下载仍为待确认')
  eq(statusOf('site', 2), '待确认', '正式记录未被失败提交改动')

  // 待办保留原输入与实际失败回执
  const rejected = findRequest('site', 2, '存储拒绝')
  check(!!rejected, '待办中存在存储拒绝请求')
  eq(rejected?.originStatus, '待确认', '待办保留原状态')
  eq(rejected?.targetStatus, '已确认', '待办保留原目标状态')
  eq(rejected?.snapshot['点位名称'], '观察点位样例2', '待办保留原输入快照')
  eq(rejected?.attempts.at(-1)?.result, 'rejected', '留痕存储拒绝结果')
  // 业务键拒写不影响台账键
  check(queryRequests().length === 1, '台账独立成键，拒写后待办仍在')

  // 从步行路线成功撤回另一条记录
  const withdraw = runAction('route', 2, '撤回记录')
  ok(withdraw, '另一条路线撤回成功')
  eq(statusOf('route', 2), '已撤回', '路线为已撤回')
  eq(rowOf('route', 2).abnormal, true, '路线撤回标异常')
  // 不能把该点位一并变成已确认
  eq(statusOf('site', 2), '待确认', '点位没有被别的模块动作牵连')
})

// ---- 4. 拒写恢复后可从待办查原输入与失败回执，再按当前状态重试 ------------

test('恢复可写后重试成功：两类本地结果都留在同一笔待办', () => {
  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '首次确认被拒写')
  clearWriteFaults()

  const rejected = findRequest('site', 2, '存储拒绝')
  check(!!rejected, '待办可查到失败请求')
  const retry = retryRequest(rejected!.id)
  ok(retry, '恢复可写后重试')
  eq(statusOf('site', 2), '已确认', '重试后点位已确认')
  const settled = getRequest(rejected!.id)!
  eq(settled.status, '已受理', '同一笔请求转为已受理')
  eq(settled.receipt, '观察点位已确认点位，当前状态「已确认」', '受理回执已发布')
  const results = settled.attempts.map((attempt) => attempt.result)
  eq(results, ['rejected', 'committed'], '一笔请求留痕两类本地结果')
})

test('重试按当前点位状态重新判定：正式记录消失时原确认请求转为已拒绝', () => {
  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '确认被拒写')
  clearWriteFaults()

  // 正式记录已被清理（模拟当前点位状态下该动作不再有对象）
  const rows = listEntries('site').items.filter((item) => Number(item.id) !== 2)
  saveRows('site', rows)

  const rejected = findRequest('site', 2, '存储拒绝')
  const retry = retryRequest(rejected!.id)
  failed(retry, '重试不再合法')
  const settled = getRequest(rejected!.id)!
  eq(settled.status, '已拒绝', '请求转为已拒绝')
  check(!!settled.cancelReason, '拒绝原因可查')
  check(!!settled.snapshot['点位名称'], '原输入快照仍可查明')
})

test('当前点位状态仍合法时重试可以重新生效（撤回后允许再次确认是原有行为）', () => {
  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '确认被拒写')
  clearWriteFaults()
  ok(runAction('site', 2, '撤回记录'), '先撤回点位')
  eq(statusOf('site', 2), '已撤回', '点位已撤回')

  const rejected = findRequest('site', 2, '存储拒绝')
  const retry = retryRequest(rejected!.id)
  ok(retry, '当前状态允许再次确认')
  eq(statusOf('site', 2), '已确认', '重试后点位已确认')
})

test('非存储拒绝状态的请求不能重试', () => {
  ok(runAction('site', 2, '确认点位'), '正常确认')
  const accepted = findRequest('site', 2, '已受理')
  failed(retryRequest(accepted!.id), '已受理请求不可重试')
})

// ---- 5. 已写入未发布回执即关窗；另一窗口撤销时返回原受理回执 --------------

test('提交已落盘但回执未发布：对账补受理，撤销不能取消正式确认', () => {
  setWindowId('window-A')
  const draft = openActionRequest('site', 2, '确认点位')
  check(draft.ok && !!draft.request, '请求先以办理中落盘')
  const req = draft.request!

  // 发起窗口：真实提交成功，但在发布受理回执前关闭
  const outcome = __testing.commitOnly(req)
  eq(outcome.kind, 'committed', '真实提交写入本机')
  eq(statusOf('site', 2), '已确认', '点位已正式确认')
  eq(rawLedgerStatus(req.id), '办理中', '窗口关闭后台账仍只有办理中的原请求')
  eq(inboxSummary().processing, 1, '另一窗口对账前待办里只有办理中的状态')

  // 值班员从另一窗口打开这笔待办并撤销
  setWindowId('window-B')
  const cancel = cancelRequest(req.id)
  ok(cancel, '已受理的撤销返回成功')
  check(cancel.message.includes('已确认'), '返回的是原受理回执')
  const settled = getRequest(req.id)!
  eq(settled.status, '已受理', '对账后补发布受理回执')
  eq(settled.receipt, '观察点位已确认点位，当前状态「已确认」', '回执内容一致')
  eq(statusOf('site', 2), '已确认', '撤销没有取消正式确认')
})

// ---- 6. 撤销先办成：迟到结果与原请求重试都不能再生效 ----------------------

test('撤销先办成：点位保持待确认，迟到提交与重试均失效', () => {
  setWindowId('window-A')
  const draft = openActionRequest('site', 2, '确认点位')
  const req = draft.request!

  // 另一窗口先办成撤销
  setWindowId('window-B')
  const cancel = cancelRequest(req.id)
  failed(cancel, '撤销办成以失败回执告知未生效')
  eq(getRequest(req.id)!.status, '已撤销', '请求已撤销')
  eq(statusOf('site', 2), '待确认', '点位仍为待确认')
  check(!!getRequest(req.id)!.canceledAt, '撤销时间留痕')

  // 发起窗口迟到的处理结果
  setWindowId('window-A')
  const late = __testing.commitOnly(req)
  eq(late.kind, 'aborted', '迟到提交被中止')
  eq(statusOf('site', 2), '待确认', '迟到结果没有改动点位')

  // 原请求重试也不能让它生效
  const retry = retryRequest(req.id)
  failed(retry, '已撤销请求不能重试')
  eq(statusOf('site', 2), '待确认', '点位最终仍为待确认')
})

// ---- 7. 步行路线登记：起点必须是已正式确认的点位 --------------------------

test('已受理的点位确认可保存路线；撤销成功的那笔不能作为路线依据', () => {
  const siteName = rowOf('site', 2)['点位名称'] as string

  // 待确认点位不能作为起点
  const before = createEntry('route', {
    起始点位: siteName,
    终止点位: '观察点位样例3',
    路段长度: '1.2km',
  })
  failed(before, '待确认起点被领域判定拒绝')
  check(before.message.includes(siteName), '拒绝说明指出起点')

  // 确认受理后可以保存路线
  ok(runAction('site', 2, '确认点位'), '点位确认受理')
  const saved = createEntry('route', {
    起始点位: siteName,
    终止点位: '观察点位样例3',
    路段长度: '1.2km',
  })
  ok(saved, '正式确认点位可作为路线起点')
  eq(rowOf('route', 4)['起始点位'], siteName, '路线保存了该起点')

  // 点位被撤回后，同一起点不能再登记新路线
  ok(runAction('site', 2, '撤回记录'), '点位撤回')
  const after = createEntry('route', {
    起始点位: siteName,
    终止点位: '观察点位样例1',
    路段长度: '0.8km',
  })
  failed(after, '撤回后的点位不能作为路线依据')
})

// ---- 8. 旧待确认点位与已撤回路线：未操作记录字段和状态不变 ----------------

test('跨模块下载清单：未操作记录的业务字段和状态保持原样', () => {
  const beforeSite = exportEntries('site').content
  const beforeWeather = exportEntries('weather').content

  // 用以前保存的待确认点位（seed site#2 即待确认）做一次失败确认
  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '待确认点位确认失败')
  clearWriteFaults()

  // 把一条路线撤回
  ok(runAction('route', 2, '撤回记录'), '路线撤回')
  eq(rowOf('route', 2).status, '已撤回', '路线状态为已撤回')

  // 点位清单：除状态动作外字段不变，状态仍为待确认
  eq(exportEntries('site').content, beforeSite, '点位清单逐字节不变')
  // 另一模块下载：未操作记录完全不变
  eq(exportEntries('weather').content, beforeWeather, '气象模块清单不受影响')
  // 已撤回路线的业务字段也保持，仅状态变化
  const routeLine = exportEntries('route').content
    .split('\n')
    .find((line) => line.startsWith('"2",'))
  check(routeLine?.includes('"步行路线样例2"') ?? false, '撤回路线业务字段保留')
  check(routeLine?.endsWith('"已撤回"') ?? false, '撤回路线状态正确')
})

// ---- 9. 同一待确认点位两个窗口：一次失败一次成功，结果各自可复现 ----------

test('对照失败与成功保存：工作台重查与下载内容都能复现', () => {
  setWindowId('window-A')
  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '窗口 A 保存失败')
  eq(statusOf('site', 2), '待确认', '失败后查询为待确认')
  check(exportEntries('site').content.split('\n').find((l) => l.startsWith('"2",'))?.endsWith('"待确认"') ?? false, '失败后下载为待确认')

  setWindowId('window-B')
  clearWriteFaults()
  ok(runAction('site', 2, '确认点位'), '窗口 B 保存成功')
  eq(statusOf('site', 2), '已确认', '成功后重查为已确认')
  check(exportEntries('site').content.split('\n').find((l) => l.startsWith('"2",'))?.endsWith('"已确认"') ?? false, '成功后下载为已确认')

  // 待办里两笔请求各自可复现
  const all = queryRequests({ module: 'site', entryId: 2 })
  eq(all.length, 2, '同一笔业务动作留下两笔请求')
  eq(new Set(all.map((item) => item.status)), new Set(['存储拒绝', '已受理']), '两笔请求状态分别可查')
  const rejected = all.find((item) => item.status === '存储拒绝')!
  const accepted = all.find((item) => item.status === '已受理')!
  eq(rejected.attempts.at(-1)?.result, 'rejected', '失败请求可复现失败回执')
  eq(accepted.attempts.at(-1)?.result, 'committed', '成功请求可复现受理回执')
  check(!!accepted.receipt, '成功请求受理回执可查')
})

// ---- 10. 概览与台账汇总 ----------------------------------------------------

test('概览统计与待办汇总随真实结果变化', () => {
  const overview0 = loadOverview()
  const siteCard = overview0.modules.find((item) => item.name === '观察点位')!
  eq(siteCard.pending, 2, '初始两个待办点位（草稿+待确认）')

  failNextWrites(ENTRIES_KEY, 1)
  failed(runAction('site', 2, '确认点位'), '拒写')
  clearWriteFaults()
  eq(inboxSummary().rejected, 1, '汇总显示一笔存储拒绝')

  ok(runAction('site', 2, '确认点位'), '重试成功')
  eq(inboxSummary().accepted, 1, '汇总显示一笔已受理')
  const overview1 = loadOverview()
  const siteCard1 = overview1.modules.find((item) => item.name === '观察点位')!
  eq(siteCard1.pending, 1, '确认后待办量下降')
})

test('台账键自身被拒写时返回明确失败且不动正式记录', () => {
  failNextWrites(REQUESTS_KEY, 1)
  const result = runAction('site', 2, '确认点位')
  failed(result, '台账不可写时动作失败')
  check(result.message.includes('待办无法写入本机'), '提示待办写入失败')
  eq(statusOf('site', 2), '待确认', '正式记录未改动')
  eq(queryRequests().length, 0, '没有残留半截待办')
})

// ---- 结果汇总 --------------------------------------------------------------

console.log(`\n通过 ${passed} 项断言，失败 ${failures.length} 项`)
if (failures.length) {
  console.error('失败项：\n - ' + failures.join('\n - '))
  process.exit(1)
}
