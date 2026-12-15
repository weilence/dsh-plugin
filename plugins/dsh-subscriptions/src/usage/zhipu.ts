import { errMsg } from '@dsh-plugins/shared'
import type { UsageFailureCode, UsageWindowLabel } from './types'

export interface QuotaWindow {
  id: string
  label: UsageWindowLabel
  /** API percentage（已用百分比，0-100）；展示时换算为剩余。 */
  usedPct: number | null
  resetMs: number | null
}

export type UsageResult =
  | { ok: true; windows: QuotaWindow[]; queriedAt: number }
  | { ok: false; code: UsageFailureCode; error: string }

const QUOTA_URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'
const TIMEOUT_MS = 20_000
const MAX_BODY_CHARS = 4_000_000

interface QuotaWireItem {
  type?: unknown
  unit?: unknown
  percentage?: unknown
  nextResetTime?: unknown
  /** 工具调用（TIME_LIMIT）窗口附带，本插件不消费。 */
  usageDetails?: unknown
}

// 导出仅为单测；运行时仅经 fetchZhipuQuota 间接触发。
export interface QuotaWireBody {
  success?: boolean
  msg?: string
  data?: { limits?: QuotaWireItem[] }
}

function toNum(v: unknown) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return n === n ? n : null
}

function clampPct(v: number | null) {
  if (v === null) return null
  return Math.min(100, Math.max(0, v))
}

// wire 观察事实：TOKENS_LIMIT 的 unit 3 = 5 小时窗口、6 = 每周窗口；TIME_LIMIT 是工具调用按次窗口。
function labelFor(type: string, unit: number | null): UsageWindowLabel {
  if (type === 'TIME_LIMIT') return { kind: 'toolCalls' }
  if (type === 'TOKENS_LIMIT' && unit === 3) return { kind: 'window', windowMins: 300 }
  if (type === 'TOKENS_LIMIT' && unit === 6) return { kind: 'window', windowMins: 10080 }
  return { kind: 'text', text: type }
}

// fetch 对 4xx/5xx 不抛错；体积超限拒绝解析。
async function readBody(res: Response) {
  const text = await res.text()
  if (text.length > MAX_BODY_CHARS) throw new Error('响应超过体积上限，已拒绝解析')
  return text
}

// 导出仅为单测（纯函数，无 IO）。
// wire 格式（实测）：data.limits[] 条目形如
//   { type: 'TOKENS_LIMIT', unit: 3, percentage }   → 5 小时窗口
//   { type: 'TOKENS_LIMIT', unit: 6, percentage }   → 每周窗口
//   { type: 'TIME_LIMIT',   unit: 5, percentage,
//     usageDetails: [{ modelCode, usage }] }        → 工具调用（按次）
// percentage 是已用百分比；未知 type 原样保留（label 回退为 type），顺序即
// 接口顺序。
export function parseQuota(body: QuotaWireBody): QuotaWindow[] {
  if (body && body.success === false) {
    throw new Error(String(body?.msg || '接口返回错误'))
  }
  const data = body && body.data
  if (!data || typeof data !== 'object') throw new Error('响应缺少 data 字段')
  const limits = Array.isArray(data.limits) ? data.limits : []
  const windows: QuotaWindow[] = []
  for (const item of limits) {
    if (!item || typeof item !== 'object') continue
    const type = typeof item.type === 'string' ? item.type : ''
    if (!type) continue
    windows.push({
      id: type + '#' + (toNum(item.unit) ?? '?'),
      label: labelFor(type, toNum(item.unit)),
      usedPct: clampPct(toNum(item.percentage)),
      resetMs: toNum(item.nextResetTime),
    })
  }
  if (windows.length === 0) throw new Error('响应缺少配额条目')
  return windows
}

// 传输类失败（fetch 抛 TypeError / DOMException：DNS、断连、超时）意味着没有拿到
// 应答，原样抛出交由服务层降级；拿到应答后的失败（HTTP 状态、坏 JSON、体积超限、
// success:false）归入 UsageResult 如实上报。导出供服务层判别与单测。
export function isTransportError(error: unknown) {
  return (
    error instanceof TypeError ||
    error instanceof DOMException ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  )
}

/** 用账号当前的请求凭据（PAT）读套餐额度；缓存归调用方，令牌只留在 host half。 */
export async function fetchZhipuQuota(
  token: string,
  options: { fetch?: typeof fetch } = {},
): Promise<UsageResult> {
  const queriedAt = Date.now()
  try {
    const res = await (options.fetch ?? fetch)(QUOTA_URL, {
      method: 'GET',
      // Authorization 头直接携带原始凭据，不加 Bearer 前缀。
      headers: { Authorization: token, 'Content-Type': 'application/json', Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`智谱额度接口返回 HTTP ${res.status}`)
    return { ok: true, windows: parseQuota(JSON.parse(await readBody(res))), queriedAt }
  } catch (error) {
    if (isTransportError(error)) throw error
    return { ok: false, code: 'unknown', error: errMsg(error) }
  }
}
