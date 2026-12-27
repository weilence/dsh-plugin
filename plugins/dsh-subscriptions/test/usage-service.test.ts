import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountEnvelope } from '../src/accounts/credential-store'
import { createUsageService } from '../src/usage'
import type { UsageCredentials } from '../src/usage'
import { readCopilotQuota } from '../src/usage/copilot'
import { fetchOpenCodeGoQuota } from '../src/usage/opencode-go'
import { fetchZhipuQuota } from '../src/usage/zhipu'
import type { QuotaWindow } from '../src/usage/zhipu'

vi.mock('../src/usage/copilot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/copilot')>()),
  readCopilotQuota: vi.fn(),
}))

vi.mock('../src/usage/zhipu', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/zhipu')>()),
  fetchZhipuQuota: vi.fn(),
}))

vi.mock('../src/usage/opencode-go', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/opencode-go')>()),
  fetchOpenCodeGoQuota: vi.fn(),
}))

const WINDOW: QuotaWindow = {
  id: '5h',
  label: { kind: 'window', windowMins: 300 },
  usedPct: 25,
  resetMs: null,
}

const GO_WINDOWS = [
  { id: 'rolling', label: { kind: 'window' as const, windowMins: 300 }, usedPct: 37, resetMs: 1 },
  { id: 'weekly', label: { kind: 'window' as const, windowMins: 10080 }, usedPct: 18, resetMs: 2 },
  { id: 'monthly', label: { kind: 'monthly' as const }, usedPct: 9, resetMs: 3 },
]

function envelope(provider: string, credential: Record<string, unknown>): AccountEnvelope {
  return {
    v: 1,
    kind: 'oauth',
    provider,
    credential: { type: 'oauth', access: 'access', refresh: 'refresh', expires: 0, ...credential },
  }
}

function opencodeEnvelope(provider = 'opencode-go'): AccountEnvelope {
  return {
    v: 1,
    kind: 'opencode',
    provider,
    credential: {
      server: 'https://opencode.ai/console',
      accessToken: 'stored-access',
      refreshToken: 'stored-refresh',
      expiresAt: 0,
      accountID: 'user_1',
    },
  }
}

function setup(
  envelopes: Record<string, AccountEnvelope>,
  options: { onWarn?: (message: string) => void } = {},
) {
  const zhipu = vi.fn<UsageCredentials['zhipuCredential']>(async () => ({ pat: 'pat' }))
  const opencode = vi.fn<UsageCredentials['opencodeUsageCredential']>(async () => ({
    accessToken: 'oc-access',
    orgID: 'wrk_1',
  }))
  const service = createUsageService(
    {
      envelopeOf: (key) => envelopes[key],
      zhipuCredential: zhipu,
      opencodeUsageCredential: opencode,
    },
    options,
  )
  return { service, zhipu, opencode }
}

