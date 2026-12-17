/** 网关通道：token 换 Cookie 的校验矩阵 + RPC 信封的应答处理（错误保留、跳转拒绝、上限）。 */

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  callInstanceRoute,
  callRemoteGateway,
  exchangeInstanceCookie,
  InstanceAuthFailure,
  openRemoteStreamFirst,
} from '../../src/gateway'

const servers: ReturnType<typeof createServer>[] = []

async function remote(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('测试服务没有监听 TCP 端口')
  const port = address.port
  const authority = `127.0.0.1:${port}`
  return { port, authority, url: `http://${authority}/?token=launch-secret`, httpServer: server }
}

function cookie(authority: string, value = 'session') {
  return `dsh-auth-${createHash('sha256').update(authority).digest('base64url')}=${value}`
}

function authenticate(req: IncomingMessage, res: ServerResponse) {
  expect(req.method).toBe('GET')
  expect(req.url).toBe('/?token=launch-secret')
  expect(req.headers.authorization).toBeUndefined()
  expect(req.headers.cookie).toBeUndefined()
  res.writeHead(303, {
    location: './',
    'set-cookie': `${cookie(req.headers.host!)}; Path=/; HttpOnly; SameSite=Strict`,
  })
  res.end()
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})

describe('exchangeInstanceCookie', () => {
  it('GET 带 token 的根地址换 authority 绑定 Cookie', async () => {
    const target = await remote((req, res) => authenticate(req, res))
    await expect(exchangeInstanceCookie(new URL(target.url), AbortSignal.timeout(5_000))).resolves.toBe(
      cookie(target.authority),
    )
  })

  it.each([401, 500, 302])('认证返回 HTTP %s 时失败且不跟随跳转', async (status) => {
    let calls = 0
    const target = await remote((_req, res) => {
      calls += 1
      res.writeHead(status, { location: 'http://evil.test/?token=launch-secret' })
      res.end()
    })
    await expect(exchangeInstanceCookie(new URL(target.url), AbortSignal.timeout(5_000))).rejects.toThrow(
      `HTTP ${status}`,
    )
    expect(calls).toBe(1)
  })

  it('认证交换失败携带 HTTP 状态，供引擎识别启动 token 轮换', async () => {
    const target = await remote((_req, res) => {
      res.writeHead(401, { 'content-type': 'text/plain' })
      res.end('unauthorized')
    })
    await expect(
      exchangeInstanceCookie(new URL(target.url), AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({ name: InstanceAuthFailure.name, status: 401 })
  })

  it('认证 Cookie 不能跨 authority 继承', async () => {
    let calls = 0
    const target = await remote((_req, res) => {
      calls += 1
      res.writeHead(303, { location: './', 'set-cookie': `${cookie('127.0.0.1:1')}; Path=/` })
      res.end()
    })
    await expect(exchangeInstanceCookie(new URL(target.url), AbortSignal.timeout(5_000))).rejects.toThrow(
      'authority',
    )
    expect(calls).toBe(1)
  })

  it.each(['missing', 'domain', 'wrong-path', 'duplicate', 'wrong-location'])(
    '拒绝无效认证 Cookie 或跳转：%s',
    async (kind) => {
      let calls = 0
      const target = await remote((req, res) => {
        calls += 1
        const value = `${cookie(req.headers.host!)}; ${kind === 'wrong-path' ? 'Path=/elsewhere' : 'Path=/'}${kind === 'domain' ? '; Domain=127.0.0.1' : ''}`
        res.writeHead(303, {
          location: kind === 'wrong-location' ? 'http://evil.test/' : './',
          ...(kind === 'missing' ? {} : { 'set-cookie': kind === 'duplicate' ? [value, value] : value }),
        })
        res.end()
      })
      await expect(exchangeInstanceCookie(new URL(target.url), AbortSignal.timeout(5_000))).rejects.toThrow()
      expect(calls).toBe(1)
    },
  )
})

describe('callRemoteGateway', () => {
  it('token 换 Cookie 后 POST JSON RPC，携带 authority 绑定 Cookie 与来源头', async () => {
    const target = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      expect(req.url).toBe('/api/pluginManager/installBundle')
      expect(req.headers.cookie).toBe(cookie(target.authority))
      expect(req.headers.authorization).toBeUndefined()
      expect(req.headers['content-type']).toBe('application/json')
      expect(req.headers['sec-fetch-site']).toBe('same-origin')
      expect(req.headers.origin).toBe(`http://${target.authority}`)
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
        expect(body.type).toBe('client-request')
        expect(body.method).toBe('pluginManager/installBundle')
        expect((body.payload as Record<string, unknown>).args).toEqual({ spec: '/payload/x.tgz' })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { done: true } } }))
      })
    })
    await expect(
      callRemoteGateway(
        new URL(target.url),
        'pluginManager/installBundle',
        { spec: '/payload/x.tgz' },
        AbortSignal.timeout(5_000),
      ),
    ).resolves.toEqual({ ok: true, value: { done: true } })
  })

  it('RPC 信封级拒绝按 ok: false 返回（code / message 透传）', async () => {
    const target = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          type: 'server-response',
          result: { ok: false, error: { code: 'denied', message: 'no' } },
        }),
      )
    })
    await expect(
      callRemoteGateway(new URL(target.url), 'pluginManager/installBundle', {}, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ ok: false, code: 'denied', message: 'no' })
  })

  it('非 JSON / 坏信封 / 接口跳转各按实际原因失败', async () => {
    for (const [status, contentType, body, expected] of [
      [500, 'application/json', '{"error":"boom"}', 'HTTP 500'],
      [200, 'text/html', '<html>login</html>', '没有返回 JSON'],
      [200, 'application/json', 'not json', '无效的 JSON'],
      [307, 'application/json', '{}', '不允许跟随'],
      [200, 'application/json', '{"type":"other"}', 'RPC 信封'],
    ] as const) {
      const target = await remote((req, res) => {
        if (req.method === 'GET') return authenticate(req, res)
        res.writeHead(status, { 'content-type': contentType, location: '/elsewhere' })
        res.end(body)
      })
      await expect(
        callRemoteGateway(new URL(target.url), 'pluginManager/installBundle', {}, AbortSignal.timeout(5_000)),
      ).rejects.toThrow(expected)
    }
  })
})

