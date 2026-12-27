import { AuthorizationDeclinedError, AuthorizationError } from '@deepseek-ai/dsh-authorization'
import type {
  AuthorizationFlow,
  AuthorizationOutcome,
  AuthorizationRequest,
  AuthorizationService,
} from '@deepseek-ai/dsh-authorization'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type {
  CredentialKey,
  CredentialProvider,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
} from '@deepseek-ai/dsh-credentials'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle, LlmAdapter, LlmProviderInfo, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { createModels, envApiKeyAuth } from '@earendil-works/pi-ai'
import type { Credential, Model, OAuthAuth, Provider, ProviderAuthInteraction } from '@earendil-works/pi-ai'
import { vi } from 'vitest'
import type { ModelsDevCatalog } from '../src/catalog/types'
import type { UiLanguage } from '../src/accounts/names'
import type { PiAiProvidersModule } from '../src/accounts/pi-ai'
import { AccountRuntime, accountProvidersOf } from '../src/accounts/runtime'
import { RECORD_SCOPE } from '../src/accounts/keys'
import { HiddenModelsStore } from '../src/accounts/hidden-models'
import type { HiddenModelsRecord, HiddenModelsTable } from '../src/accounts/hidden-models'
import type { ZcodeGrant } from '../src/zhipu/zcode-login'
import type { OpenCodeGrant } from '../src/opencode/console-login'

type Listener = (...args: never[]) => void

const noStream = () => {
  throw new Error('测试不发起模型请求')
}

export function fakeModel(
  id: string,
  overrides: Partial<Model<'openai-completions'>> = {},
): Model<'openai-completions'> {
  return {
    id,
    provider: 'x',
    name: id.toUpperCase(),
    api: 'openai-completions',
    baseUrl: 'https://example.test/v1',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 200_000,
    maxTokens: 8_192,
    ...overrides,
  }
}

export function fakeOAuth(overrides: Partial<OAuthAuth> = {}): OAuthAuth {
  return {
    name: 'Test OAuth',
    loginLabel: 'Sign in',
    login: async (interaction: ProviderAuthInteraction) => {
      interaction.notify({ type: 'auth_url', url: 'https://example.test/auth' })
      return { type: 'oauth', access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 3_600_000 }
    },
    refresh: async (credential) => ({ ...credential, access: 'access-2' }),
    toAuth: async (credential) => ({ apiKey: credential.access }),
    ...overrides,
  }
}

// 真实的 pi-ai API Key 鉴权：官方适配器把 resolveApiKey 的结果作为 apiKey 选项传入，由它解出请求鉴权。
const apiKeyAuth = envApiKeyAuth('API Key', ['X_API_KEY'])

export function fakeProvider(id: string, overrides: Partial<Provider> = {}): Provider {
  return {
    id,
    name: `Name ${id}`,
    baseUrl: `https://${id}.test/v1`,
    auth: { oauth: fakeOAuth() },
    getModels: () => [fakeModel(`${id}-m1`), fakeModel(`${id}-m2`)],
    stream: noStream,
    streamSimple: noStream,
    ...overrides,
  }
}

export function fakeZcodeProvider(id: string, overrides: Partial<Provider> = {}): Provider {
  return fakeProvider(id, {
    name: `Name ${id}`,
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    auth: { apiKey: apiKeyAuth },
    ...overrides,
  })
}

export function fakeOpenCodeProvider(id: string, overrides: Partial<Provider> = {}): Provider {
  return fakeProvider(id, {
    name: `Name ${id}`,
    baseUrl: 'https://opencode.ai/inference/v1',
    auth: { apiKey: apiKeyAuth },
    ...overrides,
  })
}

export function oauthRecord(
  provider: string,
  credential: Credential = {
    type: 'oauth',
    access: 'stored',
    refresh: 'stored-r',
    expires: Date.now() + 3_600_000,
  },
): CredentialRecord {
  return { kind: 'grant', payload: { v: 1, kind: 'oauth', provider, credential } }
}

export function zcodeRecord(
  provider: string,
  grant: ZcodeGrant = { accessToken: 'zcode-token', profile: { name: 'user@example.com' } },
): CredentialRecord {
  return { kind: 'grant', payload: { v: 1, kind: 'zcode', provider, credential: grant } }
}

