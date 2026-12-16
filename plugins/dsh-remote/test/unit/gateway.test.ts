/** 网关通道：token 换 Cookie 的校验矩阵 + RPC 信封的应答处理（错误保留、跳转拒绝、上限）。 */

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { callRemoteGateway, exchangeInstanceCookie } from '../../src/gateway'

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
  return { port, authority, url: `http://${authority}/?token=launch-secret` }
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
