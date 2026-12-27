import { describe, expect, it, vi } from 'vitest'
import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization'
import {
  consoleOrgIDs,
  consoleLogin,
  OPENCODE_CLIENT_ID,
  OPENCODE_CONSOLE_ORIGIN,
  OpenCodeLoginError,
  refreshConsoleToken,
} from '../src/opencode/console-login'

const SERVER = 'https://console.example.test'

type PresetResponse = Response | Error

/** 按调用顺序吐出预设响应（Error 视为网络故障）的假 fetch，队列耗尽即抛错。 */
function presetFetch(...presets: PresetResponse[]) {
  const queue = [...presets]
  return vi.fn<typeof fetch>(async () => {
    const next = queue.shift()
    if (next === undefined) throw new Error('测试没有为这次请求预设响应')
    if (next instanceof Error) throw next
    return next
  })
}

type FetchMock = ReturnType<typeof presetFetch>

function okDeviceData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    device_code: 'dc-1',
    user_code: 'ABCD-EFGH',
    verification_uri: '/device',
    verification_uri_complete: '/device?user_code=ABCD-EFGH&client_id=opencode-console-cli',
    expires_in: 600,
    interval: 5,
    ...overrides,
  }
}

function deviceJson(data: unknown, status = 200): Response {
  return Response.json(data, { status })
}

function pendingJson(): Response {
  return Response.json({ error: 'authorization_pending' }, { status: 400 })
}

function slowDownJson(): Response {
  return Response.json({ error: 'slow_down' }, { status: 400 })
}

function tokenJson(overrides: Record<string, unknown> = {}): Response {
  return Response.json({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, ...overrides })
}

function userJson(data: unknown, status = 200): Response {
  return Response.json(data, { status })
}

function plainResponse(status: number): Response {
  return new Response(null, { status })
}

function makeClock(start = 0) {
  let value = start
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
    },
  }
}

type Clock = ReturnType<typeof makeClock>

function loginOptions(
  fetchMock: FetchMock,
  clock: Clock,
  overrides: Partial<Parameters<typeof consoleLogin>[0]> = {},
): Parameters<typeof consoleLogin>[0] {
  return {
    server: SERVER,
    signal: new AbortController().signal,
    notify: () => {},
    fetch: fetchMock,
    now: clock.now,
    sleep: async (ms) => clock.advance(ms),
    ...overrides,
  }
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>
}

function jsonBodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>
}

async function loginError(run: () => Promise<unknown>): Promise<OpenCodeLoginError> {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(OpenCodeLoginError)
    return error as OpenCodeLoginError
  }
  throw new Error('预期 consoleLogin 抛错，实际成功返回')
}

