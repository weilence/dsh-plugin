import { errMsg } from '@dsh-plugins/shared'
import type { UsageWindowLabel } from './types'

export const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const TIMEOUT_MS = 15_000
const MAX_BODY_CHARS = 1_000_000

export interface OpenCodeGoWindow {
  id: string
  label: UsageWindowLabel
  usedPct: number | null
  resetMs: number | null
}

export type OpenCodeGoQuotaResult =
  | { ok: true; windows: OpenCodeGoWindow[]; queriedAt: number }
  | {
      ok: false
      code: 'unauthorized' | 'not_subscribed' | 'unknown'
      error: string
    }

type Json = Record<string, unknown>

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined
}

function invalid(reason: string): never {
  throw new Error(`OpenCode Go 用量响应无效：${reason}`)
}

function parseMeter(value: unknown, id: string, label: UsageWindowLabel): OpenCodeGoWindow {
  const meter = object(value)
  if (meter === undefined) invalid(`缺少 ${id}`)
  if (meter.status !== 'ok' && meter.status !== 'rate-limited') invalid(`${id}.status 无效`)
  if (typeof meter.percent !== 'number' || !Number.isFinite(meter.percent)) invalid(`${id}.percent 无效`)
  const resetsAt = typeof meter.resetsAt === 'string' ? Date.parse(meter.resetsAt) : Number.NaN
  return {
    id,
    label,
    // rate-limited 是服务端明确的用尽事实；不拿异常的 percent 覆盖它。
    usedPct: meter.status === 'rate-limited' ? 100 : Math.min(100, Math.max(0, meter.percent)),
    resetMs: Number.isFinite(resetsAt) ? resetsAt : null,
  }
}

/** 解析 OpenCode Go 的用量端点：滚动 5 小时、每周、每月；月窗口缺失时不猜，也不拿周窗口顶替。 */
export function parseOpenCodeGoQuota(value: unknown): OpenCodeGoWindow[] {
  const usage = object(object(value)?.usage)
  if (usage === undefined) invalid('缺少 usage')
  const windows: OpenCodeGoWindow[] = [
    parseMeter(usage.rolling, 'rolling', { kind: 'window', windowMins: 300 }),
    parseMeter(usage.weekly, 'weekly', { kind: 'window', windowMins: 10080 }),
  ]
  if (usage.monthly !== undefined) windows.push(parseMeter(usage.monthly, 'monthly', { kind: 'monthly' }))
  return windows
}

function transportError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    error instanceof DOMException ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  )
}

function vendorMessage(body: string): string | undefined {
  try {
    const parsed = object(JSON.parse(body))
    const message = object(parsed?.error)?.message
    return typeof message === 'string' && message.trim() ? message.trim().slice(0, 240) : undefined
  } catch {
    return undefined
  }
}

async function readBody(response: Response): Promise<string> {
  const body = await response.text()
  if (body.length > MAX_BODY_CHARS) throw new Error('OpenCode Go 用量响应超过体积上限')
  return body
}

/**
 * 用 OpenCode Console 登录态（或 Go API Key）读取 Go 套餐额度。
 * 401 由服务层刷新登录令牌后重试一次；工作区没有 Go 订阅是明确的 403。
 */
export async function fetchOpenCodeGoQuota(
  accessToken: string,
  orgID: string,
  options: { fetch?: typeof fetch } = {},
): Promise<OpenCodeGoQuotaResult> {
  const queriedAt = Date.now()
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(OPENCODE_GO_USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-opencode-org-id': orgID,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    })
  } catch (error) {
    if (transportError(error)) throw error
    return { ok: false, code: 'unknown', error: errMsg(error) }
  }
  let body: string
  try {
    body = await readBody(response)
  } catch (error) {
    if (transportError(error)) throw error
    return { ok: false, code: 'unknown', error: errMsg(error) }
  }
  if (response.status === 401) {
    return {
      ok: false,
      code: 'unauthorized',
      error: 'OpenCode Go 用量接口拒绝了登录凭据（HTTP 401）',
    }
  }
  if (response.status === 403) {
    const reason = vendorMessage(body)
    return {
      ok: false,
      code: 'not_subscribed',
      error: `OpenCode Go 用量接口返回 HTTP 403${reason === undefined ? '' : `：${reason}`}`,
    }
  }
  if (!response.ok) {
    return { ok: false, code: 'unknown', error: `OpenCode Go 用量接口返回 HTTP ${response.status}` }
  }
  try {
    return { ok: true, windows: parseOpenCodeGoQuota(JSON.parse(body)), queriedAt }
  } catch (error) {
    return { ok: false, code: 'unknown', error: errMsg(error) }
  }
}