export function opencodeRecord(
  provider: string,
  grant: OpenCodeGrant = {
    server: 'https://opencode.ai/console',
    accessToken: 'oc-access-1',
    refreshToken: 'oc-refresh-1',
    expiresAt: Date.now() + 3_600_000,
    accountID: 'user_1',
    email: 'user@example.com',
  },
): CredentialRecord {
  return { kind: 'grant', payload: { v: 1, kind: 'opencode', provider, credential: grant } }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

/** 账号运行时依赖的宿主服务的内存替身：事件经同一条总线抵达，凭据写入与路由提交都会发事件。 */
export function fakeHost() {
  const listeners = new Map<string, Set<Listener>>()
  const emitted: string[] = []
  const on = (name: string, listener: Listener) => {
    const set = listeners.get(name) ?? new Set<Listener>()
    listeners.set(name, set)
    set.add(listener)
    return () => set.delete(listener)
  }
  const emit = (name: string, ...args: unknown[]) => {
    emitted.push(name)
    for (const listener of [...(listeners.get(name) ?? [])]) listener(...(args as never[]))
  }

  const records = new Map<string, CredentialRecord>()
  const credentials = {
    readRecord: async (key: CredentialKey) => records.get(key),
    describeRecord: async (key: CredentialKey): Promise<CredentialRecordInfo> => ({
      configured: records.has(key),
      kind: records.get(key)?.kind,
      writable: true,
    }),
    listRecords: async (): Promise<readonly CredentialRecordEntry[]> =>
      [...records].map(([key, record]) => ({ key: key as CredentialKey, kind: record.kind })),
    modifyRecord: async (
      key: CredentialKey,
      mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    ) => {
      const next = await mutate(records.get(key))
      if (next === undefined) return records.get(key)
      records.set(key, next)
      emit('credentials/record-updated', key)
      return next
    },
    deleteRecord: async (key: CredentialKey) => {
      if (records.delete(key)) emit('credentials/record-updated', key)
    },
  } satisfies Pick<
    CredentialProvider,
    'readRecord' | 'describeRecord' | 'listRecords' | 'modifyRecord' | 'deleteRecord'
  >

  const flows = new Map<string, AuthorizationFlow>()
  const inFlight = new Set<string>()
  const controllers = new Map<string, AbortController>()
  const entries = () =>
    [...flows.values()].map((flow) => ({
      key: flow.key,
      label: flow.label,
      methods: flow.methods,
      inFlight: inFlight.has(flow.key),
    }))
  const authorization = {
    registerFlow: (flow: AuthorizationFlow) => {
      if (flows.has(flow.key)) throw new AuthorizationError('duplicate flow', 'DUPLICATE_FLOW')
      flows.set(flow.key, flow)
      return () => {
        flows.delete(flow.key)
      }
    },
    list: () => entries(),
    describe: (key: CredentialKey) => entries().find((entry) => entry.key === key),
    cancel: (key: CredentialKey) => {
      controllers.get(key)?.abort(new AuthorizationError('cancelled', 'CANCELLED'))
    },
    begin: async ({ key, interaction }: AuthorizationRequest): Promise<AuthorizationOutcome> => {
      const flow = flows.get(key)
      if (flow === undefined) throw new AuthorizationError(`no flow for "${key}"`, 'NO_FLOW')
      if (inFlight.has(key)) throw new AuthorizationError(`already in flight: "${key}"`, 'ALREADY_IN_FLIGHT')
      const controller = new AbortController()
      inFlight.add(key)
      controllers.set(key, controller)
      let committed = false
      const off = on('credentials/record-updated', (updated: CredentialKey) => {
        if (updated === key) committed = true
      })
      try {
        await flow.run({
          method: flow.methods[0].id,
          signal: controller.signal,
          notify: (notice) => interaction.notify(notice),
          prompt: (prompt) => interaction.prompt(prompt),
          commit: async (record: CredentialRecord) => {
            controller.signal.throwIfAborted()
            await credentials.modifyRecord(key, async () => record)
          },
        })
        if (!committed) throw new AuthorizationError('resolved without committing', 'NOT_COMMITTED')
        return { status: 'authorized' }
      } catch (error) {
        if (controller.signal.aborted || error instanceof AuthorizationDeclinedError)
          return { status: 'cancelled' }
        throw error
      } finally {
        off()
        inFlight.delete(key)
        controllers.delete(key)
      }
    },
  } satisfies Pick<AuthorizationService, 'registerFlow' | 'list' | 'describe' | 'cancel' | 'begin'>

  const adapters = new Map<string, LlmProviderInfo>()
  let registered: LlmAdapter | undefined
  const llm = {
    registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle {
      registered = adapter
      const owned = new Set<string>()
      let released = false
      const commit = (next: string[]) => {
        const prepared = next.map((provider) => {
          if (adapters.has(provider) && !owned.has(provider)) {
            throw new LlmError(
              `an adapter for provider "${provider}" is already registered`,
              'DUPLICATE_ADAPTER',
            )
          }
          return adapter.providerInfo(provider)
        })
        for (const provider of owned) adapters.delete(provider)
        owned.clear()
        for (const row of prepared) {
          adapters.set(row.id, row)
          owned.add(row.id)
        }
        emit('llm/adapters-updated')
      }
      commit(providers)
      return Object.assign(
        () => {
          released = true
          for (const provider of owned) adapters.delete(provider)
          owned.clear()
          emit('llm/adapters-updated')
        },
        {
          replace: (next: string[]) => {
            if (released) throw new LlmError('disposed registration', 'REGISTRATION_DISPOSED')
            commit(next)
          },
        },
      )
    },
    listProviders: () => [...adapters.values()].map((row) => ({ ...row })),
  } satisfies Pick<LlmRuntime, 'registerAdapter' | 'listProviders'>

  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
  const hiddenModels = new Map<string, HiddenModelsRecord>()
  const installationIds = new Map<string, string>()
  const storageDomain = {
    open: async (spec: { name: string }) => {
      if (spec.name !== 'dsh_subscriptions') throw new Error(`unexpected storage domain "${spec.name}"`)
      return {
        table(name: string) {
          if (name === 'installation_id') {
            return {
              get: (key: string) => installationIds.get(key),
              put: async (key: string, value: string) => {
                installationIds.set(key, value)
              },
            }
          }
          if (name !== 'hidden_models') throw new Error(`unexpected storage table "${name}"`)
          return {
            get: (key: string) => hiddenModels.get(key),
            put: async (key: string, value: HiddenModelsRecord) => {
              hiddenModels.set(key, value)
            },
          }
        },
        close: async () => {},
      }
    },
  }
  const ctx = { credentials, authorization, llm, logger, on, emit, get: () => undefined, storageDomain }

  // 宿主 web 服务的注册表替身：按能力记录在册 provider，重复 id 与重复注销都报错。
  const web = (() => {
    const capability = () => {
      const registered = new Map<string, { id: string; title?: string }>()
      return {
        registered,
        register(provider: { id: string; title?: string }) {
          if (registered.has(provider.id)) throw new Error(`duplicate web provider "${provider.id}"`)
          registered.set(provider.id, provider)
          let released = false
          return () => {
            if (released) return
            released = true
            registered.delete(provider.id)
          }
        },
      }
    }
    const search = capability()
    const fetch = capability()
    return {
      registerSearchProvider: search.register,
      registerFetchProvider: fetch.register,
      search: search.registered,
      fetch: fetch.registered,
    }
  })()

  return {
    ctx,
    records,
    flows,
    llm,
    authorization,
    web,
    logger,
    emitted,
    hiddenModels,
    installationIds,
    /** 本插件适配器实例：路由提交时经 registerAdapter 送达宿主的那个对象。 */
    get registered(): LlmAdapter | undefined {
      return registered
    },
    /** 其他适配器（如官方 llm-pi-ai 的手填 Provider）占用 / 释放路由键。 */
    claim: (...providers: string[]) => {
      for (const provider of providers) adapters.set(provider, { id: provider, name: provider })
    },
    release: (...providers: string[]) => {
      for (const provider of providers) adapters.delete(provider)
      emit('llm/adapters-updated')
    },
    putRecord(scope: string, id: string, record: CredentialRecord) {
      records.set(credentialKey(scope, id), record)
    },
    putAccount(id: string, record: CredentialRecord) {
      records.set(credentialKey(RECORD_SCOPE, id), record)
    },
  }
}

export type FakeHost = ReturnType<typeof fakeHost>

export function createRuntime(
  host: FakeHost,
  providers: Provider[],
  options: {
    modelsDev?: () => ModelsDevCatalog | null
    modelsDevError?: () => string | undefined
    language?: UiLanguage
    web?: unknown
    fetch?: typeof fetch
    hiddenModels?: HiddenModelsStore
    deviceId?: string
  } = {},
): AccountRuntime {
  return new AccountRuntime({
    ctx: host.ctx as unknown as ConstructorParameters<typeof AccountRuntime>[0]['ctx'],
    piAi: { builtinModels: createModels } satisfies Pick<PiAiProvidersModule, 'builtinModels'>,
    providers: accountProvidersOf(providers),
    modelsDev: options.modelsDev ?? (() => null),
    ...(options.modelsDevError === undefined ? {} : { modelsDevError: options.modelsDevError }),
    ...(options.language === undefined ? {} : { language: options.language }),
    ...(options.web === undefined
      ? {}
      : { web: options.web as ConstructorParameters<typeof AccountRuntime>[0]['web'] }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    hiddenModels: options.hiddenModels ?? new HiddenModelsStore(memoryHiddenTable()),
    deviceId: options.deviceId ?? '00000000-0000-4000-8000-000000000001',
  })
}

export function memoryHiddenTable(): HiddenModelsTable {
  const rows = new Map<string, HiddenModelsRecord>()
  return {
    get: (key) => rows.get(key),
    put: async (key, value) => {
      rows.set(key, value)
    },
  }
}
