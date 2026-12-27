import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization'
import type { NoticeHint } from '../accounts/wire'

export const OPENCODE_CONSOLE_ORIGIN = 'https://opencode.ai/console'
// 官方 @opencode/console 连接器的 client id：登录协议按它的开源实现对齐。
export const OPENCODE_CLIENT_ID = 'opencode-console-cli'
// RFC 8628 的 slow_down 语义：每收到一次该错误，轮询间隔增加 5 秒。
const SLOW_DOWN_PENALTY_MS = 5_000
const MAX_RESPONSE_BYTES = 1024 * 1024

const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

export type OpenCodeLoginErrorCode = 'network' | 'http' | 'invalid-response' | 'rejected' | 'expired'

/** message 不含响应正文与令牌：Console 的响应体可能携带凭据。 */
export class OpenCodeLoginError extends Error {
  constructor(
    readonly code: OpenCodeLoginErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'OpenCodeLoginError'
  }
}

export interface OpenCodeGrant {
  /** Console 服务基址：令牌刷新也发到这里。 */
  server: string
  accessToken: string
  refreshToken: string
  /** access token 的到期时刻（毫秒，本机时钟）。 */
  expiresAt: number
  /** Console 用户 id；身份接口不可用时为空串，只作记录。 */
  accountID: string
  email?: string
  /** 本次登录选中的工作区 id；Go 用量接口按它定位同工作区的订阅。 */
  orgID?: string
}

export interface ConsoleLoginOptions {
  /** Console 服务基址；缺省官方 Console。 */
  server?: string
  signal: AbortSignal
  notify(notice: AuthorizationNotice & { hint?: NoticeHint }): void
  fetch?: typeof fetch
  /** 单调时钟（毫秒）：轮询节奏与截止不受系统时间回拨影响。 */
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

async function fetchJsonRaw(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ status: number; value: unknown }> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, signal, redirect: 'error' })
  } catch (error) {
    if (signal.aborted) throw error
    throw new OpenCodeLoginError('network', '无法连接 OpenCode Console')
  }
  const body = await response.text()
  if (body.length > MAX_RESPONSE_BYTES)
    throw new OpenCodeLoginError('invalid-response', 'OpenCode Console 响应超过体积上限')
  try {
    return { status: response.status, value: JSON.parse(body) }
  } catch {
    return { status: response.status, value: undefined }
  }
}

async function fetchJson(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ status: number; body: Json | undefined }> {
  const { status, value } = await fetchJsonRaw(fetcher, url, init, signal)
  return { status, body: object(value) }
}

function originOf(server: string): string {
  let url: URL
  try {
    url = new URL(server)
  } catch {
    throw new OpenCodeLoginError('invalid-response', 'OpenCode Console 地址无效')
  }
  if (url.protocol !== 'https:')
    throw new OpenCodeLoginError('invalid-response', 'OpenCode Console 地址必须是 https')
  return server.replace(/\/+$/, '')
}

// 授权链接允许相对路径（官方实现按 `${server}/` 解析），但必须落在 Console 同源上：
// 服务端被劫持时也不能把登录页指去别的站点。
function authorizeUrlOf(verification: string, server: string): URL {
  let url: URL
  try {
    url = new URL(verification, `${server}/`)
  } catch {
    throw new OpenCodeLoginError('invalid-response', 'OpenCode 登录初始化返回了无效响应')
  }
  if (url.protocol !== 'https:' || url.origin !== new URL(`${server}/`).origin)
    throw new OpenCodeLoginError('invalid-response', 'OpenCode 登录初始化把授权链接指向了别的站点')
  return url
}

/** 身份只用于路由名的账号后缀，取不到不阻塞登录。 */
async function identityOf(
  fetcher: typeof fetch,
  server: string,
  accessToken: string,
  signal: AbortSignal,
): Promise<{ accountID: string; email?: string }> {
  try {
    const user = await fetchJson(
      fetcher,
      `${server}/api/user`,
      { headers: { authorization: `Bearer ${accessToken}` } },
      signal,
    )
    const id = text(user.body?.id) ?? ''
    const email = text(user.body?.email)
    return { accountID: id, ...(email === undefined ? {} : { email }) }
  } catch {
    return { accountID: '' }
  }
}

/**
 * 登录态的 Console 工作区列表：设备授权返回的 org_id 优先；旧凭据没有它时，
 * 仅唯一工作区可无歧义补出，多工作区必须重新登录选定。
 */
export async function consoleOrgIDs(options: {
  server: string
  accessToken: string
  fetch?: typeof fetch
  signal?: AbortSignal
}): Promise<string[]> {
  const fetcher = options.fetch ?? fetch
  const server = originOf(options.server)
  const signal = options.signal ?? AbortSignal.timeout(15_000)
  const response = await fetchJsonRaw(
    fetcher,
    `${server}/api/orgs`,
    { headers: { authorization: `Bearer ${options.accessToken}`, accept: 'application/json' } },
    signal,
  )
  if (response.status < 200 || response.status >= 300) {
    const code = response.status >= 500 ? 'network' : 'http'
    throw new OpenCodeLoginError(code, `OpenCode Console 工作区列表返回 HTTP ${response.status}`)
  }
  if (!Array.isArray(response.value)) {
    throw new OpenCodeLoginError('invalid-response', 'OpenCode Console 工作区列表响应无效')
  }
  const ids = new Set<string>()
  for (const entry of response.value) {
    const id = text(object(entry)?.id)
    if (id === undefined)
      throw new OpenCodeLoginError('invalid-response', 'OpenCode Console 工作区列表响应无效')
    ids.add(id)
  }
  return [...ids]
}