/** 可编程的假 WebSocket（stub 到 globalThis.WebSocket）：记录发出的帧，
 *  open 监听挂上即派发 open，open 帧发出后回调静态 onOpen 供测试回帧。 */
class FakeSocket {
  static onOpen: ((socket: FakeSocket) => void) | null = null
  static instances: FakeSocket[] = []
  readonly readyState = 1
  readonly sent: string[] = []
  private readonly listeners = new Map<string, ((event: { data?: unknown }) => void)[]>()

  constructor() {
    FakeSocket.instances.push(this)
  }

  addEventListener(
    type: 'open' | 'message' | 'error' | 'close',
    listener: (event: { data?: unknown }) => void,
  ) {
    const queue = this.listeners.get(type) ?? []
    queue.push(listener)
    this.listeners.set(type, queue)
    if (type === 'open') queueMicrotask(() => this.dispatch('open', {}))
  }

  send(text: string) {
    this.sent.push(text)
    // open 帧发出后按测试脚本回帧（模拟服务端 mux）
    if (JSON.parse(text).type === 'open') queueMicrotask(() => FakeSocket.onOpen?.(this))
  }

  close() {
    this.dispatch('close', {})
  }

  emit(type: 'message' | 'error', event: { data?: unknown }) {
    this.dispatch(type, event)
  }