beforeEach(() => {
  vi.mocked(readCopilotQuota).mockReset()
  vi.mocked(fetchZhipuQuota).mockReset()
  vi.mocked(fetchOpenCodeGoQuota).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('账号用量服务', () => {
  it('没有用量适配器的账号与不存在的账号给出 not_signed_in，不取任何凭据', async () => {
    const { service, zhipu } = setup({ a: envelope('anthropic', {}), z: envelope('zai', {}) })
    const unavailable = { kind: 'unavailable', code: 'not_signed_in', detail: '账号「a」没有用量适配器' }
    expect(await service.read('a', false)).toEqual({ ...unavailable, key: 'a' })
    expect(await service.read('missing', false)).toEqual({
      ...unavailable,
      key: 'missing',
      detail: '账号「missing」没有用量适配器',
    })
    expect(await service.read('z', false)).toMatchObject({ key: 'z', code: 'not_signed_in' })
    expect(zhipu).not.toHaveBeenCalled()
  })

  it('智谱账号用 PAT 查询：窗口原样透传；接口失败按原因码返回，异常归 unknown', async () => {
    const { service, zhipu } = setup({ z: envelope('zai-coding-cn', {}) })
    vi.mocked(fetchZhipuQuota).mockResolvedValueOnce({ ok: true, windows: [WINDOW], queriedAt: 123 })
    expect(await service.read('z', true)).toEqual({
      kind: 'quota',
      key: 'z',
      family: 'zai-coding-cn',
      windows: [WINDOW],
      queriedAt: 123,
    })
    expect(zhipu).toHaveBeenCalledWith('z')
    expect(fetchZhipuQuota).toHaveBeenCalledWith('pat', { fetch: undefined })
    vi.mocked(fetchZhipuQuota).mockResolvedValueOnce({
      ok: false,
      code: 'unknown',
      error: 'quota endpoint answered 503',
    })
    expect(await service.read('z', true)).toEqual({
      kind: 'unavailable',
      key: 'z',
      code: 'unknown',
      detail: 'quota endpoint answered 503',
    })
    zhipu.mockRejectedValueOnce(new Error('project token disabled'))
    expect(await service.read('z', true)).toEqual({
      kind: 'unavailable',
      key: 'z',
      code: 'unknown',
      detail: 'project token disabled',
    })
  })

  it('Copilot 账号：用 GitHub 登录令牌查询，剩余换算为已用；无限额度不带百分比；企业账号不支持', async () => {
    const { service } = setup({ g: envelope('github-copilot', {}) })
    vi.mocked(readCopilotQuota).mockResolvedValueOnce({
      remainingPct: 70,
      remaining: 210,
      entitlement: 300,
      unlimited: false,
      resetMs: 1,
    })
    expect(await service.read('g', false)).toMatchObject({
      kind: 'quota',
      key: 'g',
      family: 'github-copilot',
      windows: [
        {
          id: 'premium_interactions',
          label: { kind: 'premiumRequests' },
          usedPct: 30,
          resetMs: 1,
          remaining: 210,
          entitlement: 300,
        },
      ],
    })
    expect(readCopilotQuota).toHaveBeenCalledWith('refresh', { fetch: undefined })
    vi.mocked(readCopilotQuota).mockResolvedValueOnce({
      remainingPct: null,
      remaining: null,
      entitlement: null,
      unlimited: true,
      resetMs: null,
    })
    expect(await service.read('g', true)).toMatchObject({
      windows: [{ usedPct: null, unlimited: true, remaining: null, entitlement: null }],
    })
    const enterprise = setup({ g: envelope('github-copilot', { enterpriseUrl: 'https://ghe.example.com' }) })
    expect(await enterprise.service.read('g', false)).toEqual({
      kind: 'unavailable',
      key: 'g',
      code: 'unsupported_account',
      detail: 'Copilot Enterprise 账号暂不支持此 GitHub.com 额度接口',
    })
  })

  it('OpenCode Go 账号：用有效登录令牌与工作区查询，三个窗口按接口语义透传', async () => {
    const { service, opencode } = setup({ go: opencodeEnvelope() })
    vi.mocked(fetchOpenCodeGoQuota).mockResolvedValueOnce({
      ok: true,
      windows: GO_WINDOWS,
      queriedAt: 123,
    })
    expect(await service.read('go', true)).toEqual({
      kind: 'quota',
      key: 'go',
      family: 'opencode-go',
      windows: GO_WINDOWS,
      queriedAt: 123,
    })
    expect(opencode).toHaveBeenCalledWith('go')
    expect(fetchOpenCodeGoQuota).toHaveBeenCalledWith('oc-access', 'wrk_1', { fetch: undefined })
  })

  it('OpenCode Go 的令牌被拒时强制续期后只重试一次', async () => {
    const { service, opencode } = setup({ go: opencodeEnvelope() })
    opencode
      .mockResolvedValueOnce({ accessToken: 'oc-stale', orgID: 'wrk_1' })
      .mockResolvedValueOnce({ accessToken: 'oc-fresh', orgID: 'wrk_1' })
    vi.mocked(fetchOpenCodeGoQuota)
      .mockResolvedValueOnce({ ok: false, code: 'unauthorized', error: 'OpenCode 401' })
      .mockResolvedValueOnce({ ok: true, windows: GO_WINDOWS, queriedAt: 456 })
    expect(await service.read('go', true)).toMatchObject({
      kind: 'quota',
      family: 'opencode-go',
      queriedAt: 456,
    })
    expect(opencode.mock.calls).toEqual([['go'], ['go', true]])
    expect(vi.mocked(fetchOpenCodeGoQuota).mock.calls.map((call) => call[0])).toEqual([
      'oc-stale',
      'oc-fresh',
    ])
  })

  it('OpenCode Go 的续期后仍 401、未订阅、缺工作区分别给出明确原因，不伪造额度', async () => {
    const unauthorized = setup({ go: opencodeEnvelope() })
    vi.mocked(fetchOpenCodeGoQuota).mockResolvedValue({
      ok: false,
      code: 'unauthorized',
      error: 'OpenCode 仍拒绝新令牌（HTTP 401）',
    })
    expect(await unauthorized.service.read('go', true)).toEqual({
      kind: 'unavailable',
      key: 'go',
      code: 'not_signed_in',
      detail: 'OpenCode 仍拒绝新令牌（HTTP 401）',
    })
    expect(unauthorized.opencode.mock.calls).toEqual([['go'], ['go', true]])

    vi.mocked(fetchOpenCodeGoQuota).mockReset()
    vi.mocked(fetchOpenCodeGoQuota).mockResolvedValueOnce({
      ok: false,
      code: 'not_subscribed',
      error: 'OpenCode Go 用量接口返回 HTTP 403：OpenCode Go subscription required.',
    })
    expect(await unauthorized.service.read('go', true)).toEqual({
      kind: 'unavailable',
      key: 'go',
      code: 'not_subscribed',
      detail: 'OpenCode Go 用量接口返回 HTTP 403：OpenCode Go subscription required.',
    })

    vi.mocked(fetchOpenCodeGoQuota).mockReset()
    const noWorkspace = setup({ go: opencodeEnvelope() })
    noWorkspace.opencode.mockResolvedValueOnce({ accessToken: 'oc-access', orgID: undefined })
    expect(await noWorkspace.service.read('go', true)).toMatchObject({
      kind: 'unavailable',
      key: 'go',
      code: 'workspace_unavailable',
    })
    expect(fetchOpenCodeGoQuota).not.toHaveBeenCalled()
  })
})

describe('用量缓存', () => {
  function cached() {
    const host = setup({ z: envelope('zai-coding-cn', {}) })
    vi.mocked(fetchZhipuQuota).mockResolvedValue({ ok: true, windows: [WINDOW], queriedAt: 1 })
    return host
  }

  it('成功结果缓存 4 分钟、失败结果缓存 30 秒，force 绕过缓存，并发查询共用一次请求', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service } = cached()
    const [first, second] = await Promise.all([service.read('z', false), service.read('z', false)])
    expect(first).toBe(second)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(1)
    vi.setSystemTime(239_000)
    await service.read('z', false)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(1)
    vi.setSystemTime(240_000)
    await service.read('z', false)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(2)
    await service.read('z', true)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(3)

    vi.mocked(fetchZhipuQuota).mockResolvedValue({ ok: false, code: 'unknown', error: 'down' })
    // 上一次成功结果在 240s 落地，成功缓存到 480s 才过期。
    vi.setSystemTime(480_000)
    expect(await service.read('z', false)).toMatchObject({ kind: 'unavailable', detail: 'down' })
    vi.setSystemTime(509_000)
    await service.read('z', false)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(4)
    vi.setSystemTime(510_000)
    await service.read('z', false)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(5)
  })

  it('凭据变化后丢弃缓存，并隔离旧账号尚未完成的查询', async () => {
    let finishOld: (value: { ok: true; windows: QuotaWindow[]; queriedAt: number }) => void = () => {}
    vi.mocked(fetchZhipuQuota).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve
        }),
    )
    const { service } = cached()
    const old = service.read('z', false)
    await Promise.resolve()
    service.invalidate('z')
    expect(await service.read('z', false)).toMatchObject({ kind: 'quota', windows: [WINDOW] })
    finishOld({ ok: true, windows: [{ ...WINDOW, usedPct: 99 }], queriedAt: 0 })
    expect(await old).toEqual({
      kind: 'unavailable',
      key: 'z',
      code: 'authorization_changed',
      detail: 'credentials/record-updated during z query',
    })
    // 旧结果没有落地：缓存里仍是新账号的额度。
    vi.mocked(fetchZhipuQuota).mockResolvedValue({ ok: false, code: 'unknown', error: 'should not refetch' })
    expect(await service.read('z', false)).toMatchObject({ kind: 'quota', windows: [WINDOW] })
  })
})

