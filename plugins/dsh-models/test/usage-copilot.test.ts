import type { AccountEnvelope } from '../src/accounts/credential-store'
import { copilotCredentialOf, readCopilotQuota } from '../src/usage/copilot'
import { UsageError } from '../src/usage/types'
import { describe, expect, it, vi } from 'vitest'

const snapshot = {
  quota_reset_date: '2026-10-01T00:00:00Z',
  quota_snapshots: {
    premium_interactions: {
      entitlement: 300,
      remaining: 210,
      percent_remaining: 70,
      unlimited: false,
    },
  },
}

const oauthEnvelope = (credential: Record<string, unknown>): AccountEnvelope => ({
  v: 1,
  kind: 'oauth',
  provider: 'github-copilot',
  credential,
})

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('GitHub Copilot 套餐额度私有接口', () => {
  it('用传入的 GitHub OAuth token 请求私有接口，不使用 Copilot access 或 Billing PAT', async () => {
    const request = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => json(snapshot))
    const result = await readCopilotQuota('github-oauth', { fetch: request })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[0]).toBe('https://api.github.com/copilot_internal/user')
    const init = request.mock.calls[0]?.[1] as RequestInit
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(new Headers(init.headers).get('authorization')).toBe('token github-oauth')
    expect(new Headers(init.headers).get('editor-version')).toBeTruthy()
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(result).toEqual({
      remainingPct: 70,
      remaining: 210,
      entitlement: 300,
      unlimited: false,
      resetMs: Date.parse('2026-10-01T00:00:00Z'),
    })
  })

  it('无限量及无重置时间明确表示未知数值，不伪造零额度', async () => {
    const request = vi.fn(async () =>
      json({ quota_snapshots: { premium_interactions: { unlimited: true } } }),
    )
    await expect(readCopilotQuota('github-oauth', { fetch: request })).resolves.toEqual({
      remainingPct: null,
      remaining: null,
      entitlement: null,
      unlimited: true,
      resetMs: null,
    })
  })

  it('缺失或无效的高级请求快照明确失败，不拿其他配额充数', async () => {
    for (const response of [
      json({ quota_snapshots: { chat: { percent_remaining: 80 } } }),
      json({
        ...snapshot,
        quota_snapshots: {
          premium_interactions: { ...snapshot.quota_snapshots.premium_interactions, is_placeholder: true },
        },
      }),
      json({
        ...snapshot,
        quota_snapshots: {
          premium_interactions: { ...snapshot.quota_snapshots.premium_interactions, percent_remaining: 130 },
        },
      }),
      json({
        ...snapshot,
        quota_snapshots: {
          premium_interactions: { ...snapshot.quota_snapshots.premium_interactions, remaining: 'unknown' },
        },
      }),
      json({ ...snapshot, quota_reset_date: 'invalid date' }),
      new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    ]) {
      await expect(readCopilotQuota('github-oauth', { fetch: async () => response })).rejects.toThrow()
    }
  })

  it('限制正文大小并拒绝非 JSON、无正文及无效 JSON', async () => {
    for (const response of [
      json(snapshot, 200, { 'content-length': '1048577' }),
      new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
      new Response('{', { headers: { 'content-type': 'application/json' } }),
      new Response(null, { headers: { 'content-type': 'application/json' } }),
    ]) {
      await expect(readCopilotQuota('github-oauth', { fetch: async () => response })).rejects.toThrow()
    }
  })

  it('报告状态码与网络错误，同时不泄漏 OAuth token', async () => {
    await expect(
      readCopilotQuota('github-oauth', { fetch: async () => json({ message: 'private' }, 403) }),
    ).rejects.toThrow(/HTTP 403.*私有接口可能已变化/)
    await expect(
      readCopilotQuota('github-oauth', {
        fetch: async () => {
          throw new Error('网络断开 github-oauth')
        },
      }),
    ).rejects.toThrow('网络断开 [redacted]')
  })
})

describe('copilotCredentialOf', () => {
  it('取 GitHub 登录的 refresh token，而不是 Copilot access', () => {
    expect(
      copilotCredentialOf(
        oauthEnvelope({ type: 'oauth', refresh: 'github-oauth', access: 'copilot-api', expires: 1 }),
      ),
    ).toEqual({ refresh: 'github-oauth' })
  })

  it('Enterprise 账号按不支持的账号拒绝', () => {
    try {
      copilotCredentialOf(
        oauthEnvelope({
          type: 'oauth',
          refresh: 'github-oauth',
          access: 'copilot-api',
          expires: 1,
          enterpriseUrl: 'example.ghe.com',
        }),
      )
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError)
      expect(error).toMatchObject({ code: 'unsupported_account' })
    }
  })

  it.each([
    ['信封缺失', undefined],
    [
      '信封非 oauth',
      {
        v: 1,
        kind: 'zcode',
        provider: 'github-copilot',
        credential: { type: 'oauth', refresh: 'github-oauth' },
      } satisfies AccountEnvelope,
    ],
    ['credential 不是 oauth', oauthEnvelope({ type: 'api_key', key: 'k', refresh: 'github-oauth' })],
    ['refresh 为空', oauthEnvelope({ type: 'oauth', refresh: '', access: 'copilot-api', expires: 1 })],
    ['refresh 不是字符串', oauthEnvelope({ type: 'oauth', refresh: 123, access: 'copilot-api', expires: 1 })],
    [
      'refresh 含换行',
      oauthEnvelope({ type: 'oauth', refresh: 'invalid\r\nHeader: x', access: 'copilot-api', expires: 1 }),
    ],
  ])('%s 时抛普通 Error 而非 UsageError', (_name, envelope) => {
    expect(() => copilotCredentialOf(envelope)).toThrow(Error)
    expect(() => copilotCredentialOf(envelope)).not.toThrow(UsageError)
  })
})
