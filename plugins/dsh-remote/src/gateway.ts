import { createHash, randomUUID } from 'node:crypto'
import type { GatewayAnswer, InstanceRouteAnswer } from './shared'

/** 远端接口应答的读取上限（网关安装的 pnpm 输出会很大，但安装日志走 SSH 侧）。 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

/** 启动 token 换 Cookie 的认证交换未拿到分类结果（如 HTTP 401）：状态码随错误
 *  一并交给调用方，引擎据此把「实例进程重启换了 token」与网络错误区分开。 */
export class InstanceAuthFailure extends Error {
  constructor(
    readonly status: number,
    message = `远端启动 token 换取 Cookie 失败（HTTP ${status}）`,
  ) {
    super(message)
    this.name = 'InstanceAuthFailure'
  }
}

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
    throw new InstanceAuthFailure(authentication.status)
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

/**
 * 调用远端实例里本插件自己注册的路由（`POST <path>`，与 /version 同一道实例
 * browser-auth 栅栏：token 换 Cookie 认证）。载荷二选一：JSON 对象（content-type
 * application/json）或二进制字节（application/octet-stream）。网络层失败直接
 * throw；HTTP 状态与应答原文交调用方解释——同步路由的 404 语义（远端插件旧版）
 * 由引擎显式化。
 */
export async function callInstanceRoute(
  url: URL,
  path: string,
  payload: { json?: unknown; bytes?: Uint8Array },
  signal: AbortSignal,
): Promise<InstanceRouteAnswer> {
  const cookie = await exchangeInstanceCookie(url, signal)
  const bytes = payload.bytes
  const response = await fetch(new URL(path, url.origin), {
    method: 'POST',
    redirect: 'manual',
    signal,
    headers: {
      'content-type': bytes === undefined ? 'application/json' : 'application/octet-stream',
      'sec-fetch-site': 'same-origin',
      origin: url.origin,
      cookie,
    },
    body: bytes === undefined ? JSON.stringify(payload.json ?? {}) : Buffer.from(bytes),
  })
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw new Error(`实例路由返回了不允许跟随的跳转（HTTP ${response.status}）`)
  }
  const declared = Number(response.headers.get('content-length'))
  if (declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw new Error(`实例路由响应超过 ${MAX_RESPONSE_BYTES} 字节限制`)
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
        if (size > MAX_RESPONSE_BYTES) throw new Error(`实例路由响应超过 ${MAX_RESPONSE_BYTES} 字节限制`)
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  const text = Buffer.concat(chunks).toString('utf8')
  let json: unknown = null
  if (/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
  }
  return { status: response.status, json, text: text.length > 800 ? `${text.slice(0, 800)}…` : text }
}

/** Node 内置 WebSocket（undici）的最小结构面：握手头是 undici 的扩展选项，
 *  标准 WebIDL 声明不覆盖它——这里只声明本函数用到的字段。 */
interface WsLike {
  /** 1 = OPEN（DOM/undici 同值）。 */
  readonly readyState: number
  send(text: string): void
  close(): void
  addEventListener(
    type: 'open' | 'message' | 'error' | 'close',
    listener: (event: { readonly data?: unknown }) => void,
  ): void
}

type WsConstructor = new (url: string | URL, options?: { headers?: Record<string, string> }) => WsLike

function builtinWebSocket(): WsConstructor {
  const ctor = (globalThis as { WebSocket?: WsConstructor }).WebSocket
  if (ctor === undefined) throw new Error('运行时没有内置 WebSocket 客户端，无法打开远端流通道')
  return ctor
}

/**
 * 打开远端实例官方流式 Remote 的 WebSocket mux（`/api/remote.mux`），取该逻辑
 * 流的首个数据帧后立即取消并断开。流式 Remote 不能走 HTTP 网关（官方实现里
 * 流必须经流载体），这是官方 web 客户端同一条 mux 协议（open → item/end/error，
 * cancel 收尾）在宿主侧的最小用法——MCP 同步用它取 `connectors/watchServers`
 * 的清单帧（列表 + revision）。网络层失败直接 throw；信封语义与
 * callRemoteGateway 一致（ok: false = 协议级失败，业务判定交给调用方）。
 */
export async function openRemoteStreamFirst(
  url: URL,
  endpoint: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  timeoutMs = 30_000,
): Promise<GatewayAnswer> {
  const cookie = await exchangeInstanceCookie(url, signal)
  const wsUrl = new URL('/api/remote.mux', url.origin)
  wsUrl.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const WebSocketCtor = builtinWebSocket()
  return await new Promise<GatewayAnswer>((resolve) => {
    const socket = new WebSocketCtor(wsUrl, {
      headers: { cookie, origin: url.origin, 'sec-fetch-site': 'same-origin' },
    })
    const streamId = randomUUID()
    let settled = false
    const settle = (answer: GatewayAnswer): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      // 官方客户端语义：拿到所需帧后显式 cancel 服务端的逻辑流再断开
      try {
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'cancel', streamId }))
      } catch {
        // socket 已不可写：close 收尾即可，取消语义由断开兜底
      }
      try {
        socket.close()
      } catch {
        // 已关闭或从未打开：无可清理
      }
      resolve(answer)
    }
    const timer = setTimeout(
      () =>
        settle({
          ok: false,
          code: 'gateway-timeout',
          message: `远端流通道 ${endpoint} 超过 ${timeoutMs}ms 没有给出首帧`,
        }),
      timeoutMs,
    )
    const onAbort = (): void =>
      settle({ ok: false, code: 'gateway-aborted', message: `远端流通道 ${endpoint} 已中止` })
    signal.addEventListener('abort', onAbort, { once: true })
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
    })
    socket.addEventListener('message', (event) => {
      let frame: unknown
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return // 非 JSON 帧（心跳 / 探针文本）：协议帧按 streamId 过滤即可
      }
      if (typeof frame !== 'object' || frame === null) return
      const record = frame as {
        type?: unknown
        streamId?: unknown
        value?: unknown
        error?: { code?: unknown; message?: unknown }
      }
      if (record.streamId !== streamId) return
      if (record.type === 'item') {
        settle(
          record.value === undefined
            ? { ok: false, code: 'gateway-stream', message: `远端流 ${endpoint} 的首帧没有携带数据` }
            : { ok: true, value: record.value },
        )
      } else if (record.type === 'end') {
        settle({ ok: false, code: 'gateway-stream', message: `远端流 ${endpoint} 在首个数据帧之前结束` })
      } else if (record.type === 'error') {
        settle({
          ok: false,
          code: typeof record.error?.code === 'string' ? record.error.code : 'gateway-stream',
          message: typeof record.error?.message === 'string' ? record.error.message : '远端流失败',
        })
      }
    })
    socket.addEventListener('close', () =>
      settle({ ok: false, code: 'gateway-closed', message: `远端流通道 ${endpoint} 在首帧之前关闭` }),
    )
    socket.addEventListener('error', () =>
      settle({ ok: false, code: 'gateway-closed', message: `远端流通道 ${endpoint} 连接失败` }),
    )
  })
}
