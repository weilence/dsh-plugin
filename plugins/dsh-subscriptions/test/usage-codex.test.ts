import type { AccountEnvelope } from '../src/accounts/credential-store'
import { CodexQuotaError, codexAccountIdOf, readCodexQuota } from '../src/usage/codex'
import { describe, expect, it, vi } from 'vitest'

const primary = {
  used_percent: 100,
  limit_window_seconds: 18_000,
  reset_after_seconds: 900,
  reset_at: 2_000_000_000,
}
const base = {
  plan_type: 'plus',
  rate_limit: { allowed: true, limit_reached: false, primary_window: primary, secondary_window: null },
}
const credential = { access: 'access-secret', accountId: 'account-secret' }

const oauthEnvelope = (value: Record<string, unknown>, provider = 'openai-codex'): AccountEnvelope => ({
  v: 1,
  kind: 'oauth',
  provider,
  credential: value,
})

const zcodeEnvelope = (): AccountEnvelope => ({
  v: 1,
  kind: 'zcode',
  provider: 'openai-codex',
  credential: { accountId: 'acc' },
})

function fakeFetch(value: unknown = base, status = 200) {
  return vi.fn<typeof fetch>(async () => Response.json(value, { status }))
}

function codeOf(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    return error instanceof CodexQuotaError ? error.code : 'not-codex-error'
  }
  return 'no-error'
}

