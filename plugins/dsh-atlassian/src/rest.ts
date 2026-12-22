import { HttpError } from '@dsh-plugins/shared/http'
import type { ProductSite } from './shared'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** 单次 Atlassian REST 请求的软超时；配合工具管道的协作取消语义。 */
const REQUEST_TIMEOUT_MS = 30_000
/** 通用 REST 响应透出给模型的上限：避免未识别的长尾端点把整段 JSON 灌进上下文。 */
const RAW_RESPONSE_MAX_BYTES = 32 * 1024

export function authHeaders(site: ProductSite, token: string): Record<string, string> {
  if (site.kind === 'cloud') {
    const encoded = Buffer.from(`${site.email ?? ''}:${token}`, 'utf8').toString('base64')
    return { authorization: `Basic ${encoded}` }
  }
  return { authorization: `Bearer ${token}` }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** HTTP 状态 → 面向模型/面板的明确失败；detail 取响应里的错误消息。 */
async function statusError(response: Response, path: string): Promise<HttpError> {
  const raw = await response.text().catch(() => '')
  let detail = ''
  try {
    const parsed = JSON.parse(raw) as {
      errorMessages?: unknown
      message?: unknown
      errors?: unknown
    }
    if (textOf(parsed.message) !== '') detail = textOf(parsed.message)
    const details: string[] = []
    if (Array.isArray(parsed.errorMessages)) {
      details.push(...parsed.errorMessages.filter((item): item is string => typeof item === 'string'))
    }
    if (typeof parsed.errors === 'object' && parsed.errors !== null && !Array.isArray(parsed.errors)) {
      // Jira 字段级错误在 errors 映射里（如 Field 'resolution' cannot be set. ...）。
      // 原文透出，不压缩成固定的「请求失败」。
      for (const [field, message] of Object.entries(parsed.errors as Record<string, unknown>)) {
        if (typeof message === 'string' && message !== '') details.push(`${field}: ${message}`)
      }
    }
    if (details.length > 0) detail = details.join('；')
  } catch {
    detail = raw.slice(0, 200)
  }
  const suffix = detail !== '' ? `：${detail}` : ''
  if (response.status === 401 || response.status === 403) {
    return new HttpError(response.status, `凭据无效或权限不足（HTTP ${response.status}）${suffix}`)
  }
  if (response.status === 404) return new HttpError(404, `未找到（HTTP 404）${suffix}`)
  if (response.status === 429)
    return new HttpError(429, `Atlassian 速率受限（HTTP 429），请稍后重试${suffix}`)
  return new HttpError(response.status, `Atlassian 请求失败（HTTP ${response.status}）${suffix}`)
}

/** 认证头 + 软超时 + 错误映射，Jira / Confluence 两个 client 共用。 */
export function createRestClient(site: ProductSite, token: string, fetchImpl: FetchLike = fetch) {
  const base = site.url.replace(/\/+$/, '')

  /** 公共管道：超时/取消合流 + 认证头 + 状态映射，返回原始 Response 供 JSON / 二进制分头消费。 */
  async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await fetchImpl(url, {
        ...init,
        headers: { accept: 'application/json', ...authHeaders(site, token), ...(init.headers ?? {}) },
        signal: controller.signal,
      })
      if (!response.ok) throw await statusError(response, url)
      return response
    } catch (error) {
      // 调用方取消要保留 AbortError 形态（宿主管道按其落 ABORTED 结果）。
      if (signal?.aborted) throw error
      if (timedOut) throw new HttpError(504, `Atlassian 请求超时（${REQUEST_TIMEOUT_MS / 1000}s）`)
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    const response = await send(`${base}${path}`, init, signal)
    const raw = await response.text()
    // 成功响应允许 204/空体（Jira 的流转、更新就是这个形态）；其它空响应同样返回 undefined。
    if (raw.trim() === '') return undefined
    try {
      return JSON.parse(raw) as unknown
    } catch {
      throw new HttpError(
        502,
        `Atlassian 返回了无法解析的 JSON（HTTP ${response.status}）：${raw.slice(0, 200)}`,
      )
    }
  }

  /** 通用长尾请求：保留 HTTP 状态、原文与截断事实；响应读取有字节上限。 */
  async function rawRequest(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<{
    status: number
    contentType?: string
    text: string
    truncated: boolean
  }> {
    const response = await send(`${base}${path}`, init, signal)
    const contentType = response.headers.get('content-type') ?? undefined
    if (response.body === null) {
      return { status: response.status, contentType, text: '', truncated: false }
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    let truncated = false
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (total + value.byteLength > RAW_RESPONSE_MAX_BYTES) {
          const remaining = RAW_RESPONSE_MAX_BYTES - total
          if (remaining > 0) chunks.push(value.slice(0, remaining))
          total = RAW_RESPONSE_MAX_BYTES
          truncated = true
          await reader.cancel().catch(() => {})
          break
        }
        chunks.push(value)
        total += value.byteLength
      }
    } finally {
      reader.releaseLock()
    }
    return {
      status: response.status,
      contentType,
      text: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8'),
      truncated,
    }
  }

  return {
    async get(path: string, signal?: AbortSignal): Promise<unknown> {
      return request(path, { method: 'GET' }, signal)
    },
    async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
      return request(
        path,
        { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
        signal,
      )
    },
    async put(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
      return request(
        path,
        { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
        signal,
      )
    },
    /** 通用请求入口：调用方负责限定 path 与选择 HTTP 方法，这里仍施加上限与认证。 */
    async request(
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      path: string,
      body?: unknown,
      signal?: AbortSignal,
    ): Promise<{ status: number; contentType?: string; text: string; truncated: boolean }> {
      const init: RequestInit = { method }
      if (body !== undefined && method !== 'GET') {
        init.body = JSON.stringify(body)
        init.headers = { 'content-type': 'application/json' }
      }
      return rawRequest(path, init, signal)
    },
    /** 二进制下载：附件 content 是绝对 URL（认证在宿主域内），返回 Buffer。 */
    async getBinary(url: string, signal?: AbortSignal): Promise<Buffer> {
      const response = await send(url, { method: 'GET' }, signal)
      return Buffer.from(await response.arrayBuffer())
    },
  }
}

export type RestClient = ReturnType<typeof createRestClient>
