import type { ModelAuth } from '@earendil-works/pi-ai'
import { errMsg } from '@dsh-plugins/shared'
import type { AccountEnvelope } from '../accounts/credential-store'
import { CodexQuotaError, codexAccountIdOf, readCodexQuota } from './codex'
import { copilotCredentialOf, readCopilotQuota } from './copilot'
import { isUsageFamily, UsageError } from './types'
import type { ProviderUsage, UsageWindowLabel } from './types'
import { fetchZhipuQuota } from './zhipu'

/** 用量服务读取账号凭据的最小面：由账号运行时提供，令牌只留在 host half。 */
export interface UsageCredentials {
  envelopeOf(key: string): AccountEnvelope | undefined
  zhipuCredential(key: string): Promise<{ pat: string }>
  /** OAuth 账号的请求鉴权；过期令牌在存储锁内刷新后再返回。 */
  oauthCredential(key: string): Promise<ModelAuth>
}

// 成功结果缓存约 4 分钟；失败结果短暂缓存，避免压垮上游。
const OK_TTL_MS = 240_000
const ERR_TTL_MS = 30_000

/** 异常 → 稳定原因码 + 安全详情：已知分类由抛出点携带，其余保真归 unknown。 */
function unavailable(key: string, error: unknown): ProviderUsage {
  if (error instanceof UsageError)
    return { kind: 'unavailable', key, code: error.code, detail: error.message }
  if (error instanceof CodexQuotaError && error.code === 'not_signed_in') {
    return { kind: 'unavailable', key, code: 'not_signed_in', detail: error.message }
  }
  return { kind: 'unavailable', key, code: 'unknown', detail: errMsg(error) }
}

export function createUsageService(credentials: UsageCredentials, options: { fetch?: typeof fetch } = {}) {
  const cached = new Map<string, { value: ProviderUsage; at: number }>()
  const running = new Map<string, Promise<ProviderUsage>>()
  const generations = new Map<string, number>()

  async function readZhipu(key: string): Promise<ProviderUsage> {
    const result = await fetchZhipuQuota((await credentials.zhipuCredential(key)).pat, options)
    if (!result.ok) throw new UsageError(result.code, result.error)
    return {
      kind: 'quota',
      key,
      family: 'zai-coding-cn',
      windows: result.windows,
      queriedAt: result.queriedAt,
    }
  }

  async function readCodex(key: string): Promise<ProviderUsage> {
    const quota = await readCodexQuota(
      {
        access: (await credentials.oauthCredential(key)).apiKey,
        accountId: codexAccountIdOf(credentials.envelopeOf(key)),
      },
      options,
    )
    return {
      kind: 'quota',
      key,
      family: 'openai-codex',
      windows: quota.windows.map((window) => {
        const bucketId = window.bucketId ?? 'codex'
        const bucketName = bucketId === 'codex' ? undefined : (window.bucketName ?? bucketId)
        const label: UsageWindowLabel = {
          kind: 'window',
          windowMins: window.windowMins ?? null,
          role: window.kind,
          ...(bucketName === undefined ? {} : { bucketName }),
        }
        return { id: `${bucketId}:${window.kind}`, label, usedPct: window.usedPct, resetMs: window.resetMs }
      }),
      queriedAt: Date.now(),
    }
  }

  async function readCopilot(key: string): Promise<ProviderUsage> {
    const quota = await readCopilotQuota(copilotCredentialOf(credentials.envelopeOf(key)).refresh, options)
    return {
      kind: 'quota',
      key,
      family: 'github-copilot',
      windows: [
        {
          id: 'premium_interactions',
          label: { kind: 'premiumRequests' },
          usedPct: quota.remainingPct === null ? null : 100 - quota.remainingPct,
          resetMs: quota.resetMs,
          remaining: quota.remaining,
          entitlement: quota.entitlement,
          unlimited: quota.unlimited,
        },
      ],
      queriedAt: Date.now(),
    }
  }

  async function read(key: string, force: boolean): Promise<ProviderUsage> {
    const family = credentials.envelopeOf(key)?.provider
    if (!isUsageFamily(family)) {
      return { kind: 'unavailable', key, code: 'not_signed_in', detail: `账号「${key}」没有用量适配器` }
    }
    const pending = running.get(key)
    if (pending) return pending
    const hit = cached.get(key)
    if (!force && hit && Date.now() - hit.at < (hit.value.kind === 'unavailable' ? ERR_TTL_MS : OK_TTL_MS))
      return hit.value
    const generation = generations.get(key) ?? 0
    const task = (async (): Promise<ProviderUsage> => {
      try {
        if (family === 'zai-coding-cn') return await readZhipu(key)
        return family === 'openai-codex' ? await readCodex(key) : await readCopilot(key)
      } catch (error) {
        return unavailable(key, error)
      }
    })()
    const shared = (async (): Promise<ProviderUsage> => {
      const value = await task
      if (generation !== (generations.get(key) ?? 0)) {
        // client 按稳定码翻译摘要；detail 记录可追查的事实，不带界面文案。
        return {
          kind: 'unavailable',
          key,
          code: 'authorization_changed',
          detail: `credentials/record-updated during ${key} query`,
        }
      }
      cached.set(key, { value, at: Date.now() })
      return value
    })().finally(() => {
      if (running.get(key) === shared) running.delete(key)
    })
    running.set(key, shared)
    return shared
  }

  /** 账号凭据变化后丢弃该账号的缓存；进行中的查询结果因代次不符不再落地。 */
  function invalidate(key: string) {
    generations.set(key, (generations.get(key) ?? 0) + 1)
    cached.delete(key)
    running.delete(key)
  }

  return { read, invalidate }
}
