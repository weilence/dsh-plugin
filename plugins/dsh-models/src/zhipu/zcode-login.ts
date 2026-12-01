import { randomBytes } from 'node:crypto'
import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization'

export const ZCODE_OAUTH_ORIGIN = 'https://zcode.z.ai'
// 服务端 flow 寿命固定 300 秒；本机只按剩余寿命起计时，到期与否以服务端 3004 为准。
const FLOW_MAX_LIFETIME_MS = 300_000
const MAX_RESPONSE_BYTES = 1024 * 1024

export type ZcodeLoginProvider = 'bigmodel' | 'zai'

export type ZcodeLoginErrorCode = 'network' | 'http' | 'invalid-response' | 'rejected' | 'expired'

/** message 不含响应正文与令牌：ZCode 的响应体可能携带凭据。 */
export class ZcodeLoginError extends Error {
  constructor(
    readonly code: ZcodeLoginErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ZcodeLoginError'
  }
}

export interface ZcodeGrant {
  accessToken: string
  refreshToken?: string
  profile: { name: string }
}

export interface ZcodeLoginOptions {
  provider: ZcodeLoginProvider
  signal: AbortSignal
  notify(notice: AuthorizationNotice): void
  fetch?: typeof fetch
  /** 单调时钟（毫秒）：轮询间隔不受系统时间回拨影响。 */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

type Json = Record<string, unknown>

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

async function fetchJson(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ status: number; body: Json | undefined }> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, signal, redirect: 'error' })
  } catch (error) {
    if (signal.aborted) throw error
    throw new ZcodeLoginError('network', '无法连接 ZCode 登录服务')
  }
  const body = await response.text()
  if (body.length > MAX_RESPONSE_BYTES)
    throw new ZcodeLoginError('invalid-response', 'ZCode 登录响应超过体积上限')
  try {
    return { status: response.status, body: object(JSON.parse(body)) }
  } catch {
    return { status: response.status, body: undefined }
  }
}

function dataOf(body: Json | undefined): Json {
  if (body === undefined || (body.code !== 0 && body.code !== '0')) {
    throw new ZcodeLoginError('invalid-response', text(body?.msg) || 'ZCode 登录服务返回了无效响应')
  }
  const data = object(body.data)
  if (data === undefined) throw new ZcodeLoginError('invalid-response', 'ZCode 登录服务返回了无效响应')
  return data
}

function grantOf(data: Json, provider: ZcodeLoginProvider): ZcodeGrant | 'pending' {
  const status = text(data.status)
  if (status === 'pending') return 'pending'
  if (status === 'failed') throw new ZcodeLoginError('rejected', 'ZCode 授权未完成')
  if (status !== 'ready') throw new ZcodeLoginError('invalid-response', 'ZCode 登录服务返回了无效响应')
  const source = object(provider === 'zai' ? data.zai : data.bigmodel)
  const accessToken = text(source?.access_token) ?? text(source?.accessToken)
  const user = object(data.user)
  const name = text(user?.name) ?? text(user?.email) ?? text(user?.user_id)
  if (accessToken === undefined || name === undefined) {
    throw new ZcodeLoginError('invalid-response', 'ZCode 登录服务返回的凭据不完整')
  }
  const refreshToken = text(source?.refresh_token) ?? text(source?.refreshToken)
  return { accessToken, profile: { name }, ...(refreshToken === undefined ? {} : { refreshToken }) }
}

/**
 * ZCode 的浏览器授权登录：init 取授权地址，浏览器授权后由本侧凭 poll_token 轮询结果，
 * 不需要本机回调服务器。
 */
export async function zcodeLogin(options: ZcodeLoginOptions): Promise<ZcodeGrant> {
  const fetcher = options.fetch ?? fetch
  const now = options.now ?? (() => performance.now())
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const { signal } = options
  const pollToken = randomBytes(32).toString('hex')
  const init = await fetchJson(
    fetcher,
    `${ZCODE_OAUTH_ORIGIN}/api/v1/oauth/cli/init`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${pollToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: options.provider }),
    },
    signal,
  )
  if (!init.body)
    throw new ZcodeLoginError(
      init.status < 500 ? 'http' : 'network',
      `ZCode 登录初始化返回 HTTP ${init.status}`,
    )
  const flow = dataOf(init.body)
  const flowId = text(flow.flow_id)
  const intervalSec = number(flow.poll_interval_sec)
  const intervalMs = intervalSec === undefined ? undefined : intervalSec * 1000
  const expiresAt = number(flow.expires_at)
  let authorize: URL
  try {
    authorize = new URL(text(flow.authorize_url) ?? '')
  } catch {
    throw new ZcodeLoginError('invalid-response', 'ZCode 登录初始化返回了无效响应')
  }
  // 剩余寿命用同一响应里的服务端时钟相减，本机时钟偏差不会吃掉 flow 寿命；server_time 缺失才退回本机时钟。
  const serverTime = number(flow.server_time) ?? Date.now() / 1000
  const remainingMs = expiresAt === undefined ? NaN : (expiresAt - serverTime) * 1000
  if (
    flowId === undefined ||
    authorize.protocol !== 'https:' ||
    !authorize.searchParams.get('state') ||
    intervalMs === undefined ||
    intervalMs < 1_000 ||
    !(remainingMs > intervalMs)
  ) {
    throw new ZcodeLoginError('invalid-response', 'ZCode 登录初始化返回了无效响应')
  }
  options.notify({ message: '打开此页面完成智谱授权', url: authorize.toString() })

  const pollUrl = `${ZCODE_OAUTH_ORIGIN}/api/v1/oauth/cli/poll/${encodeURIComponent(flowId)}`
  const deadline = now() + Math.min(FLOW_MAX_LIFETIME_MS, remainingMs)
  let nextPollAt = 0
  for (;;) {
    signal.throwIfAborted()
    const at = now()
    if (at >= deadline) throw new ZcodeLoginError('expired', 'ZCode 登录等待授权超时')
    if (at >= nextPollAt) {
      nextPollAt = at + intervalMs
      // 轮询是唯一完成路径：单次断网或 5xx 不能终止 flow，按服务端间隔下一轮再试。
      const poll = await fetchJson(
        fetcher,
        pollUrl,
        { headers: { Authorization: `Bearer ${pollToken}` } },
        signal,
      ).catch((error: unknown) => {
        if (
          error instanceof ZcodeLoginError &&
          (error.code === 'network' || error.code === 'invalid-response')
        )
          return undefined
        throw error
      })
      if (poll !== undefined) {
        // 4xx 是终态（408 / 429 除外）；过期由服务端以 400 / 3004 判定。
        if (poll.status >= 400 && poll.status < 500 && poll.status !== 408 && poll.status !== 429) {
          if (poll.status === 400 && poll.body?.code === 3004)
            throw new ZcodeLoginError('expired', 'ZCode 登录等待授权超时')
          throw new ZcodeLoginError('http', `ZCode 登录查询返回 HTTP ${poll.status}`)
        }
        if (poll.status < 300 && poll.body !== undefined) {
          const grant = grantOf(dataOf(poll.body), options.provider)
          if (grant !== 'pending') return grant
        }
      }
    }
    await sleep(Math.min(intervalMs, Math.max(0, deadline - now())))
  }
}
