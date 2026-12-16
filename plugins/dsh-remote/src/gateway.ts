import { createHash, randomUUID } from 'node:crypto'
import type { GatewayAnswer } from './shared'

/** 远端接口应答的读取上限（网关安装的 pnpm 输出会很大，但安装日志走 SSH 侧）。 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

async function readResponse(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'))
  if (declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw new Error(`远端响应超过 ${MAX_RESPONSE_BYTES} 字节限制`)
  }
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  if (reader !== undefined) {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_RESPONSE_BYTES) throw new Error(`远端响应超过 ${MAX_RESPONSE_BYTES} 字节限制`)
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error(`远端接口没有返回 JSON（HTTP ${response.status}）`)
  }
  let result: unknown
  try {
    result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error(`远端接口返回了无效的 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    const detail =
      typeof result === 'object' && result !== null && 'error' in result && typeof result.error === 'string'
        ? `：${result.error}`
        : ''
    throw new Error(`远端接口失败（HTTP ${response.status}）${detail}`)
  }
  return result
}

/** 用启动 token 换实例 browser-auth 的 authority 绑定 Cookie：GET 带 token 的
 *  访问根 URL 应答 303 + `./`，Cookie 名绑定完整 authority（含端口）。实例版本
 *  判定（engine 心跳与连接判定）与插件同步网关共用这一交换。 */
export async function exchangeInstanceCookie(url: URL, signal: AbortSignal): Promise<string> {
  const authentication = await fetch(url, { method: 'GET', redirect: 'manual', signal })
  await authentication.body?.cancel()
  if (authentication.status !== 303 || authentication.headers.get('location') !== './') {
    throw new Error(`远端启动 token 换取 Cookie 失败（HTTP ${authentication.status}）`)
  }
  const name = `dsh-auth-${createHash('sha256').update(url.host).digest('base64url')}`
  const cookies = authentication.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${name}=`))
  if (cookies.length !== 1) throw new Error('远端认证没有返回唯一的 authority 绑定 Cookie')
  const [cookie, ...attributes] = cookies[0].split(';')
  if (
    !cookie ||
    !new RegExp(`^${name}=[A-Za-z0-9_.-]+$`).test(cookie) ||
    attributes.some((attribute) => /^\s*domain\s*=/i.test(attribute)) ||
    !attributes.some((attribute) => /^\s*path=\/$/i.test(attribute))
  ) {
    throw new Error('远端认证 Cookie 的格式或作用域无效')
  }
  return cookie
}

/**
 * 调用远端实例的官方网关（Connection RPC 的 HTTP 形态：`POST /api/<namespace>/
 * <method>`，载荷只含命名 args 对象）。认证复用启动 token 换取的 authority
 * 绑定 Cookie（与实例版本判定同一交换）。网络层失败（网络断、超时、非 JSON
 * 应答）直接 throw；RPC 信封级拒绝按 `ok: false` 返回，业务失败（如安装失败）
 * 在结果值内部表达。
 */
export async function callRemoteGateway(
  url: URL,
  method: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<GatewayAnswer> {
  const cookie = await exchangeInstanceCookie(url, signal)
  const response = await fetch(new URL(`/api/${method}`, url.origin), {
    method: 'POST',
    redirect: 'manual',
    signal,
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      origin: url.origin,
      cookie,
    },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
  })
  // redirect: 'manual' 下 3xx 不会自动跟随——凭据只发往确认过的 origin，
  // 显式拒绝接口自身的跳转（防 Cookie 被引到别处）
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw new Error(`远端网关返回了不允许跟随的跳转（HTTP ${response.status}）`)
  }
  const body = (await readResponse(response)) as {
    type?: unknown
    result?: { ok?: unknown; value?: unknown; error?: { code?: unknown; message?: unknown } }
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    body.type !== 'server-response' ||
    typeof body.result !== 'object' ||
    body.result === null
  ) {
    throw new Error(`远端网关 ${method} 的应答不是有效的 RPC 信封`)
  }
  if (body.result.ok === true) return { ok: true, value: body.result.value }
  return {
    ok: false,
    code: typeof body.result.error?.code === 'string' ? body.result.error.code : 'gateway/unknown',
    message: typeof body.result.error?.message === 'string' ? body.result.error.message : '远端网关调用失败',
  }
}
