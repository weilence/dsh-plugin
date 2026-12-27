import { describe, expect, it, vi } from 'vitest'
import { fetchOpenCodeGoQuota, OPENCODE_GO_USAGE_URL, parseOpenCodeGoQuota } from '../src/usage/opencode-go'

const BODY = {
  usage: {
    rolling: { status: 'ok', percent: 37, resetsAt: '2026-12-27T17:00:00.000Z' },
    weekly: { status: 'ok', percent: 18, resetsAt: '2027-01-04T00:00:00.000Z' },
    monthly: { status: 'rate-limited', percent: 100, resetsAt: '2027-01-01T00:00:00.000Z' },
  },
}

describe('parseOpenCodeGoQuota', () => {
  it('解析滚动 5 小时、每周与每月窗口；用服务端状态认已用尽', () => {
    expect(parseOpenCodeGoQuota(BODY)).toEqual([
      {
        id: 'rolling',
        label: { kind: 'window', windowMins: 300 },
        usedPct: 37,
        resetMs: Date.parse('2026-12-27T17:00:00.000Z'),
      },
      {
        id: 'weekly',
        label: { kind: 'window', windowMins: 10080 },
        usedPct: 18,
        resetMs: Date.parse('2027-01-04T00:00:00.000Z'),
      },
      {
        id: 'monthly',
        label: { kind: 'monthly' },
        usedPct: 100,
        resetMs: Date.parse('2027-01-01T00:00:00.000Z'),
      },
    ])
    const limited = parseOpenCodeGoQuota({
      usage: {
        ...BODY.usage,
        rolling: { ...BODY.usage.rolling, status: 'rate-limited', percent: 99 },
      },
    })
    expect(limited[0]?.usedPct).toBe(100)
  })

  it('百分比越界钳制；未知重置时间保留为空而不是伪造时刻', () => {
    const windows = parseOpenCodeGoQuota({
      usage: {
        rolling: { status: 'ok', percent: 150, resetsAt: 'not-a-date' },
        weekly: { status: 'ok', percent: -5 },
      },
    })
    expect(windows.map((window) => [window.usedPct, window.resetMs])).toEqual([
      [100, null],
      [0, null],
    ])
    expect(windows.map((window) => window.id)).toEqual(['rolling', 'weekly'])
  })

  it('缺失或无效的窗口明确报错，不拿相似窗口顶替', () => {
    for (const body of [
      null,
      {},
      { usage: {} },
      { usage: { rolling: BODY.usage.rolling } },
      { usage: { rolling: BODY.usage.rolling, weekly: { ...BODY.usage.weekly, percent: '18' } } },
      {
        usage: {
          rolling: BODY.usage.rolling,
          weekly: BODY.usage.weekly,
          monthly: { ...BODY.usage.monthly, status: 'unexpected' },
        },
      },
    ]) {
      expect(() => parseOpenCodeGoQuota(body)).toThrow('OpenCode Go 用量响应无效')
    }
  })
})

describe('fetchOpenCodeGoQuota', () => {
  it('用 Bearer 登录令牌与工作区请求官方用量接口，禁止重定向', async () => {
    const request = vi.fn<typeof fetch>(async () => Response.json(BODY))
    const result = await fetchOpenCodeGoQuota('oc-access', 'wrk_1', { fetch: request })
    expect(result).toMatchObject({ ok: true, windows: parseOpenCodeGoQuota(BODY) })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[0]).toBe(OPENCODE_GO_USAGE_URL)
    const init = request.mock.calls[0]?.[1]
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer oc-access')
    expect(headers.get('x-opencode-org-id')).toBe('wrk_1')
    expect(headers.get('accept')).toBe('application/json')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('401 归为 unauthorized；403 归为未订阅并带安全的厂商原因', async () => {
    const unauthorized = await fetchOpenCodeGoQuota('oc-access', 'wrk_1', {
      fetch: async () => new Response(null, { status: 401 }),
    })
    expect(unauthorized).toMatchObject({ ok: false, code: 'unauthorized' })
    if (!unauthorized.ok) expect(unauthorized.error).toContain('HTTP 401')

    const forbidden = await fetchOpenCodeGoQuota('oc-access', 'wrk_1', {
      fetch: async () =>
        Response.json(
          {
            type: 'error',
            error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' },
          },
          { status: 403 },
        ),
    })
    expect(forbidden).toEqual({
      ok: false,
      code: 'not_subscribed',
      error: 'OpenCode Go 用量接口返回 HTTP 403：OpenCode Go subscription required.',
    })
  })

  it('其他状态码、坏 JSON、缺窗口与超大响应都归 unknown，不吞成零用量', async () => {
    for (const response of [
      Response.json({ error: 'busy' }, { status: 503 }),
      new Response('<html>', { status: 200 }),
      Response.json({ usage: { rolling: BODY.usage.rolling } }),
      new Response('x'.repeat(1_000_001), { status: 200 }),
    ]) {
      const result = await fetchOpenCodeGoQuota('oc-access', 'wrk_1', {
        fetch: async () => response,
      })
      expect(result).toMatchObject({ ok: false, code: 'unknown' })
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    }
  })

  it('传输类失败原样抛出，交由服务层按既有策略降级', async () => {
    await expect(
      fetchOpenCodeGoQuota('oc-access', 'wrk_1', {
        fetch: async () => {
          throw new TypeError('fetch failed')
        },
      }),
    ).rejects.toThrow('fetch failed')
  })
})