describe('consoleLogin', () => {
  describe('device code 初始化', () => {
    it('POST 官方契约的 client_id，授权链接按 server 解析并随 openLink 提示送出', async () => {
      const fetchMock = presetFetch(deviceJson(okDeviceData()), tokenJson())
      const notices: AuthorizationNotice[] = []
      await consoleLogin({
        ...loginOptions(fetchMock, makeClock()),
        notify: (notice) => notices.push(notice),
      })
      expect(String(fetchMock.mock.calls[0][0])).toBe(`${SERVER}/auth/device/code`)
      expect(fetchMock.mock.calls[0][1]?.method).toBe('POST')
      expect(headersOf(fetchMock.mock.calls[0][1])['Content-Type']).toBe('application/json')
      expect(jsonBodyOf(fetchMock.mock.calls[0][1])).toEqual({
        client_id: OPENCODE_CLIENT_ID,
        supports_org_scope: true,
      })
      expect(notices).toEqual([
        {
          message: '打开此页面完成 OpenCode 登录',
          url: `${SERVER}/device?user_code=ABCD-EFGH&client_id=opencode-console-cli`,
          hint: 'openLink',
        },
      ])
    })

    it('server 缺省为官方 Console', async () => {
      const fetchMock = presetFetch(deviceJson(okDeviceData()), tokenJson())
      await consoleLogin(loginOptions(fetchMock, makeClock(), { server: undefined }))
      expect(String(fetchMock.mock.calls[0][0])).toBe(`${OPENCODE_CONSOLE_ORIGIN}/auth/device/code`)
    })

    it('授权链接指向别的站点时按无效响应拒绝，不送通知也不轮询', async () => {
      const fetchMock = presetFetch(
        deviceJson(okDeviceData({ verification_uri_complete: 'https://evil.example/device?x=1' })),
      )
      const notices: AuthorizationNotice[] = []
      const error = await loginError(async () =>
        consoleLogin({ ...loginOptions(fetchMock, makeClock()), notify: (notice) => notices.push(notice) }),
      )
      expect(error.code).toBe('invalid-response')
      expect(notices).toEqual([])
      expect(fetchMock.mock.calls).toHaveLength(1)
    })

    it('缺 device_code、间隔过小或没有有效期都按无效响应拒绝', async () => {
      for (const data of [
        okDeviceData({ device_code: undefined }),
        okDeviceData({ interval: 0.5 }),
        okDeviceData({ expires_in: undefined }),
        okDeviceData({ verification_uri_complete: undefined }),
      ]) {
        const error = await loginError(() =>
          consoleLogin(loginOptions(presetFetch(deviceJson(data)), makeClock())),
        )
        expect(error.code).toBe('invalid-response')
      }
    })

    it('非 JSON 初始化响应：4xx 归 http，5xx 归 network', async () => {
      expect(
        (await loginError(() => consoleLogin(loginOptions(presetFetch(plainResponse(403)), makeClock()))))
          .code,
      ).toBe('http')
      expect(
        (await loginError(() => consoleLogin(loginOptions(presetFetch(plainResponse(503)), makeClock()))))
          .code,
      ).toBe('network')
    })
  })

  describe('轮询', () => {
    it('pending 后按服务端间隔再试，批准后取得凭据并取到登录邮箱', async () => {
      const fetchMock = presetFetch(
        deviceJson(okDeviceData()),
        pendingJson(),
        tokenJson(),
        userJson({ id: 'u-9', email: 'dev@example.com' }),
      )
      const clock = makeClock()
      const grant = await consoleLogin(loginOptions(fetchMock, clock))
      expect(grant).toMatchObject({
        server: SERVER,
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        accountID: 'u-9',
        email: 'dev@example.com',
      })
      expect(grant.expiresAt).toBeGreaterThan(Date.now())
      const pollInit = fetchMock.mock.calls[1][1]
      expect(String(fetchMock.mock.calls[1][0])).toBe(`${SERVER}/auth/device/token`)
      expect(jsonBodyOf(pollInit)).toEqual({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'dc-1',
        client_id: OPENCODE_CLIENT_ID,
      })
      // 授权链接：第一轮 sleep 走服务端间隔。
      expect(clock.now()).toBe(5_000)
      const userInit = fetchMock.mock.calls[3][1]
      expect(String(fetchMock.mock.calls[3][0])).toBe(`${SERVER}/api/user`)
      expect(headersOf(userInit).authorization).toBe('Bearer at-1')
    })

    it('设备令牌带 org_id 时保存当前工作区；没有就不猜', async () => {
      const withOrg = await consoleLogin(
        loginOptions(
          presetFetch(
            deviceJson(okDeviceData()),
            tokenJson({ org_id: 'wrk_9' }),
            userJson({ id: 'u-9', email: 'dev@example.com' }),
          ),
          makeClock(),
        ),
      )
      expect(withOrg.orgID).toBe('wrk_9')
      const withoutOrg = await consoleLogin(
        loginOptions(
          presetFetch(
            deviceJson(okDeviceData()),
            tokenJson(),
            userJson({ id: 'u-9', email: 'dev@example.com' }),
          ),
          makeClock(),
        ),
      )
      expect(withoutOrg.orgID).toBeUndefined()
    })

    it('身份接口失败不阻塞登录，账号后缀退回键后缀', async () => {
      const fetchMock = presetFetch(deviceJson(okDeviceData()), tokenJson(), new Error('断网'))
      const grant = await consoleLogin(loginOptions(fetchMock, makeClock()))
      expect(grant.accountID).toBe('')
      expect(grant.email).toBeUndefined()
    })

    it('slow_down 使轮询间隔增加 5 秒', async () => {
      const fetchMock = presetFetch(deviceJson(okDeviceData()), slowDownJson(), pendingJson(), tokenJson())
      const clock = makeClock()
      await consoleLogin(loginOptions(fetchMock, clock))
      // 第一轮 5 秒；slow_down 把间隔加到 10 秒，其后的 sleep 立即按新间隔走。
      expect(clock.now()).toBe(20_000)
    })

    it('明确的拒绝（access_denied）按 rejected 结束并带上稳定码', async () => {
      const fetchMock = presetFetch(
        deviceJson(okDeviceData()),
        Response.json({ error: 'access_denied' }, { status: 400 }),
      )
      const error = await loginError(() => consoleLogin(loginOptions(fetchMock, makeClock())))
      expect(error.code).toBe('rejected')
      expect(error.message).toContain('access_denied')
      expect(error.message).not.toContain('access_token')
    })

    it('等待超过 device 有效期按超时结束；信号撤回立即以原异常抛出', async () => {
      const fetchMock = presetFetch(
        deviceJson(okDeviceData({ expires_in: 10 })),
        pendingJson(),
        pendingJson(),
      )
      const error = await loginError(() => consoleLogin(loginOptions(fetchMock, makeClock())))
      expect(error.code).toBe('expired')
      const controller = new AbortController()
      const hang = presetFetch(deviceJson(okDeviceData()), pendingJson())
      const run = consoleLogin(loginOptions(hang, makeClock(), { signal: controller.signal }))
      controller.abort()
      await expect(run).rejects.toThrow()
    })

    it('轮询的单次断网与 5xx 不终止 flow；无 error 字段的 4xx 归 http', async () => {
      const fetchMock = presetFetch(
        deviceJson(okDeviceData()),
        new Error('断网'),
        plainResponse(500),
        tokenJson(),
      )
      const grant = await consoleLogin(loginOptions(fetchMock, makeClock()))
      expect(grant.accessToken).toBe('at-1')
      const error = await loginError(() =>
        consoleLogin(
          loginOptions(
            presetFetch(deviceJson(okDeviceData()), Response.json({}, { status: 409 })),
            makeClock(),
          ),
        ),
      )
      expect(error.code).toBe('http')
    })
  })

  describe('refreshConsoleToken', () => {
    it('refresh_token 换新令牌，到期时刻按 expires_in 推算', async () => {
      const fetchMock = presetFetch(
        tokenJson({
          access_token: 'at-2',
          refresh_token: 'rt-2',
          expires_in: 1_800,
          org_id: 'wrk_9',
        }),
      )
      const refreshed = await refreshConsoleToken({
        server: SERVER,
        refreshToken: 'rt-1',
        fetch: fetchMock,
      })
      expect(refreshed).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-2', orgID: 'wrk_9' })
      expect(String(fetchMock.mock.calls[0][0])).toBe(`${SERVER}/auth/device/token`)
      expect(jsonBodyOf(fetchMock.mock.calls[0][1])).toEqual({
        grant_type: 'refresh_token',
        refresh_token: 'rt-1',
        client_id: OPENCODE_CLIENT_ID,
      })
      expect(refreshed.expiresAt).toBeGreaterThan(Date.now())
    })

    it('invalid_grant 明确报「登录已失效」；其余失败带 HTTP 状态', async () => {
      const invalid = await loginError(() =>
        refreshConsoleToken({
          server: SERVER,
          refreshToken: 'rt',
          fetch: presetFetch(Response.json({ error: 'invalid_grant' }, { status: 400 })),
        }),
      )
      expect(invalid.code).toBe('rejected')
      expect(invalid.message).toContain('重新登录')
      const other = await loginError(() =>
        refreshConsoleToken({ server: SERVER, refreshToken: 'rt', fetch: presetFetch(plainResponse(500)) }),
      )
      expect(other.code).toBe('network')
    })
  })

  describe('consoleOrgIDs', () => {
    it('读取登录态可见的工作区并按 id 去重', async () => {
      const fetchMock = presetFetch(
        userJson([
          { id: 'wrk_1', name: 'One' },
          { id: 'wrk_2', name: 'Two' },
          { id: 'wrk_1', name: 'One again' },
        ]),
      )
      await expect(consoleOrgIDs({ server: SERVER, accessToken: 'at-1', fetch: fetchMock })).resolves.toEqual(
        ['wrk_1', 'wrk_2'],
      )
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${SERVER}/api/orgs`)
      expect(headersOf(fetchMock.mock.calls[0]?.[1]).authorization).toBe('Bearer at-1')
    })

    it('空列表返回空；非数组、坏条目与 HTTP/网络失败明确报错', async () => {
      await expect(
        consoleOrgIDs({
          server: SERVER,
          accessToken: 'at-1',
          fetch: presetFetch(userJson([])),
        }),
      ).resolves.toEqual([])
      for (const response of [
        Response.json({ id: 'wrk_1' }),
        Response.json([{ id: '' }]),
        new Response('forbidden', { status: 403 }),
        new Response('down', { status: 503 }),
      ]) {
        await expect(
          consoleOrgIDs({
            server: SERVER,
            accessToken: 'at-1',
            fetch: presetFetch(response),
          }),
        ).rejects.toMatchObject({ name: 'OpenCodeLoginError' })
      }
      const network = await loginError(() =>
        consoleOrgIDs({ server: SERVER, accessToken: 'at-1', fetch: presetFetch(new Error('断网')) }),
      )
      expect(network.code).toBe('network')
    })
  })
})