  private dispatch(type: string, event: { data?: unknown }) {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

describe('openRemoteStreamFirst（/api/remote.mux 流通道）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('真 ws 服务端：握手带 authority Cookie 与 origin，open 帧形状正确，首帧后 cancel 收尾', async () => {
    const { WebSocketServer } = await import('ws')
    const target = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      res.writeHead(404)
      res.end()
    })
    const wss = new WebSocketServer({ noServer: true })
    const received: unknown[] = []
    let cancelled = false
    target.httpServer.on('upgrade', (request, socket, head) => {
      expect(request.url).toBe('/api/remote.mux')
      expect(request.headers.cookie).toBe(cookie(target.authority))
      expect(request.headers.origin).toBe(`http://${target.authority}`)
      wss.handleUpgrade(request, socket, head, (socket) => {
        wss.emit('connection', socket, request)
      })
    })
    wss.on('connection', (socket) => {
      socket.on('message', (data) => {
        const message = JSON.parse(String(data)) as {
          type: string
          streamId?: string
          endpoint?: string
          payload?: unknown
        }
        received.push(message)
        if (message.type === 'open') {
          expect(message.endpoint).toBe('connectors/watchServers')
          expect(message.payload).toEqual({ args: {} })
          socket.send(
            JSON.stringify({
              type: 'item',
              streamId: message.streamId,
              value: { available: true, revision: 'r1', servers: [] },
            }),
          )
        } else if (message.type === 'cancel') {
          cancelled = true
        }
      })
    })
    await expect(
      openRemoteStreamFirst(new URL(target.url), 'connectors/watchServers', {}, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ ok: true, value: { available: true, revision: 'r1', servers: [] } })
    // 首帧后显式 cancel 再断开（官方客户端语义）
    await vi.waitFor(() => expect(cancelled).toBe(true))
    expect(received.map((message) => (message as { type: string }).type)).toEqual(['open', 'cancel'])
    wss.close()
  })

  it('假 socket：error 帧按 code / message 透传为 ok: false', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.instances = []
    FakeSocket.onOpen = (socket) => {
      socket.emit('message', {
        data: JSON.stringify({
          type: 'error',
          streamId: JSON.parse(socket.sent[0]!).streamId,
          error: { code: 'connectors/refused', message: 'cannot keep custom servers', details: {} },
        }),
      })
    }
    const target = await remote((req, res) => authenticate(req, res))
    await expect(
      openRemoteStreamFirst(new URL(target.url), 'connectors/watchServers', {}, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ ok: false, code: 'connectors/refused', message: 'cannot keep custom servers' })
    expect(FakeSocket.instances[0]?.sent).toHaveLength(2) // open + cancel
  })

  it('假 socket：流在首帧前结束 → gateway-stream 失败', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.onOpen = (socket) => {
      socket.emit('message', {
        data: JSON.stringify({ type: 'end', streamId: JSON.parse(socket.sent[0]!).streamId }),
      })
    }
    const target = await remote((req, res) => authenticate(req, res))
    await expect(
      openRemoteStreamFirst(new URL(target.url), 'connectors/watchServers', {}, AbortSignal.timeout(5_000)),
    ).resolves.toMatchObject({ ok: false, code: 'gateway-stream' })
  })

  it('首帧超时按显式失败收口（不挂死操作）', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.onOpen = () => {} // 永不回帧
    const target = await remote((req, res) => authenticate(req, res))
    await expect(
      openRemoteStreamFirst(
        new URL(target.url),
        'connectors/watchServers',
        {},
        AbortSignal.timeout(5_000),
        50,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'gateway-timeout' })
  })
})

describe('callInstanceRoute（本插件远端路由通道）', () => {
  it('token 换 Cookie 后 POST JSON 路由：裸载荷、authority Cookie 与来源头', async () => {
    const target = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      expect(req.url).toBe('/dsh-remote/sync-prompt')
      expect(req.headers.cookie).toBe(cookie(target.authority))
      expect(req.headers.origin).toBe(`http://${target.authority}`)
      expect(req.headers['sec-fetch-site']).toBe('same-origin')
      expect(req.headers['content-type']).toBe('application/json')
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        // 裸 JSON 载荷（不走 /api 的 RPC 信封——插件路由自己解析）
        expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ content: '# 全局指令\n' })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ written: true }))
      })
    })
    await expect(
      callInstanceRoute(
        new URL(target.url),
        '/dsh-remote/sync-prompt',
        { json: { content: '# 全局指令\n' } },
        AbortSignal.timeout(5_000),
      ),
    ).resolves.toEqual({ status: 200, json: { written: true }, text: '{"written":true}' })
  })

  it('二进制载荷走 octet-stream 原文上传；非 JSON 应答只回原文', async () => {
    const target = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      expect(req.headers['content-type']).toBe('application/octet-stream')
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        expect(Buffer.concat(chunks).toString('utf8')).toBe('tgz bytes')
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('ok')
      })
    })
    await expect(
      callInstanceRoute(
        new URL(target.url),
        '/dsh-remote/payload?name=x.tgz',
        { bytes: Buffer.from('tgz bytes') },
        AbortSignal.timeout(5_000),
      ),
    ).resolves.toEqual({ status: 200, json: null, text: 'ok' })
  })

  it('HTTP 状态与原文透传（404 = 远端插件旧版的判定源）；接口跳转拒绝', async () => {
    const first = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    })
    await expect(
      callInstanceRoute(new URL(first.url), '/dsh-remote/sync-facts', {}, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ status: 404, json: null, text: 'not found' })

    const second = await remote((req, res) => {
      if (req.method === 'GET') return authenticate(req, res)
      res.writeHead(302, { location: 'http://evil.test/' })
      res.end()
    })
    await expect(
      callInstanceRoute(new URL(second.url), '/dsh-remote/sync-facts', {}, AbortSignal.timeout(5_000)),
    ).rejects.toThrow('不允许跟随')
  })
})
