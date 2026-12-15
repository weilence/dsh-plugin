import { describe, expect, it, vi } from 'vitest'
import type { AuthorizationNotice } from '@deepseek-ai/dsh-authorization'
import { ZCODE_OAUTH_ORIGIN, ZcodeLoginError, zcodeLogin } from '../src/zhipu/zcode-login'

const AUTHORIZE_URL = 'https://zcode.z.ai/oauth/authorize?state=st-abc&client_id=cli-1'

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

function okInitData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    flow_id: 'flow-1',
    authorize_url: AUTHORIZE_URL,
    expires_at: 1100,
    server_time: 1000,
    poll_interval_sec: 5,
    ...overrides,
  }
}

function initJson(data: unknown, code: number | string = 0): Response {
  return Response.json({ code, data })
}

function pollJson(data: Record<string, unknown>, status = 200): Response {
  return Response.json({ code: 0, data }, { status })
}

function readyData(
  overrides: {
    status?: string
    bigmodel?: Record<string, unknown>
    zai?: Record<string, unknown>
    user?: Record<string, unknown>
  } = {},
): Record<string, unknown> {
  return {
    status: 'ready',
    bigmodel: { access_token: 'at-bm-1', refresh_token: 'rt-bm-1' },
    user: { user_id: 'u-1', name: '张三' },
    ...overrides,
  }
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
  overrides: Partial<Parameters<typeof zcodeLogin>[0]> = {},
): Parameters<typeof zcodeLogin>[0] {
  return {
    provider: 'bigmodel',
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

function methodOf(init: RequestInit | undefined): string {
  return init?.method ?? 'GET'
}

function pollTokenOf(fetchMock: FetchMock): string {
  return headersOf(fetchMock.mock.calls[0][1]).Authorization.slice('Bearer '.length)
}

async function loginError(run: () => Promise<unknown>): Promise<ZcodeLoginError> {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(ZcodeLoginError)
    return error as ZcodeLoginError
  }
  throw new Error('预期 zcodeLogin 抛错，实际成功返回')
}

describe('zcodeLogin', () => {
  describe('init 请求', () => {
    it('POST 正确 URL，Authorization 为 Bearer 加 64 位十六进制 poll_token，JSON 体携带 provider', async () => {
      const fetchMock = presetFetch(initJson(okInitData()), pollJson(readyData()))
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock()))
      expect(grant.accessToken).toBe('at-bm-1')
      expect(String(fetchMock.mock.calls[0][0])).toBe(`${ZCODE_OAUTH_ORIGIN}/api/v1/oauth/cli/init`)
      expect(fetchMock.mock.calls[0][1]?.method).toBe('POST')
      const headers = headersOf(fetchMock.mock.calls[0][1])
      expect(headers['Content-Type']).toBe('application/json')
      expect(pollTokenOf(fetchMock)).toMatch(/^[0-9a-f]{64}$/)
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ provider: 'bigmodel' })
    })
  })

  describe('init 成功后', () => {
    it("code 为字符串 '0' 也接受；notify 恰好一次，url 为授权地址，message 非空", async () => {
      const notify = vi.fn<(notice: AuthorizationNotice) => void>()
      const fetchMock = presetFetch(
        initJson(okInitData(), '0'),
        pollJson({ status: 'pending' }),
        pollJson(readyData()),
      )
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock(), { notify }))
      expect(notify).toHaveBeenCalledTimes(1)
      const notice = notify.mock.calls[0][0]
      expect(notice.url).toBe(AUTHORIZE_URL)
      expect(notice.message.length).toBeGreaterThan(0)
      expect(grant.accessToken).toBe('at-bm-1')
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })
  })

  describe('init 失败', () => {
    it('无响应体：5xx 归 network，4xx 归 http', async () => {
      const fiveHundred = await loginError(() =>
        zcodeLogin(loginOptions(presetFetch(plainResponse(500)), makeClock())),
      )
      expect(fiveHundred.code).toBe('network')
      expect(fiveHundred.message).toContain('500')
      const forbidden = await loginError(() =>
        zcodeLogin(loginOptions(presetFetch(plainResponse(403)), makeClock())),
      )
      expect(forbidden.code).toBe('http')
      expect(forbidden.message).toContain('403')
    })

    it('响应 code 非 0 → invalid-response 且消息用响应的 msg；code 为 0 但缺 data 同样 invalid-response', async () => {
      const withMsg = await loginError(() =>
        zcodeLogin(
          loginOptions(presetFetch(Response.json({ code: 40001, msg: 'provider 不支持' })), makeClock()),
        ),
      )
      expect(withMsg.code).toBe('invalid-response')
      expect(withMsg.message).toContain('provider 不支持')
      const noData = await loginError(() =>
        zcodeLogin(loginOptions(presetFetch(Response.json({ code: 0 })), makeClock())),
      )
      expect(noData.code).toBe('invalid-response')
    })
  })

  describe('init 字段校验', () => {
    it('authorize_url 非 https 或缺 state 查询参数 → invalid-response', async () => {
      const notHttps = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(
              initJson(okInitData({ authorize_url: 'http://zcode.z.ai/oauth/authorize?state=st' })),
            ),
            makeClock(),
          ),
        ),
      )
      expect(notHttps.code).toBe('invalid-response')
      const noState = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(
              initJson(okInitData({ authorize_url: 'https://zcode.z.ai/oauth/authorize?client_id=cli' })),
            ),
            makeClock(),
          ),
        ),
      )
      expect(noState.code).toBe('invalid-response')
    })

    it('poll_interval_sec 小于 1 → invalid-response', async () => {
      const error = await loginError(() =>
        zcodeLogin(loginOptions(presetFetch(initJson(okInitData({ poll_interval_sec: 0 }))), makeClock())),
      )
      expect(error.code).toBe('invalid-response')
    })

    it('轮询间隔不小于剩余寿命（expires_at 与 server_time 同响应相减）→ invalid-response', async () => {
      const equal = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(
              initJson(okInitData({ poll_interval_sec: 100, expires_at: 1100, server_time: 1000 })),
            ),
            makeClock(),
          ),
        ),
      )
      expect(equal.code).toBe('invalid-response')
    })

    it('缺 flow_id / expires_at / poll_interval_sec → invalid-response', async () => {
      for (const key of ['flow_id', 'expires_at', 'poll_interval_sec']) {
        const error = await loginError(() =>
          zcodeLogin(loginOptions(presetFetch(initJson(okInitData({ [key]: undefined }))), makeClock())),
        )
        expect(error.code).toBe('invalid-response')
      }
    })
  })

  describe('轮询', () => {
    it('pending 继续轮询：URL 编码 flow_id，头带同一 poll_token，间隔为 poll_interval_sec 的毫秒数', async () => {
      const clock = makeClock()
      const sleepMock = vi.fn(async (ms: number) => {
        clock.advance(ms)
      })
      const fetchTimes: number[] = []
      const queue: Response[] = [
        initJson(
          okInitData({ flow_id: 'flow/1 x', poll_interval_sec: 10, expires_at: 1100, server_time: 1000 }),
        ),
        pollJson({ status: 'pending' }),
        pollJson({ status: 'pending' }),
        pollJson(readyData()),
      ]
      const fetchMock = vi.fn<typeof fetch>(async () => {
        fetchTimes.push(clock.now())
        const next = queue.shift()
        if (next === undefined) throw new Error('测试没有为这次请求预设响应')
        return next
      })
      const grant = await zcodeLogin(loginOptions(fetchMock, clock, { sleep: sleepMock }))
      expect(grant.accessToken).toBe('at-bm-1')
      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect(fetchTimes).toEqual([0, 0, 10000, 20000])
      expect(sleepMock.mock.calls).toEqual([[10000], [10000]])
      expect(String(fetchMock.mock.calls[1][0])).toBe(
        `${ZCODE_OAUTH_ORIGIN}/api/v1/oauth/cli/poll/flow%2F1%20x`,
      )
      const pollToken = pollTokenOf(fetchMock)
      for (const index of [1, 2, 3]) {
        expect(methodOf(fetchMock.mock.calls[index][1])).toBe('GET')
        expect(headersOf(fetchMock.mock.calls[index][1]).Authorization).toBe(`Bearer ${pollToken}`)
      }
    })
  })

  describe('凭据解析', () => {
    it('bigmodel：access_token 与 refresh_token，profile.name 取 user.name', async () => {
      const fetchMock = presetFetch(initJson(okInitData()), pollJson(readyData()))
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock()))
      expect(grant).toEqual({ accessToken: 'at-bm-1', refreshToken: 'rt-bm-1', profile: { name: '张三' } })
    })

    it('camelCase 的 accessToken / refreshToken 也接受', async () => {
      const fetchMock = presetFetch(
        initJson(okInitData()),
        pollJson(readyData({ bigmodel: { accessToken: 'at-camel', refreshToken: 'rt-camel' } })),
      )
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock()))
      expect(grant).toEqual({ accessToken: 'at-camel', refreshToken: 'rt-camel', profile: { name: '张三' } })
    })

    it('zai：读 data.zai.access_token，init 请求体携带 provider 为 zai', async () => {
      const fetchMock = presetFetch(
        initJson(okInitData()),
        pollJson(
          readyData({
            bigmodel: undefined,
            zai: { access_token: 'at-zai', refresh_token: 'rt-zai' },
            user: { user_id: 'u-zai' },
          }),
        ),
      )
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock(), { provider: 'zai' }))
      expect(grant).toEqual({ accessToken: 'at-zai', refreshToken: 'rt-zai', profile: { name: 'u-zai' } })
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ provider: 'zai' })
    })

    it('refresh_token 缺失时结果对象没有 refreshToken 字段', async () => {
      const fetchMock = presetFetch(
        initJson(okInitData()),
        pollJson(readyData({ bigmodel: { access_token: 'at-only' } })),
      )
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock()))
      expect('refreshToken' in grant).toBe(false)
      expect(grant.accessToken).toBe('at-only')
    })

    it('profile.name 依次回退 user.name → user.email → user_id', async () => {
      const run = async (user: Record<string, unknown>) => {
        const fetchMock = presetFetch(initJson(okInitData()), pollJson(readyData({ user })))
        return zcodeLogin(loginOptions(fetchMock, makeClock()))
      }
      expect((await run({ user_id: 'u-1', email: 'a@b.c' })).profile.name).toBe('a@b.c')
      expect((await run({ user_id: 'u-1' })).profile.name).toBe('u-1')
    })

    it('凭据不完整（无 access_token、name 全缺、user 缺失）→ invalid-response', async () => {
      const run = async (data: Record<string, unknown>) =>
        loginError(() =>
          zcodeLogin(loginOptions(presetFetch(initJson(okInitData()), pollJson(data)), makeClock())),
        )
      expect((await run(readyData({ bigmodel: {} }))).code).toBe('invalid-response')
      expect((await run(readyData({ user: {} }))).code).toBe('invalid-response')
      expect((await run({ status: 'ready' })).code).toBe('invalid-response')
    })

    it("status 'failed' → rejected", async () => {
      const error = await loginError(() =>
        zcodeLogin(
          loginOptions(presetFetch(initJson(okInitData()), pollJson({ status: 'failed' })), makeClock()),
        ),
      )
      expect(error.code).toBe('rejected')
    })

    it('未知 status → invalid-response', async () => {
      const error = await loginError(() =>
        zcodeLogin(
          loginOptions(presetFetch(initJson(okInitData()), pollJson({ status: 'mystery' })), makeClock()),
        ),
      )
      expect(error.code).toBe('invalid-response')
    })
  })

  describe('轮询失败与容错', () => {
    it('轮询 4xx 是终态 → http', async () => {
      const error = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(initJson(okInitData()), pollJson({ status: 'pending' }, 403)),
            makeClock(),
          ),
        ),
      )
      expect(error.code).toBe('http')
      expect(error.message).toContain('403')
    })

    it('轮询 HTTP 400 且响应 code 为 3004 → expired', async () => {
      const error = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(
              initJson(okInitData()),
              Response.json({ code: 3004, msg: 'flow 已过期' }, { status: 400 }),
            ),
            makeClock(),
          ),
        ),
      )
      expect(error.code).toBe('expired')
    })

    it('轮询 HTTP 400 但 code 非 3004 → http 而非 expired', async () => {
      const error = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(initJson(okInitData()), Response.json({ code: 3005 }, { status: 400 })),
            makeClock(),
          ),
        ),
      )
      expect(error.code).toBe('http')
    })

    it.each([
      ['HTTP 408', pollJson({ status: 'pending' }, 408)],
      ['HTTP 429', pollJson({ status: 'pending' }, 429)],
      ['HTTP 500', pollJson({ status: 'pending' }, 500)],
      ['网络错误', new Error('连接被重置')],
      ['响应不是 JSON', new Response('<html>oops</html>', { status: 200 })],
    ])('%s 不终止轮询，下一轮拿到 ready 后成功返回', async (_label, bad) => {
      const fetchMock = presetFetch(initJson(okInitData()), bad, pollJson(readyData()))
      const grant = await zcodeLogin(loginOptions(fetchMock, makeClock()))
      expect(grant.accessToken).toBe('at-bm-1')
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })
  })

  describe('等待上限', () => {
    it('上限为 300 秒：用注入的 now 推进到超过上限后抛 expired，不再发起轮询', async () => {
      const clock = makeClock()
      const sleepMock = vi.fn(async (ms: number) => {
        clock.advance(ms)
      })
      const fetchMock = presetFetch(
        initJson(okInitData({ expires_at: 31000, server_time: 1000, poll_interval_sec: 100 })),
        pollJson({ status: 'pending' }),
        pollJson({ status: 'pending' }),
        pollJson({ status: 'pending' }),
      )
      const error = await loginError(() => zcodeLogin(loginOptions(fetchMock, clock, { sleep: sleepMock })))
      expect(error.code).toBe('expired')
      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect(sleepMock.mock.calls).toEqual([[100000], [100000], [100000]])
    })

    it('剩余寿命不足 300 秒时按剩余寿命封顶', async () => {
      const fetchMock = presetFetch(
        initJson(okInitData({ expires_at: 1150, server_time: 1000, poll_interval_sec: 100 })),
        pollJson({ status: 'pending' }),
        pollJson({ status: 'pending' }),
      )
      const error = await loginError(() => zcodeLogin(loginOptions(fetchMock, makeClock())))
      expect(error.code).toBe('expired')
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })
  })

  describe('中止与泄密', () => {
    it('signal 已 abort：promise 以 throwIfAborted 的原因拒绝', async () => {
      const controller = new AbortController()
      const reason = new Error('用户取消登录')
      controller.abort(reason)
      const fetchMock = presetFetch(initJson(okInitData()), pollJson(readyData()))
      await expect(
        zcodeLogin(loginOptions(fetchMock, makeClock(), { signal: controller.signal })),
      ).rejects.toBe(reason)
    })

    it('错误消息不包含 poll_token 与 access_token 的值', async () => {
      const fetchMock = presetFetch(
        initJson(okInitData()),
        Response.json({ code: 3004, data: { access_token: 'at-secret-1' } }, { status: 400 }),
      )
      const expired = await loginError(() => zcodeLogin(loginOptions(fetchMock, makeClock())))
      const pollToken = pollTokenOf(fetchMock)
      expect(expired.message).not.toContain('at-secret-1')
      expect(expired.message).not.toContain(pollToken)
      const rejected = await loginError(() =>
        zcodeLogin(
          loginOptions(
            presetFetch(initJson(okInitData()), pollJson({ status: 'failed', note: 'at-secret-1' })),
            makeClock(),
          ),
        ),
      )
      expect(rejected.message).not.toContain('at-secret-1')
    })
  })
})
