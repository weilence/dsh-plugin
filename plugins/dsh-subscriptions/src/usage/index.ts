import { errMsg } from '@dsh-plugins/shared'
import type { AccountEnvelope } from '../accounts/credential-store'
import { copilotCredentialOf, readCopilotQuota } from './copilot'
import { fetchOpenCodeGoQuota } from './opencode-go'
import { isUsageFamily, UsageError } from './types'
import type { ProviderUsage } from './types'
import { fetchZhipuQuota, isTransportError } from './zhipu'

/** 用量服务读取账号凭据的最小面：由账号运行时提供，令牌只留在 host half。 */
export interface UsageCredentials {
  envelopeOf(key: string): AccountEnvelope | undefined
  zhipuCredential(key: string): Promise<{ pat: string }>
  /** 有效的 OpenCode 登录令牌与选中的工作区；refresh 为真时强制换票。 */
  opencodeUsageCredential(
    key: string,
    refresh?: boolean,
  ): Promise<{ accessToken: string; orgID: string | undefined }>
}

// 成功结果缓存约 4 分钟；失败结果短暂缓存，避免压垮上游。
const OK_TTL_MS = 240_000
const ERR_TTL_MS = 30_000

/** 异常 → 稳定原因码 + 安全详情：已知分类由抛出点携带，其余保真归 unknown。 */
function unavailable(key: string, error: unknown): ProviderUsage {
  if (error instanceof UsageError)
    return { kind: 'unavailable', key, code: error.code, detail: error.message }
  return { kind: 'unavailable', key, code: 'unknown', detail: errMsg(error) }
}

export interface UsageServiceOptions {
  /** 请求面；测试注入 fetch 用。 */
  fetch?: typeof fetch
  /** 降级到旧数据等值得追查的事件告警（对齐 CatalogMirror 的 onWarn 惯例）。 */
  onWarn?: (message: string) => void
}

export function createUsageService(credentials: UsageCredentials, options: UsageServiceOptions = {}) {
  const cached = new Map<string, { value: ProviderUsage; at: number }>()
  const running = new Map<string, Promise<ProviderUsage>>()
  const generations = new Map<string, number>()
  // 最近一次传输类失败的时刻：30 秒节流的依据（降级期间不反复打上游）。
  const missedAt = new Map<string, number>()
  const onWarn = options.onWarn ?? (() => {})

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

  async function readOpenCodeGo(key: string): Promise<ProviderUsage> {
    let auth = await credentials.opencodeUsageCredential(key)
    if (auth.orgID === undefined) {
      throw new UsageError(
        'workspace_unavailable',
        'OpenCode Console 登录未包含当前工作区，请重新登录并在浏览器中选定工作区',
      )
    }
    let result = await fetchOpenCodeGoQuota(auth.accessToken, auth.orgID, options)
    if (!result.ok && result.code === 'unauthorized') {
      // 令牌被提前拒绝时走模型请求同一强制续期链，换票后只重试一次。
      auth = await credentials.opencodeUsageCredential(key, true)
      if (auth.orgID === undefined) {
        throw new UsageError(
          'workspace_unavailable',
          'OpenCode Console 登录未包含当前工作区，请重新登录并在浏览器中选定工作区',
        )
      }
      result = await fetchOpenCodeGoQuota(auth.accessToken, auth.orgID, options)
    }
    if (!result.ok) {
      if (result.code === 'unauthorized') throw new UsageError('not_signed_in', result.error)
      if (result.code === 'not_subscribed') throw new UsageError('not_subscribed', result.error)
      throw new UsageError('unknown', result.error)
    }
    return {
      kind: 'quota',
      key,
      family: 'opencode-go',
      windows: result.windows,
      queriedAt: result.queriedAt,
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
    const now = Date.now()
    if (!force) {
      // 有失败记录时重试优先于成功缓存：节流内直接回最近成功数据，过期即重试——
      // 网络恢复最多迟一个节流周期才被发现，新鲜的成功缓存不得把重试短路。
      const missed = missedAt.get(key)
      if (missed !== undefined) {
        if (now - missed < ERR_TTL_MS && hit) return hit.value
      } else if (hit && now - hit.at < (hit.value.kind === 'unavailable' ? ERR_TTL_MS : OK_TTL_MS)) {
        return hit.value
      }
    }
    const generation = generations.get(key) ?? 0
    const task = (async (): Promise<ProviderUsage> => {
      try {
        if (family === 'zai-coding-cn') return await readZhipu(key)
        if (family === 'github-copilot') return await readCopilot(key)
        return await readOpenCodeGo(key)
      } catch (error) {
        // 传输类失败（没拿到应答，智谱与 OpenCode Go 适配器原样抛出）且有最近成功结果：
        // 降级回旧数据并告警，不落地失败、不覆盖缓存；业务与解析失败照常如实上报。
        const good = cached.get(key)
        if (isTransportError(error) && good?.value.kind === 'quota') {
          missedAt.set(key, Date.now())
          onWarn(`用量查询失败，继续使用账号「${key}」最近成功结果：${errMsg(error)}`)
          return good.value
        }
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
      // 降级回退的就是缓存里的旧对象（同一引用）：不重写缓存，at 保持成功时刻。
      if (value !== cached.get(key)?.value) {
        cached.set(key, { value, at: Date.now() })
        // 新事实已落地：无论是恢复成功还是如实上报的失败，都结束降级节流。
        missedAt.delete(key)
      }
      return value
    })().finally(() => {
      if (running.get(key) === shared) running.delete(key)
    })
    running.set(key, shared)
    return shared
  }

  /** 账号凭据变化后丢弃该账号的缓存与降级节流；进行中的查询结果因代次不符不再落地。 */
  function invalidate(key: string) {
    generations.set(key, (generations.get(key) ?? 0) + 1)
    cached.delete(key)
    missedAt.delete(key)
    running.delete(key)
  }

  return { read, invalidate }
}
