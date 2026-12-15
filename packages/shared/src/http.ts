import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// ctx.webServer 与 ctx.connection 的 Context 声明合并（type-only，不进产物）。
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { errMsg } from './index'

/** 携带 HTTP 状态的业务错误。 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export const MAX_BODY_BYTES = 2 * 1024 * 1024

// URL.hostname 保留 IPv6 字面量的方括号；127/8 整段都是 loopback，但
// 八位组须 ≤255（Host 头未经 URL 解析时可能携带 127.256.0.1 之类的畸形值）。
const LOOPBACK_IPV4 = /^127(?:\.(?:\d{1,2}|1\d{2}|2[0-4]\d|25[0-5])){3}$/

export function isLoopbackHostname(hostname: string) {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  return bare === 'localhost' || bare === '::1' || bare === '0:0:0:0:0:0:0:1' || LOOPBACK_IPV4.test(bare)
}

// loopback 绑定接受 localhost / 127.x / ::1 多种拼写；非 loopback 的 Host
// 头一律拒绝——这是本同源接口不服务 DNS-rebinding 页面的依据。
export function isExpectedHost(req: IncomingMessage, expectedHost: string) {
  const authority = req.headers.host
  if (!authority || /[\/@?#]/.test(authority)) return false
  try {
    const actual = new URL(`http://${authority}`).hostname
    if (actual === expectedHost) return true
    return isLoopbackHostname(expectedHost) && isLoopbackHostname(actual)
  } catch {
    return false
  }
}

// 跨站请求（含预检外的简单 POST）不带可用的 sec-fetch-site 同源标记；
// dsh-app: 自定义协议页面该头缺失，与 same-origin 同等放行。
export function isTrustedFetch(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  return site === undefined || site === 'same-origin' || site === 'none'
}

export function writeJson(res: ServerResponse, status: number, body: object) {
  const payload = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.byteLength),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('JSON 请求体限额必须是正整数')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new HttpError(413, '请求体过大')
    chunks.push(chunk as Buffer)
  }
  if (chunks.length === 0) throw new HttpError(400, '缺少 JSON 请求体')
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new HttpError(400, '请求体必须是 JSON 对象')
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, '无效的 JSON 请求体')
  }
}

/** 一条桥接路由的执行入参：GET 时 body 为空对象。 */
export interface BridgeRouteInput {
  url: URL
  body: Record<string, unknown>
}

export interface BridgeRoute {
  path: string
  method: 'GET' | 'POST'
  /** 插件子协议头（POST 校验请求头值 '1'；client half 的 createBridgeClient 随 POST 发送）。 */
  header: string
  /** admit 拒绝时的 401 文案；缺省「请求未通过宿主认证」。 */
  unauthorized?: string
  /** admit 判来源不允许时的 403 文案；缺省「forbidden」。 */
  sourceForbidden?: string
  /** Host / 方法 / 协议标记不符的 403 文案；缺省「forbidden」。 */
  forbidden?: string
  /** 业务执行：返回 200 JSON 对象；抛 HttpError 按其状态码折叠，其余按 500。 */
  handle(input: BridgeRouteInput): Promise<object> | object
}

/**
 * 桥接路由的统一注册：宿主认证（admit）→ Host 头 → 方法 → 可信来源与子协议头
 * （POST）→ JSON 体解析 → 业务执行；错误统一折叠为 `{ error }` JSON。
 * 使用方插件的 inject 必须同时声明 `connection` 与 `connection.authentication`：
 * admit 经 cordis traceable 代理读该点分子服务时按调用方上下文解析，缺声明即抛
 * cannot get property without inject。
 */
export function registerBridgeRoute(ctx: Context, route: BridgeRoute): void {
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: route.path,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            const admission = ctx.connection.admit(req)
            if ('rejection' in admission) {
              writeJson(res, admission.rejection, {
                error:
                  admission.rejection === 403
                    ? (route.sourceForbidden ?? 'forbidden')
                    : (route.unauthorized ?? '请求未通过宿主认证'),
              })
              return
            }
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== route.method) {
              writeJson(res, 403, { error: route.forbidden ?? 'forbidden' })
              return
            }
            if (route.method === 'POST' && (!isTrustedFetch(req) || req.headers[route.header] !== '1')) {
              writeJson(res, 403, { error: route.forbidden ?? 'forbidden' })
              return
            }
            const url = new URL(req.url ?? '/', 'http://localhost')
            const body = route.method === 'POST' ? await readJsonBody(req) : {}
            const result = await route.handle({ url, body })
            writeJson(res, 200, result)
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    `bridge: ${route.path}`,
  )
}