/**
 * OpenCode Console 的设备授权登录：init 取授权地址，浏览器批准后由本侧按 RFC 8628
 * 轮询令牌端点，不需要本机回调服务器，凭据（含 refresh）自动落位。
 */
export async function consoleLogin(options: ConsoleLoginOptions): Promise<OpenCodeGrant> {
  const fetcher = options.fetch ?? fetch
  const now = options.now ?? (() => performance.now())
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const { signal } = options
  const server = originOf(options.server ?? OPENCODE_CONSOLE_ORIGIN)
  const init = await fetchJson(
    fetcher,
    `${server}/auth/device/code`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: OPENCODE_CLIENT_ID, supports_org_scope: true }),
    },
    signal,
  )
  if (!init.body)
    throw new OpenCodeLoginError(
      init.status < 500 ? 'http' : 'network',
      `OpenCode 登录初始化返回 HTTP ${init.status}`,
    )
  const device = object(init.body)
  const deviceCode = text(device?.device_code)
  const intervalSec = number(device?.interval)
  const intervalMs = intervalSec === undefined ? undefined : intervalSec * 1000
  const expiresIn = number(device?.expires_in)
  const verification = text(device?.verification_uri_complete)
  const authorize = verification === undefined ? undefined : authorizeUrlOf(verification, server)
  if (
    deviceCode === undefined ||
    authorize === undefined ||
    intervalMs === undefined ||
    intervalMs < 1_000 ||
    expiresIn === undefined
  ) {
    throw new OpenCodeLoginError('invalid-response', 'OpenCode 登录初始化返回了无效响应')
  }
  options.notify({ message: '打开此页面完成 OpenCode 登录', url: authorize.toString(), hint: 'openLink' })

  const deadline = now() + expiresIn * 1000
  let interval = intervalMs
  let nextPollAt = 0
  for (;;) {
    signal.throwIfAborted()
    const at = now()
    if (at >= deadline) throw new OpenCodeLoginError('expired', 'OpenCode 登录等待授权超时')
    if (at >= nextPollAt) {
      nextPollAt = at + interval
      // 轮询是唯一完成路径：单次断网或 5xx 不能终止 flow，按服务端间隔下一轮再试。
      const poll = await fetchJson(
        fetcher,
        `${server}/auth/device/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grant_type: DEVICE_CODE_GRANT,
            device_code: deviceCode,
            client_id: OPENCODE_CLIENT_ID,
          }),
        },
        signal,
      ).catch((error: unknown) => {
        if (
          error instanceof OpenCodeLoginError &&
          (error.code === 'network' || error.code === 'invalid-response')
        )
          return undefined
        throw error
      })
      if (poll !== undefined) {
        const accessToken = text(poll.body?.access_token)
        const refreshToken = text(poll.body?.refresh_token)
        const tokenExpiresIn = number(poll.body?.expires_in)
        const orgID = text(poll.body?.org_id)
        if (accessToken !== undefined) {
          if (refreshToken === undefined || tokenExpiresIn === undefined)
            throw new OpenCodeLoginError('invalid-response', 'OpenCode 登录服务返回的凭据不完整')
          const identity = await identityOf(fetcher, server, accessToken, signal)
          return {
            server,
            accessToken,
            refreshToken,
            expiresAt: Date.now() + tokenExpiresIn * 1000,
            ...identity,
            ...(orgID === undefined ? {} : { orgID }),
          }
        }
        const error = text(poll.body?.error)
        if (error === 'authorization_pending') {
          // 人还没批准，按服务端间隔继续等。
        } else if (error === 'slow_down') {
          interval += SLOW_DOWN_PENALTY_MS
        } else if (error !== undefined) {
          throw new OpenCodeLoginError('rejected', `OpenCode 授权未完成（${error}）`)
        } else if (poll.status >= 500) {
          // 5xx 与断网同样对待：按服务端间隔下一轮再试。
        } else if (poll.status >= 400) {
          throw new OpenCodeLoginError('http', `OpenCode 登录查询返回 HTTP ${poll.status}`)
        } else {
          throw new OpenCodeLoginError('invalid-response', 'OpenCode 登录查询返回了无效响应')
        }
      }
    }
    await sleep(Math.min(interval, Math.max(0, deadline - now())))
  }
}

export interface ConsoleRefreshOptions {
  server: string
  refreshToken: string
  fetch?: typeof fetch
  signal?: AbortSignal
}

/** 用 refresh token 换新令牌；服务端返回 invalid_grant 时登录已失效，账号需要重新登录。 */
export async function refreshConsoleToken(
  options: ConsoleRefreshOptions,
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number; orgID?: string }> {
  const fetcher = options.fetch ?? fetch
  const signal = options.signal ?? new AbortController().signal
  const server = originOf(options.server)
  const response = await fetchJson(
    fetcher,
    `${server}/auth/device/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: options.refreshToken,
        client_id: OPENCODE_CLIENT_ID,
      }),
    },
    signal,
  )
  const error = text(response.body?.error)
  if (error === 'invalid_grant') throw new OpenCodeLoginError('rejected', 'OpenCode 登录已失效，请重新登录')
  const accessToken = text(response.body?.access_token)
  const refreshToken = text(response.body?.refresh_token)
  const expiresIn = number(response.body?.expires_in)
  if (accessToken === undefined || refreshToken === undefined || expiresIn === undefined)
    throw new OpenCodeLoginError(
      response.status >= 500 ? 'network' : 'invalid-response',
      `OpenCode 登录续期返回 HTTP ${response.status}`,
    )
  const orgID = text(response.body?.org_id)
  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
    ...(orgID === undefined ? {} : { orgID }),
  }
}
