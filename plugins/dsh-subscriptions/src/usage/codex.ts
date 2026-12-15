import type { AccountEnvelope } from '../accounts/credential-store'

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const DEFAULT_TIMEOUT_MS = 8_000
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

export interface CodexQuotaWindow {
  bucketId?: string
  bucketName?: string
  kind: 'primary' | 'secondary'
  usedPct: number
  resetMs: number
  windowMins?: number
}

export interface CodexQuota {
  windows: CodexQuotaWindow[]
}

export type CodexQuotaErrorCode =
  | 'not_signed_in'
  | 'credential_error'
  | 'refresh_error'
  | 'timeout'
  | 'http_error'
  | 'request_error'
  | 'invalid_wire'

export class CodexQuotaError extends Error {
  constructor(
    readonly code: CodexQuotaErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'CodexQuotaError'
  }
}

export interface CodexQuotaOptions {
  fetch?: typeof fetch
  timeoutMs?: number
  maxBodyBytes?: number
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalid(detail: string): never {
  throw new CodexQuotaError('invalid_wire', `ChatGPT 配额响应无效：${detail}`)
}

export interface CodexCredential {
  /** 账号当前的 access token；拿不到即视为未登录。 */
  access: string | undefined
  accountId: string
}

/** 从账号凭据记录取 ChatGPT 账号标识；access 由调用方经 pi-ai 刷新后提供，这里只校验形状。 */
export function codexAccountIdOf(envelope: AccountEnvelope | undefined): string {
  const credential =
    envelope?.kind === 'oauth' ? (envelope.credential as Record<string, unknown> | null) : null
  if (credential?.type !== 'oauth') invalid('凭据不是 Codex OAuth grant')
  const accountId = credential.accountId
  if (typeof accountId !== 'string' || !accountId)
    throw new CodexQuotaError('not_signed_in', 'Codex 账号尚未登录 ChatGPT')
  return accountId
}

function parseWindow(
  value: unknown,
  kind: 'primary' | 'secondary',
  bucketId: string,
  bucketName: string | undefined,
): CodexQuotaWindow | undefined {
  if (value === null || value === undefined) return undefined
  if (!object(value)) invalid(`${kind} 窗口不是对象`)
  const {
    used_percent: used,
    reset_at: reset,
    limit_window_seconds: duration,
    reset_after_seconds: after,
  } = value
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) {
    invalid(`${kind}.used_percent 无效`)
  }
  if (typeof reset !== 'number' || !Number.isSafeInteger(reset) || reset < 0) {
    invalid(`${kind}.reset_at 无效`)
  }
  if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration <= 0) {
    invalid(`${kind}.limit_window_seconds 无效`)
  }
  if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0) {
    invalid(`${kind}.reset_after_seconds 无效`)
  }
  const resetMs = reset * 1000
  if (!Number.isSafeInteger(resetMs)) invalid(`${kind}.reset_at 超出毫秒时间戳范围`)
  return {
    bucketId,
    ...(bucketName === undefined ? {} : { bucketName }),
    kind,
    usedPct: used,
    resetMs,
    windowMins: duration / 60,
  }
}

function parseBucket(value: unknown, bucketId: string, bucketName?: string): CodexQuotaWindow[] {
  if (!object(value)) invalid('rate_limit 不是对象')
  const windows: CodexQuotaWindow[] = []
  for (const [field, kind] of [
    ['primary_window', 'primary'],
    ['secondary_window', 'secondary'],
  ] as const) {
    const window = parseWindow(value[field], kind, bucketId, bucketName)
    if (window !== undefined) windows.push(window)
  }
  return windows
}

function parseUsage(value: unknown): CodexQuota {
  if (!object(value) || typeof value.plan_type !== 'string' || !value.plan_type) {
    invalid('plan_type 无效')
  }
  const windows: CodexQuotaWindow[] = []
  if (value.rate_limit != null) windows.push(...parseBucket(value.rate_limit, 'codex', 'Codex'))
  if (value.additional_rate_limits != null) {
    if (!Array.isArray(value.additional_rate_limits)) invalid('additional_rate_limits 不是数组')
    const ids = new Set(['codex'])
    for (const entry of value.additional_rate_limits) {
      if (!object(entry) || typeof entry.limit_name !== 'string' || !entry.limit_name) {
        invalid('additional_rate_limits.limit_name 无效')
      }
      if (typeof entry.metered_feature !== 'string' || !entry.metered_feature) {
        invalid('additional_rate_limits.metered_feature 无效')
      }
      if (ids.has(entry.metered_feature)) invalid('additional_rate_limits 桶 ID 重复')
      ids.add(entry.metered_feature)
      if (entry.rate_limit != null) {
        windows.push(...parseBucket(entry.rate_limit, entry.metered_feature, entry.limit_name))
      }
    }
  }
  if (!windows.length) invalid('没有可展示的 ChatGPT 配额窗口')
  return { windows }
}

async function readBounded(response: Response, maxBodyBytes: number): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) invalid('响应缺少正文')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBodyBytes) invalid(`响应超过 ${maxBodyBytes} 字节上限`)
      chunks.push(value)
    }
  } catch (cause) {
    if (cause instanceof CodexQuotaError) throw cause
    throw new CodexQuotaError('request_error', '读取 ChatGPT 配额响应失败', { cause })
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
  } catch (cause) {
    throw new CodexQuotaError('invalid_wire', 'ChatGPT 配额响应不是有效 JSON', { cause })
  }
}

/** 用账号当前有效的 access token 读取限额；令牌刷新归账号运行时，这里只发请求。 */
export async function readCodexQuota(
  credential: CodexCredential,
  options: CodexQuotaOptions = {},
): Promise<CodexQuota> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs 必须为正整数')
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new RangeError('maxBodyBytes 必须为正整数')
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = async (): Promise<CodexQuota> => {
    if (typeof credential.access !== 'string' || !credential.access) {
      throw new CodexQuotaError('not_signed_in', 'Codex 账号尚未登录 ChatGPT')
    }
    let response: Response
    try {
      response = await (options.fetch ?? fetch)(USAGE_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${credential.access}`,
          'ChatGPT-Account-ID': credential.accountId,
        },
        signal: controller.signal,
        redirect: 'error',
      })
    } catch (cause) {
      throw new CodexQuotaError('request_error', '请求 ChatGPT 配额失败', { cause })
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new CodexQuotaError('http_error', `ChatGPT 配额请求返回 HTTP ${response.status}`)
    }
    return parseUsage(await readBounded(response, maxBodyBytes))
  }
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new CodexQuotaError('timeout', `ChatGPT 配额查询超过 ${timeoutMs} ms`))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    controller.abort()
  }
}
