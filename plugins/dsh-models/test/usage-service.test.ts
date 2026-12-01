import type { ModelAuth } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountEnvelope } from '../src/accounts/credential-store'
import { createUsageService } from '../src/usage'
import type { UsageCredentials } from '../src/usage'
import { readCodexQuota } from '../src/usage/codex'
import { readCopilotQuota } from '../src/usage/copilot'
import { fetchZhipuQuota } from '../src/usage/zhipu'
import type { QuotaWindow } from '../src/usage/zhipu'

vi.mock('../src/usage/codex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/codex')>()),
  readCodexQuota: vi.fn(),
}))

vi.mock('../src/usage/copilot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/copilot')>()),
  readCopilotQuota: vi.fn(),
}))

vi.mock('../src/usage/zhipu', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/usage/zhipu')>()),
  fetchZhipuQuota: vi.fn(),
}))

const WINDOW: QuotaWindow = {
  id: '5h',
  label: { kind: 'window', windowMins: 300 },
  usedPct: 25,
  resetMs: null,
}

function envelope(provider: string, credential: Record<string, unknown>): AccountEnvelope {
  return {
    v: 1,
    kind: 'oauth',
    provider,
    credential: { type: 'oauth', access: 'access', refresh: 'refresh', expires: 0, ...credential },
  }
}

function setup(envelopes: Record<string, AccountEnvelope>) {
  const zhipu = vi.fn<UsageCredentials['zhipuCredential']>(async () => ({ pat: 'pat' }))
  const oauth = vi.fn<UsageCredentials['oauthCredential']>(async (): Promise<ModelAuth> => ({
    apiKey: 'access',
  }))
  const service = createUsageService({
    envelopeOf: (key) => envelopes[key],
    zhipuCredential: zhipu,
    oauthCredential: oauth,
  })
  return { service, zhipu, oauth }
}

beforeEach(() => {
  vi.mocked(readCodexQuota).mockReset()
  vi.mocked(readCopilotQuota).mockReset()
  vi.mocked(fetchZhipuQuota).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('账号用量服务', () => {
  it('没有用量适配器的账号与不存在的账号给出 not_signed_in，不取任何凭据', async () => {
    const { service, zhipu, oauth } = setup({ a: envelope('anthropic', {}), z: envelope('zai', {}) })
    const unavailable = { kind: 'unavailable', code: 'not_signed_in', detail: '账号「a」没有用量适配器' }
    expect(await service.read('a', false)).toEqual({ ...unavailable, key: 'a' })
    expect(await service.read('missing', false)).toEqual({
      ...unavailable,
      key: 'missing',
      detail: '账号「missing」没有用量适配器',
    })
    expect(await service.read('z', false)).toMatchObject({ key: 'z', code: 'not_signed_in' })
    expect(zhipu).not.toHaveBeenCalled()
    expect(oauth).not.toHaveBeenCalled()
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

  it('Codex 账号：访问令牌 + accountId 查询；默认窗口只显示时长，附加额度保留桶名', async () => {
    const { service } = setup({ c: envelope('openai-codex', { accountId: 'acct-1' }) })
    vi.mocked(readCodexQuota).mockResolvedValueOnce({
      windows: [
        { bucketId: 'codex', bucketName: 'Codex', kind: 'primary', usedPct: 20, resetMs: 0, windowMins: 300 },
        {
          bucketId: 'codex',
          bucketName: 'Codex',
          kind: 'secondary',
          usedPct: 20,
          resetMs: 0,
          windowMins: 10080,
        },
        {
          bucketId: 'code_review',
          bucketName: 'Reviews',
          kind: 'primary',
          usedPct: 20,
          resetMs: 0,
          windowMins: 300,
        },
      ],
    })
    expect(await service.read('c', false)).toMatchObject({
      kind: 'quota',
      key: 'c',
      family: 'openai-codex',
      windows: [
        { id: 'codex:primary', label: { kind: 'window', windowMins: 300, role: 'primary' }, usedPct: 20 },
        {
          id: 'codex:secondary',
          label: { kind: 'window', windowMins: 10080, role: 'secondary' },
          usedPct: 20,
        },
        {
          id: 'code_review:primary',
          label: { kind: 'window', windowMins: 300, role: 'primary', bucketName: 'Reviews' },
          usedPct: 20,
        },
      ],
    })
    expect(readCodexQuota).toHaveBeenCalledWith(
      { access: 'access', accountId: 'acct-1' },
      { fetch: undefined },
    )
    vi.mocked(readCodexQuota).mockClear()
    const missing = setup({ c: envelope('openai-codex', {}) })
    expect(await missing.service.read('c', false)).toMatchObject({
      kind: 'unavailable',
      key: 'c',
      code: 'not_signed_in',
      detail: 'Codex 账号尚未登录 ChatGPT',
    })
    expect(readCodexQuota).not.toHaveBeenCalled()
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
