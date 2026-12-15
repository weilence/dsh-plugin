import type { AuthContext, Credential, CredentialInfo, CredentialStore } from '@earendil-works/pi-ai'
import type { Context } from '@deepseek-ai/cordis'
import {
  credentialKey,
  credentialKeyId,
  credentialKeyScope,
  isCredentialKeySegment,
} from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { RECORD_SCOPE } from './keys'
import type { AccountKind } from './wire'

/** 本插件拥有的凭据记录载荷：凭据本体按来源各自解释，seam 与其他插件不读。 */
export interface AccountEnvelope {
  v: 1
  kind: AccountKind
  /** 账号所属 Provider 的 pi-ai id。 */
  provider: string
  credential: unknown
}

export function recordKeyFor(routeKey: string): CredentialKey {
  return credentialKey(RECORD_SCOPE, routeKey)
}

export function envelopeOf(record: CredentialRecord | undefined): AccountEnvelope | undefined {
  if (record?.kind !== 'grant') return undefined
  const payload = record.payload as Partial<AccountEnvelope> | null
  if (payload === null || typeof payload !== 'object') return undefined
  if (
    payload.v !== 1 ||
    (payload.kind !== 'oauth' && payload.kind !== 'zcode' && payload.kind !== 'opencode')
  )
    return undefined
  return typeof payload.provider === 'string' ? (payload as AccountEnvelope) : undefined
}

function piCredentialOf(envelope: AccountEnvelope | undefined): Credential | undefined {
  if (envelope?.kind !== 'oauth') return undefined
  const credential = envelope.credential as Partial<Credential> | null
  if (credential === null || typeof credential !== 'object') return undefined
  return credential.type === 'oauth' || credential.type === 'api_key' ? (credential as Credential) : undefined
}

// pi-ai 凭据惯用显式 undefined，数组里的 undefined 经 JSON 往返会变成 null；凭据存储的
// 严格校验拒绝无法往返的值，这里先按 JSON 语义取像。
function jsonImage(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => (entry === undefined ? null : jsonImage(entry)))
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, member]) =>
        member === undefined ? [] : [[key, jsonImage(member)]],
      ),
    )
  }
  return value
}

/** 登录开始前登记的目标：记录尚不存在时 modify 需要知道往哪个 Provider 写。 */
export type LoginTargetResolver = (routeKey: string) => { kind: AccountKind; id: string } | undefined

export function accountCredentialStore(
  ctx: Pick<Context, 'credentials'>,
  targetOf: LoginTargetResolver,
): CredentialStore {
  return {
    async read(routeKey) {
      if (!isCredentialKeySegment(routeKey)) return undefined
      return piCredentialOf(envelopeOf(await ctx.credentials.readRecord(recordKeyFor(routeKey))))
    },
    async list(): Promise<readonly CredentialInfo[]> {
      const mine: CredentialInfo[] = []
      for (const entry of await ctx.credentials.listRecords()) {
        if (credentialKeyScope(entry.key) !== RECORD_SCOPE) continue
        const credential = piCredentialOf(envelopeOf(await ctx.credentials.readRecord(entry.key)))
        if (credential !== undefined) {
          mine.push({ providerId: credentialKeyId(entry.key), type: credential.type })
        }
      }
      return mine
    },
    async modify(routeKey, mutate) {
      const record = await ctx.credentials.modifyRecord(recordKeyFor(routeKey), async (current) => {
        const next = await mutate(piCredentialOf(envelopeOf(current)))
        if (next === undefined) return undefined
        const existing = envelopeOf(current)
        const target =
          existing === undefined ? targetOf(routeKey) : { kind: existing.kind, id: existing.provider }
        if (target === undefined || target.kind !== 'oauth') {
          throw new Error(`账号「${routeKey}」没有待写入的 OAuth 登录目标`)
        }
        const payload: AccountEnvelope = {
          v: 1,
          kind: 'oauth',
          provider: target.id,
          credential: jsonImage(next),
        }
        return { kind: 'grant', payload }
      })
      return piCredentialOf(envelopeOf(record))
    },
    async delete(routeKey) {
      if (isCredentialKeySegment(routeKey)) await ctx.credentials.deleteRecord(recordKeyFor(routeKey))
    },
  }
}

// 账号路由只认本插件的凭据记录：环境变量里的同名 Key 不能让已退出的账号继续可用。
export const closedAuthContext: AuthContext = { env: async () => undefined, fileExists: async () => false }