describe('用量降级（传输类失败回退最近成功结果）', () => {
  // 首次成功后固定进入传输失败状态：断连（TypeError）由智谱适配原样抛出。
  function degraded(onWarn?: (message: string) => void) {
    const host = setup({ z: envelope('zai-coding-cn', {}) }, onWarn ? { onWarn } : {})
    vi.mocked(fetchZhipuQuota)
      .mockResolvedValueOnce({ ok: true, windows: [WINDOW], queriedAt: 1 })
      .mockRejectedValue(new TypeError('fetch failed'))
    return host
  }

  it('传输类失败回退最近成功结果：同一对象与成功时刻，force 也降级并告警', async () => {
    const onWarn = vi.fn()
    const { service } = degraded(onWarn)
    const good = await service.read('z', true)
    expect(good).toMatchObject({ kind: 'quota', queriedAt: 1 })
    const stale = await service.read('z', true)
    expect(stale).toBe(good)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(2)
    expect(onWarn).toHaveBeenCalledOnce()
    expect(onWarn.mock.calls[0][0]).toContain('最近成功结果')
    expect(onWarn.mock.calls[0][0]).toContain('fetch failed')
  })

  it('降级后按 30 秒节流：期间不再打上游，过期即重试且优先于新鲜的成功缓存', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service } = degraded()
    const good = await service.read('z', false)
    await service.read('z', true)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(2)
    // 失败后 30 秒内的轮询直接拿旧数据，不重复请求。
    vi.setSystemTime(10_000)
    expect(await service.read('z', false)).toBe(good)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(2)
    // 节流过期即重试：尽管成功缓存（at=0）还在 4 分钟内，也不许把重试短路。
    vi.setSystemTime(31_000)
    expect(await service.read('z', false)).toBe(good)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(3)
  })

  it('降级结果不落地：重试成功即恢复新数据并清除失败状态', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const { service } = degraded()
    const good = await service.read('z', false)
    await service.read('z', true)
    vi.setSystemTime(31_000)
    vi.mocked(fetchZhipuQuota).mockResolvedValueOnce({
      ok: true,
      windows: [{ ...WINDOW, usedPct: 50 }],
      queriedAt: 31_000,
    })
    const recovered = await service.read('z', false)
    expect(recovered).toMatchObject({ kind: 'quota', queriedAt: 31_000 })
    expect(recovered).not.toBe(good)
    // 失败状态已清除：再次传输失败回退的是新成功结果。
    await service.read('z', true)
    expect(await service.read('z', false)).toBe(recovered)
    expect(fetchZhipuQuota).toHaveBeenCalledTimes(4)
  })

  it('业务与解析失败不降级：有历史成功时仍如实上报并覆盖缓存', async () => {
    const { service } = degraded()
    await service.read('z', false)
    vi.mocked(fetchZhipuQuota).mockResolvedValue({ ok: false, code: 'unknown', error: '限流' })
    expect(await service.read('z', true)).toEqual({
      kind: 'unavailable',
      key: 'z',
      code: 'unknown',
      detail: '限流',
    })
    vi.mocked(fetchZhipuQuota).mockRejectedValueOnce(new SyntaxError('Unexpected token'))
    expect(await service.read('z', true)).toMatchObject({ code: 'unknown', detail: 'Unexpected token' })
  })

  it('没有历史成功时不降级：传输失败如实上报', async () => {
    const { service } = setup({ z: envelope('zai-coding-cn', {}) })
    vi.mocked(fetchZhipuQuota).mockRejectedValue(new TypeError('fetch failed'))
    expect(await service.read('z', false)).toEqual({
      kind: 'unavailable',
      key: 'z',
      code: 'unknown',
      detail: 'fetch failed',
    })
  })
})