describe('Codex ChatGPT 配额直接读取', () => {
  it('用传入的 access 与 accountId 请求固定 URL，不根据百分比推断可用性', async () => {
    const request = fakeFetch()
    await expect(readCodexQuota(credential, { fetch: request })).resolves.toEqual({
      windows: [
        {
          bucketId: 'codex',
          bucketName: 'Codex',
          kind: 'primary',
          usedPct: 100,
          resetMs: 2_000_000_000_000,
          windowMins: 300,
        },
      ],
    })
    expect(request).toHaveBeenCalledWith('https://chatgpt.com/backend-api/wham/usage', {
      method: 'GET',
      headers: { Authorization: 'Bearer access-secret', 'ChatGPT-Account-ID': 'account-secret' },
      signal: expect.any(AbortSignal),
      redirect: 'error',
    })
  })

  it('access 缺失或为空按未登录拒绝，不发请求', async () => {
    const request = fakeFetch()
    for (const broken of [
      { ...credential, access: undefined },
      { ...credential, access: '' },
    ]) {
      await expect(readCodexQuota(broken, { fetch: request })).rejects.toMatchObject({
        code: 'not_signed_in',
      })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('输出顶层与所有附加桶，忽略未消费的 allowed/limit_reached 字段', async () => {
    const request = fakeFetch({
      ...base,
      rate_limit: { ...base.rate_limit, allowed: false, limit_reached: true },
      additional_rate_limits: [
        {
          limit_name: 'Reviews',
          metered_feature: 'code_review',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { ...primary, used_percent: 0 },
            secondary_window: { ...primary, used_percent: 25, limit_window_seconds: 604_800 },
          },
        },
        { limit_name: 'Inactive', metered_feature: 'inactive', rate_limit: null },
      ],
    })
    const quota = await readCodexQuota(credential, { fetch: request })
    expect(quota.windows).toHaveLength(3)
    expect(quota.windows[0]).toMatchObject({ usedPct: 100 })
    expect(quota.windows[1]).toMatchObject({
      bucketId: 'code_review',
      bucketName: 'Reviews',
      usedPct: 0,
    })
    expect(quota.windows[2]).toMatchObject({ bucketId: 'code_review', kind: 'secondary', windowMins: 10080 })
  })

  it('没有默认桶时仍能展示附加桶', async () => {
    const value = await readCodexQuota(credential, {
      fetch: fakeFetch({
        plan_type: 'plus',
        rate_limit: null,
        additional_rate_limits: [
          {
            limit_name: 'Other',
            metered_feature: 'other',
            rate_limit: {
              allowed: false,
              limit_reached: true,
              primary_window: primary,
            },
          },
        ],
      }),
    })
    expect(value).toEqual({
      windows: [
        {
          bucketId: 'other',
          bucketName: 'Other',
          kind: 'primary',
          usedPct: 100,
          resetMs: 2_000_000_000_000,
          windowMins: 300,
        },
      ],
    })
  })

  it.each([
    [
      { ...base, rate_limit: { ...base.rate_limit, primary_window: { ...primary, reset_at: 'bad' } } },
      'reset_at',
    ],
    [
      { ...base, rate_limit: { ...base.rate_limit, primary_window: { ...primary, used_percent: -1 } } },
      'used_percent',
    ],
    [{ ...base, rate_limit: null }, '没有可展示'],
  ])('拒绝无效的官方响应而不猜测数据', async (body, message) => {
    await expect(readCodexQuota(credential, { fetch: fakeFetch(body) })).rejects.toMatchObject({
      code: 'invalid_wire',
      message: expect.stringContaining(message),
    })
  })

  it('附加桶的任意 ID 不会被带入错误消息', async () => {
    const request = fakeFetch({
      plan_type: 'plus',
      additional_rate_limits: [
        {
          limit_name: 'Unsafe',
          metered_feature: 'refresh-secret',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { ...primary, reset_at: 'bad' },
          },
        },
      ],
    })
    const failure = (await readCodexQuota(credential, { fetch: request }).catch(
      (error: unknown) => error,
    )) as CodexQuotaError
    expect(failure.code).toBe('invalid_wire')
    expect(failure.message).not.toContain('secret')
  })

  it('HTTP 错误只暴露状态码，不暴露带密钥的响应正文', async () => {
    const request = vi.fn<typeof fetch>(
      async () => new Response('access-secret refresh-secret account-secret', { status: 401 }),
    )
    const error = (await readCodexQuota(credential, { fetch: request }).catch(
      (cause: unknown) => cause,
    )) as CodexQuotaError
    expect(error).toMatchObject({ code: 'http_error', message: 'ChatGPT 配额请求返回 HTTP 401' })
    expect(error.message).not.toContain('secret')
  })

  it('保留请求失败的真实 cause，展示消息不回显密钥', async () => {
    const cause = new Error('access-secret refresh-secret account-secret')
    const request = vi.fn<typeof fetch>(async () => {
      throw cause
    })
    const failure = (await readCodexQuota(credential, { fetch: request }).catch(
      (error: unknown) => error,
    )) as CodexQuotaError
    expect(failure.code).toBe('request_error')
    expect(failure.cause).toBe(cause)
    expect(failure.message).not.toContain('secret')
  })

  it('限定整个操作超时，阻断仍未完成的请求继续', async () => {
    vi.useFakeTimers()
    try {
      const request = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
      const pending = readCodexQuota(credential, { fetch: request, timeoutMs: 1_000 })
      const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' })
      await vi.advanceTimersByTimeAsync(1_000)
      await assertion
      expect(request).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('流式读取超过上限的响应立即拒绝，不把响应正文回显', async () => {
    const request = fakeFetch({ ...base, huge: 'access-secret'.repeat(100) })
    await expect(readCodexQuota(credential, { fetch: request, maxBodyBytes: 100 })).rejects.toMatchObject({
      code: 'invalid_wire',
      message: expect.stringContaining('100 字节上限'),
    })
  })
})

describe('codexAccountIdOf', () => {
  it('从 oauth 信封的 credential.accountId 取账号标识', () => {
    expect(
      codexAccountIdOf(
        oauthEnvelope({ type: 'oauth', refresh: 'r', access: 'a', expires: 1, accountId: 'acc-1' }),
      ),
    ).toBe('acc-1')
  })

  it('信封缺失或凭据不是 OAuth grant 按 invalid_wire 拒绝', () => {
    expect(() => codexAccountIdOf(undefined)).toThrow(CodexQuotaError)
    expect(codeOf(() => codexAccountIdOf(undefined))).toBe('invalid_wire')
    expect(codeOf(() => codexAccountIdOf(zcodeEnvelope()))).toBe('invalid_wire')
    expect(
      codeOf(() => codexAccountIdOf(oauthEnvelope({ type: 'api_key', key: 'k', accountId: 'acc' }))),
    ).toBe('invalid_wire')
  })

  it('缺 accountId 按 not_signed_in 拒绝', () => {
    expect(
      codeOf(() => codexAccountIdOf(oauthEnvelope({ type: 'oauth', refresh: 'r', access: 'a', expires: 1 }))),
    ).toBe('not_signed_in')
    expect(
      codeOf(() =>
        codexAccountIdOf(
          oauthEnvelope({ type: 'oauth', refresh: 'r', access: 'a', expires: 1, accountId: '' }),
        ),
      ),
    ).toBe('not_signed_in')
  })
})
