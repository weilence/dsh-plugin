import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { Api, CredentialStore, Model, ModelAuth, Models, Provider } from '@earendil-works/pi-ai'
import type { Context } from '@deepseek-ai/cordis'
import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import { credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import { LlmError, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { commonTopLevelOf, withHighestDefaultEffort } from './effort'
import type {
  AdapterRegistrationHandle,
  GenerateOptions,
  LlmModelInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiAdapterOptions, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { WebError } from '@deepseek-ai/dsh-web'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError } from '@dsh-plugins/shared/http'
import type { ModelsDevCatalog } from '../catalog/types'
import type { OpenCodeGrant } from '../opencode/console-login'
import { consoleLogin, consoleOrgIDs, refreshConsoleToken } from '../opencode/console-login'
import type { ProjectAccessToken, ZhipuFamily } from '../zhipu/project-token'
import { issueProjectToken, PAT_REFRESH_LEAD_MS } from '../zhipu/project-token'
import { isUsageFamily, usagePageOf } from '../usage/types'
import { ZhipuWebRegistry } from '../web/registry'
import type { ZcodeGrant, ZcodeLoginProvider } from '../zhipu/zcode-login'
import { zcodeLogin } from '../zhipu/zcode-login'
import { accountCredentialStore, closedAuthContext, envelopeOf, recordKeyFor } from './credential-store'
import type { AccountEnvelope } from './credential-store'
import { notifyPiAiEvent, restatePiAiPrompt } from './flows'
import type { HiddenModelsStore } from './hidden-models'
import { nextRouteKey, RECORD_SCOPE, routeDisplayName, suffixOf } from './keys'
import {
  buildAccountModels,
  fetchSupportedModelIds,
  hasModelsEndpoint,
  MODELS_ENDPOINT_BASE_URL,
  modelsDevModels,
} from './listing'
import { providerNameOf } from './names'
import type { UiLanguage } from './names'
import type { PiAiProvidersModule } from './pi-ai'
import { AuthAttemptRelay } from './relay'
import type {
  AccountKind,
  AccountModelWire,
  AccountProviderWire,
  AccountWire,
  AccountsDirectoryWire,
  AuthSequencedEvent,
  ListingDegradedCode,
} from './wire'

export interface AccountProvider {
  id: string
  kind: AccountKind
  /** pi-ai 给这种登录起的名字：官方授权面登记登录流程时用。 */
  loginLabel: string
  /** pi-ai 的内置 Provider：协议实现模板与静态目录；协议族与端点可由 models.dev 覆写。 */
  family: Provider
  /** zcode 来源的登录 Provider 与业务接口族。 */
  zcode?: { loginProvider: ZcodeLoginProvider; family: ZhipuFamily }
}

// 智谱两个 Provider 在 pi-ai 里只有 API Key，登录走 ZCode 的浏览器授权。
const ZCODE_PROVIDERS: Record<string, { loginProvider: ZcodeLoginProvider; family: ZhipuFamily }> = {
  'zai-coding-cn': { loginProvider: 'bigmodel', family: 'bigmodel' },
  zai: { loginProvider: 'zai', family: 'zai' },
}

// OpenCode Go 在 pi-ai 里也只有 API Key：登录走 Console 的设备授权，浏览器批准后凭据自动落位。
const OPENCODE_PROVIDERS = new Set(['opencode-go'])

// 支持范围显式列出，不随 pi-ai 升级自动把新增的 OAuth Provider 带进添加账号列表。
const ACCOUNT_PROVIDER_IDS = new Set([
  'anthropic',
  'github-copilot',
  'kimi-coding',
  'openai',
  'opencode-go',
  'openrouter',
  'xai',
  'zai',
  'zai-coding-cn',
])

export function accountProvidersOf(builtin: readonly Provider[]): AccountProvider[] {
  return builtin.flatMap((family): AccountProvider[] => {
    if (!ACCOUNT_PROVIDER_IDS.has(family.id)) return []
    const zcode = ZCODE_PROVIDERS[family.id]
    if (zcode !== undefined) return [{ id: family.id, kind: 'zcode', loginLabel: family.name, family, zcode }]
    const oauth = family.auth.oauth
    if (oauth !== undefined)
      return [{ id: family.id, kind: 'oauth', loginLabel: oauth.loginLabel ?? oauth.name, family }]
    if (OPENCODE_PROVIDERS.has(family.id) && family.auth.apiKey?.login !== undefined)
      return [{ id: family.id, kind: 'opencode', loginLabel: family.name, family }]
    return []
  })
}

// 与官方 dsh-llm-pi-ai config.ts 的 DEFAULT_* 对齐（包根未导出这些值；
// 升级 pi-ai 时对照上游 config.ts 复核一遍）。
const STREAM_IDLE_TIMEOUT_MS = 300_000
const MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_REQUEST_IMAGES = 50
const IMAGE_OFFLOAD_COUNT_QUANTUM = 10
const REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048
const REQUEST_IMAGE_MAX_BYTES = 1024 * 1024
// pi-ai 1.9 新增：聚合图片字节预算的固定除数，缺省 20。
const REQUEST_IMAGE_BUDGET_COUNT = 20
const LISTING_MAX_AGE_MS = 600_000
// 距到期不足 120 秒即刷新 access token；与智谱 PAT 的提前量一致。
const TOKEN_REFRESH_LEAD_MS = 120_000

interface ListingState {
  loadedAt: number
  models: readonly Model<Api>[]
  /** 暂用 pi-ai 内置目录时的原因；正常加载没有。 */
  degraded?: { code: ListingDegradedCode; detail: string | undefined }
}

function modelWireOf(model: Model<Api>): AccountModelWire {
  return {
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    input: [...model.input],
    levels: model.reasoning ? getSupportedThinkingLevels(model) : [],
  }
}

interface AccountEntry {
  key: string
  provider: AccountProvider
  envelope: AccountEnvelope
  listing?: ListingState
}

type RuntimeContext = Pick<
  Context,
  'credentials' | 'authorization' | 'llm' | 'on' | 'emit' | 'logger' | 'get'
>

export interface RuntimeOptions {
  ctx: RuntimeContext
  piAi: Pick<PiAiProvidersModule, 'builtinModels'>
  providers: AccountProvider[]
  /** 安装实例 UUID；需要安装身份的 OAuth 登录（如 ChatGPT）跨重启复用同一个值。 */
  deviceId: string
  /** models.dev 目录；镜像未就绪返回 null。 */
  modelsDev: () => ModelsDevCatalog | null
  /** 镜像最近一次失败的原因，目录不可用时随清单下发。 */
  modelsDevError?: () => string | undefined
  /** 起始界面语言：浏览器连上来上报之前的名字用它取，缺省 en。 */
  language?: UiLanguage
  /** 宿主 web 服务：提供时为每个国内智谱账号注册网页搜索 / 阅读 provider。 */
  web?: Context['web']
  fetch?: typeof fetch
  hiddenModels: HiddenModelsStore
}

interface PatEntry {
  accessToken: string
  pat?: ProjectAccessToken
}

interface TokenEntry {
  refreshToken: string
  accessToken: string
  expiresAt: number
}

function zcodeGrantOf(envelope: AccountEnvelope | undefined): ZcodeGrant | undefined {
  if (envelope?.kind !== 'zcode') return undefined
  const grant = envelope.credential as Partial<ZcodeGrant> | null
  if (
    grant === null ||
    typeof grant !== 'object' ||
    typeof grant.accessToken !== 'string' ||
    !grant.accessToken
  ) {
    return undefined
  }
  return {
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken,
    profile: grant.profile ?? { name: '' },
  }
}

function opencodeGrantOf(envelope: AccountEnvelope | undefined): OpenCodeGrant | undefined {
  if (envelope?.kind !== 'opencode') return undefined
  const grant = envelope.credential as Partial<OpenCodeGrant> | null
  if (
    grant === null ||
    typeof grant !== 'object' ||
    typeof grant.server !== 'string' ||
    grant.server === '' ||
    typeof grant.accessToken !== 'string' ||
    grant.accessToken === '' ||
    typeof grant.refreshToken !== 'string' ||
    grant.refreshToken === ''
  ) {
    return undefined
  }
  return {
    server: grant.server,
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken,
    expiresAt: typeof grant.expiresAt === 'number' ? grant.expiresAt : 0,
    accountID: typeof grant.accountID === 'string' ? grant.accountID : '',
    ...(typeof grant.email === 'string' ? { email: grant.email } : {}),
    ...(typeof grant.orgID === 'string' && grant.orgID.trim() !== '' ? { orgID: grant.orgID.trim() } : {}),
  }
}

/** 登录身份只有智谱与 OpenCode 账号有：zcode 信封是智谱用户名，opencode 信封是登录邮箱。 */
function profileNameOf(envelope: AccountEnvelope | undefined): string | undefined {
  if (envelope?.kind === 'zcode') {
    const name = (envelope.credential as Partial<ZcodeGrant> | null)?.profile?.name
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined
  }
  if (envelope?.kind === 'opencode') {
    const email = (envelope.credential as Partial<OpenCodeGrant> | null)?.email
    return typeof email === 'string' && email.trim() !== '' ? email.trim() : undefined
  }
  return undefined
}

async function* rejectOnAuthFailure(
  stream: AsyncIterable<StreamChunk>,
  provider: string,
  onRejected: (provider: string) => void,
): AsyncIterable<StreamChunk> {
  for await (const chunk of stream) {
    const reason = chunk.type === 'finish' ? chunk.reason : undefined
    if (reason?.kind === 'error' && reason.failure.code === 'AUTH') onRejected(provider)
    yield chunk
  }
}

/** 官方 PiAiAdapter 之上的账号适配：请求前确保清单已加载、鉴权失败作废缓存 PAT、listModels 过滤隐藏模型。 */
class AccountAdapter extends PiAiAdapter {
  constructor(
    options: PiAiAdapterOptions,
    private readonly hooks: {
      beforeRequest(provider: string): Promise<void>
      onAuthRejected(provider: string): void
      hiddenModels(provider: string): readonly string[]
    },
  ) {
    super(options)
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    await this.hooks.beforeRequest(provider)
    const models = await super.listModels(provider)
    const hidden = new Set(this.hooks.hiddenModels(provider))
    return hidden.size === 0 ? models : models.filter((model) => !hidden.has(model.id))
  }

  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    await this.hooks.beforeRequest(provider)
    return withHighestDefaultEffort(await super.resolveModel(provider, model, signal))
  }

  override async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    await this.hooks.beforeRequest(provider)
    const call = await super.prepareCall(provider, model, signal)
    return {
      model: call.model,
      stream: (options) => rejectOnAuthFailure(call.stream(options), provider, this.hooks.onAuthRejected),
    }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return rejectOnAuthFailure(super.stream(options), options.provider, this.hooks.onAuthRejected)
  }
}

export class AccountRuntime {
  private readonly ctx: RuntimeContext
  private readonly piAi: Pick<PiAiProvidersModule, 'builtinModels'>
  private readonly hiddenModels: HiddenModelsStore
  private readonly modelsDev: () => ModelsDevCatalog | null
  private readonly modelsDevError: () => string | undefined
  private readonly fetcher: typeof fetch
  private readonly deviceId: string
  private language: UiLanguage
  private readonly store: CredentialStore
  private readonly adapter: AccountAdapter
  private readonly webRegistry: ZhipuWebRegistry | undefined
  private providers: readonly AccountProvider[]
  private accounts = new Map<string, AccountEntry>()
  /** 已注册到 ctx.llm 的路由键；冲突未注册的账号留在 accounts 里但不进 profiles。 */
  private readonly held = new Set<string>()
  private readonly conflicts = new Map<string, string>()
  private readonly flows = new Map<string, () => void>()
  /** 登录开始前登记的目标：记录尚不存在时凭据存储的 modify 需要知道往哪个 Provider 写。 */
  private readonly targets = new Map<string, AccountProvider>()
  private readonly listingLoads = new Map<string, Promise<void>>()
  private readonly pats = new Map<string, PatEntry>()
  private readonly tokens = new Map<string, TokenEntry>()
  private readonly refreshing = new Map<string, Promise<string>>()
  /** 旧 OpenCode 记录没有工作区 id：唯一工作区时按当前 refresh token 记住，换票或重登即失效。 */
  private readonly opencodeOrgs = new Map<string, { refreshToken: string; orgID: string }>()
  private profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> = new Map()
  private registration?: AdapterRegistrationHandle
  private attempt?: { key: string; relay: AuthAttemptRelay }
  private authCollection: Models | undefined
  private syncTail: Promise<void> = Promise.resolve()
  private syncQueued = false

  constructor(options: RuntimeOptions) {
    this.ctx = options.ctx
    this.piAi = options.piAi
    this.hiddenModels = options.hiddenModels
    this.providers = options.providers
    this.deviceId = options.deviceId
    this.modelsDev = options.modelsDev
    this.modelsDevError = options.modelsDevError ?? (() => undefined)
    this.fetcher = options.fetch ?? fetch
    this.language = options.language ?? 'en'
    this.webRegistry =
      options.web === undefined
        ? undefined
        : new ZhipuWebRegistry(
            options.web,
            () => this.language,
            (key) => this.webToken(key),
            (message) => this.ctx.logger.warn(message),
          )
    this.store = accountCredentialStore(options.ctx, (key) => {
      const provider = this.targets.get(key) ?? this.accounts.get(key)?.provider
      return provider === undefined ? undefined : { kind: provider.kind, id: provider.id }
    })
    this.adapter = new AccountAdapter(
      {
        profiles: () => this.profiles,
        resolveApiKey: async (provider) => {
          const entry = this.accounts.get(provider)
          if (entry === undefined) return undefined
          if (entry.provider.kind === 'zcode') return this.projectToken(entry)
          return entry.provider.kind === 'opencode' ? this.accessToken(entry) : undefined
        },
        auth: { credentials: this.store, authContext: closedAuthContext },
        resolveAttachments: () => this.ctx.get('attachments'),
        resolveImageAccess: (attachments, ref) =>
          resolveImageAttachmentAccess(
            attachments,
            (hostPath) => this.ctx.get('fs')?.processPathFromHostPath(hostPath),
            ref,
          ),
        onReplayDegrade: ({ provider, model, reason }) => {
          this.ctx.logger.warn(
            `dsh-subscriptions: unusable replay state on assistant history for route "${provider}/${model}";` +
              ` sending that message as provider-neutral content (${reason})`,
          )
        },
        onThinkingOmitted: ({ provider, model, count }) => {
          this.ctx.logger.debug(
            `dsh-subscriptions: omitted stale thinking from ${count} assistant message(s) for route "${provider}/${model}"`,
          )
        },
      },
      {
        beforeRequest: (provider) => this.ensureListing(provider),
        // PAT / access token 仍在有效期内却被拒绝（已删除、已撤销）时作废缓存，下一次请求重新签发或刷新。
        // opencode 的占位条目（空 refreshToken）过不了有效期校验，等价于强制刷新。
        onAuthRejected: (provider) => {
          this.pats.delete(provider)
          this.tokens.set(provider, { refreshToken: '', accessToken: '', expiresAt: 0 })
        },
        hiddenModels: (provider) => this.effectiveHiddenModels(this.accounts.get(provider)),
      },
    )
  }

  directory(): AccountsDirectoryWire {
    const providers: AccountProviderWire[] = this.providers.map((provider) => {
      const usagePage = usagePageOf(provider.id)
      return {
        id: provider.id,
        kind: provider.kind,
        name: this.nameOf(provider),
        usage: isUsageFamily(provider.id),
        ...(usagePage === undefined ? {} : { usagePage }),
      }
    })
    const accounts: AccountWire[] = [...this.accounts.values()].map((entry) => {
      const hidden = this.effectiveHiddenModels(entry)
      return {
        key: entry.key,
        provider: entry.provider.id,
        displayName: this.displayNameOf(entry.key, entry.provider),
        suffix: this.accountSuffix(entry.key, entry.provider),
        error: this.conflicts.get(entry.key),
        models: entry.listing?.models.map(modelWireOf),
        degraded: entry.listing?.degraded,
        hiddenModels: [...hidden],
        hiddenRevision: this.hiddenModels.get(entry.key).revision,
      }
    })
    const attempt = this.attemptKey()
    const target = attempt === undefined ? undefined : this.accountOrTarget(attempt)
    return {
      runtime: { ok: true },
      providers,
      accounts,
      attempt:
        attempt === undefined || target === undefined
          ? null
          : {
              key: attempt,
              provider: target.id,
              name: this.displayNameOf(attempt, target),
            },
    }
  }

  /** 界面语言变化：注册表只在注册那一刻读显示名，已注册的路由换名后要重注册一遍。 */
  setLanguage(language: UiLanguage): void {
    if (language === this.language) return
    this.language = language
    // web provider 的标题也随界面语言：换名走注销重注册。
    this.reconcileWeb()
    if (this.held.size === 0) return
    this.commitProfiles([...this.held])
    this.registration?.replace([...this.held])
  }

  /** 从凭据记录重建账号集合；多次并发调用合并为「当前这次 + 至多一次补拉」。 */
  sync(): Promise<void> {
    this.syncQueued = true
    const run = async () => {
      while (this.syncQueued) {
        this.syncQueued = false
        try {
          await this.applyRecords()
        } catch (error) {
          this.ctx.logger.warn(`dsh-subscriptions: reading account records failed: ${errMsg(error)}`)
        }
      }
    }
    this.syncTail = this.syncTail.then(run, run)
    return this.syncTail
  }

  /** 其他适配器的路由集变化后，冲突的账号可能腾出了路由键。 */
  retryConflicts(): void {
    if (this.conflicts.size > 0) this.commitRoutes()
  }

  private async applyRecords() {
    const next = new Map<string, AccountEntry>()
    for (const record of await this.ctx.credentials.listRecords()) {
      if (credentialKeyScope(record.key) !== RECORD_SCOPE) continue
      const envelope = envelopeOf(await this.ctx.credentials.readRecord(record.key))
      const provider =
        envelope === undefined ? undefined : this.providers.find((item) => item.id === envelope.provider)
      if (envelope === undefined || provider === undefined) continue
      const key = credentialKeyId(record.key)
      const previous = this.accounts.get(key)
      next.set(key, {
        key,
        provider,
        envelope,
        ...(previous?.listing === undefined ? {} : { listing: previous.listing }),
      })
      this.ensureFlow(key, provider)
      this.targets.delete(key)
    }
    this.accounts = next
    this.authCollection = undefined
    for (const key of this.pats.keys()) if (!next.has(key)) this.pats.delete(key)
    for (const key of this.conflicts.keys()) if (!next.has(key)) this.conflicts.delete(key)
    this.commitRoutes()
    this.reconcileWeb()
  }

  /** 国内智谱账号 → web provider 对账目标；标题后缀与路由名同一套（登录用户名优先）。 */
  private reconcileWeb() {
    if (this.webRegistry === undefined) return
    const targets = [...this.accounts.values()]
      .filter((entry) => entry.provider.zcode?.family === 'bigmodel')
      .map((entry) => ({ key: entry.key, suffix: this.accountSuffix(entry.key, entry.provider) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    this.webRegistry.reconcile(targets)
  }

  /** 网页搜索 / 阅读的账号凭据：复用模型路由的 PAT 缓存与签发链，失败按 WebError 语义上抛。 */
  private async webToken(key: string): Promise<string> {
    try {
      const { pat } = await this.zhipuCredential(key)
      return pat
    } catch (error) {
      throw new WebError(`智谱账号「${key}」的凭据不可用：${errMsg(error)}`, 'WEB_PROVIDER_ERROR', {
        cause: error,
      })
    }
  }

  private commitRoutes() {
    let changed = false
    for (const key of this.accounts.keys()) {
      if (this.held.has(key)) continue
      // 先把候选并入 profiles 再注册：注册表在注册那一刻读取路由的显示名。
      this.commitProfiles([...this.held, key])
      try {
        if (this.registration === undefined)
          this.registration = this.ctx.llm.registerAdapter([key], this.adapter)
        else this.registration.replace([...this.held, key])
        this.held.add(key)
        this.conflicts.delete(key)
        void this.loadListing(key)
        changed = true
      } catch (error) {
        const reason =
          error instanceof LlmError && error.code === 'DUPLICATE_ADAPTER'
            ? '路由键已被其他适配器占用（如同名的手填 Provider），请先删除或改名'
            : errMsg(error)
        if (this.conflicts.get(key) !== reason) this.conflicts.set(key, reason)
        changed = true
      }
    }
    const retired = [...this.held].filter((key) => !this.accounts.has(key))
    if (retired.length > 0) {
      for (const key of retired) this.held.delete(key)
      this.registration?.replace([...this.held])
      changed = true
    }
    // profiles 是适配器快照的身份：没变化就不重建，免得每次令牌刷新都换一轮集合。
    if (changed) {
      this.commitProfiles([...this.held])
      return
    }
    // 重新登录可能换了账号：路由名跟着变，已注册的路由要换名重注册。
    if (this.routesRenamed()) {
      this.commitProfiles([...this.held])
      this.registration?.replace([...this.held])
    }
  }

  private routesRenamed(): boolean {
    return [...this.held].some((key) => {
      const entry = this.accounts.get(key)
      return (
        entry !== undefined &&
        this.profiles.get(key)?.displayName !== this.displayNameOf(entry.key, entry.provider)
      )
    })
  }

  private commitProfiles(keys: readonly string[]) {
    this.profiles = new Map(
      keys.flatMap((key) => {
        const entry = this.accounts.get(key)
        return entry === undefined ? [] : [[key, this.profileOf(entry)] as const]
      }),
    )
  }

  private profileOf(entry: AccountEntry): ResolvedPiAiProviderProfile {
    const { key, provider } = entry
    const displayName = this.displayNameOf(key, provider)
    // 集合按 provider 字段匹配模型，路由键替换掉内置目录的 Provider id。
    const models = (entry.listing?.models ?? provider.family.getModels()).map((model) => ({
      ...model,
      provider: key,
    }))
    const family = provider.family
    const piProvider: Provider = { ...family, id: key, name: displayName, getModels: () => models }
    // pi-ai 的 OpenAI Responses 实现以 model.provider === "openai" 判断 ChatGPT 订阅令牌；
    // 第二个及以后的账号路由键是 openai-2…，交给协议实现前还原内置 Provider id 与端点。
    const subscriptionProvider: Provider =
      provider.id === 'openai'
        ? {
            ...piProvider,
            stream: (model, context, options) =>
              family.stream(
                { ...model, provider: family.id, baseUrl: family.baseUrl ?? model.baseUrl },
                context,
                options,
              ),
            streamSimple: (model, context, options) =>
              family.streamSimple(
                { ...model, provider: family.id, baseUrl: family.baseUrl ?? model.baseUrl },
                context,
                options,
              ),
          }
        : piProvider
    return {
      provider: key,
      displayName,
      streamIdleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
      maxRequestImageBytes: MAX_REQUEST_IMAGE_BYTES,
      maxRequestImages: MAX_REQUEST_IMAGES,
      imageOffloadCountQuantum: IMAGE_OFFLOAD_COUNT_QUANTUM,
      requestImagePixelBudget: REQUEST_IMAGE_PIXEL_BUDGET,
      // pi-ai 1.9 的 resolved 形状：requestImageMaxBytes 移出（内部映射为
      // maxImageBytes 的单图硬上限），新增必填 requestImageBudgetCount。
      maxImageBytes: REQUEST_IMAGE_MAX_BYTES,
      requestImageBudgetCount: REQUEST_IMAGE_BUDGET_COUNT,
      retryPolicy: resolveRetryPolicy(undefined, `dsh-subscriptions: provider "${key}" retryPolicy`),
      // 无档位请求的默认推理档（pi-ai 把无 effort 当 off）：智谱账号取全系共同最高档；
      // oauth 账号模型异族，档位默认只在 adapter 出口按模型改写，不设 provider 级值。
      ...(provider.kind === 'zcode'
        ? { reasoning: commonTopLevelOf(models) as ResolvedPiAiProviderProfile['reasoning'] }
        : {}),
      modelErrors: new Map(),
      configuredMaxTokens: new Map(),
      piProvider: subscriptionProvider,
    }
  }

  private ensureListing(key: string): Promise<void> {
    const entry = this.accounts.get(key)
    if (entry?.listing === undefined) return this.loadListing(key)
    if (Date.now() - entry.listing.loadedAt > LISTING_MAX_AGE_MS) void this.loadListing(key)
    return Promise.resolve()
  }

  private effectiveHiddenModels(entry: AccountEntry | undefined): readonly string[] {
    const listing = entry?.listing
    if (entry === undefined || listing === undefined) return []
    const listed = new Set(listing.models.map((model) => model.id))
    return this.hiddenModels.get(entry.key).models.filter((model) => listed.has(model))
  }

  /** 只清理正常清单中的失效 id；降级兜底不代表模型已下架，保留原偏好。 */
  private async pruneHiddenModels(key: string, models: readonly Model<Api>[]): Promise<void> {
    const listed = new Set(models.map((model) => model.id))
    for (;;) {
      const current = this.hiddenModels.get(key)
      const kept = current.models.filter((model) => listed.has(model))
      if (kept.length === current.models.length) return
      try {
        await this.hiddenModels.set(key, kept, current.revision)
        return
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) continue
        throw error
      }
    }
  }

  /** models.dev 快照变化后重建已注册账号的清单；等在途的加载结束再重跑，免得并入旧快照的结果。 */
  reloadListings(): Promise<void> {
    return Promise.all(
      [...this.held].map(async (key) => {
        await this.listingLoads.get(key)
        await this.loadListing(key)
      }),
    ).then(() => undefined)
  }

  refreshListing(key: string): Promise<void> {
    if (!this.accounts.has(key)) return Promise.reject(new HttpError(404, `账号「${key}」不存在`))
    return this.loadListing(key)
  }

  /** 用该账号完整的隐藏集合替换当前选择；只改变模型目录的可见性，不影响解析与请求。 */
  async setHiddenModels(key: string, models: readonly string[], expectedRevision: number): Promise<number> {
    const entry = this.accounts.get(key)
    if (entry === undefined) throw new HttpError(404, `账号「${key}」不存在`)
    if (new Set(models).size !== models.length) throw new HttpError(400, '隐藏模型列表不能包含重复项')
    const listed = new Set((entry.listing?.models ?? []).map((model) => model.id))
    for (const model of models) {
      if (!listed.has(model)) {
        throw new HttpError(400, `模型「${model}」不在账号「${key}」的当前模型清单中`)
      }
    }
    const revision = await this.hiddenModels.set(key, models, expectedRevision)
    this.ctx.emit('llm/models-updated', key)
    return revision
  }

  private loadListing(key: string): Promise<void> {
    const inflight = this.listingLoads.get(key)
    if (inflight !== undefined) return inflight
    const entry = this.accounts.get(key)
    if (entry === undefined) return Promise.resolve()
    const task = this.buildListing(entry)
      .then(async (listing) => {
        // 加载期间 sync 会重建条目：结果落到完成时的当前条目，账号已退出则丢弃。
        const current = this.accounts.get(key)
        if (current === undefined) return
        current.listing = listing
        if (listing.degraded === undefined) {
          try {
            await this.pruneHiddenModels(key, listing.models)
          } catch (error) {
            this.ctx.logger.warn(
              `dsh-subscriptions: pruning hidden models for "${key}" failed: ${errMsg(error)}`,
            )
          }
        }
        this.commitProfiles([...this.held])
        this.ctx.emit('llm/models-updated', key)
      })
      .catch((error: unknown) => {
        this.ctx.logger.warn(`dsh-subscriptions: loading model listing for "${key}" failed: ${errMsg(error)}`)
      })
      .finally(() => {
        this.listingLoads.delete(key)
      })
    this.listingLoads.set(key, task)
    return task
  }

  private async buildListing(entry: AccountEntry): Promise<ListingState> {
    const { key, provider } = entry
    const base = provider.family.getModels()
    const loadedAt = Date.now()
    const listed = modelsDevModels(this.modelsDev(), provider.id)
    const endpointIds = await this.modelsEndpointIds(entry)
    // pi-ai 内置目录兜底时，模型列表接口取到的 id 仍约束成员；对不上（过滤后为空）则不过滤。
    const fallbackModels = () => {
      if (endpointIds === undefined || endpointIds.size === 0) return base
      const filtered = base.filter((model) => endpointIds.has(model.id))
      return filtered.length > 0 ? filtered : base
    }
    if (listed === undefined || listed.length === 0) {
      // models.dev 没有该 Provider 的数据或暂时不可用：pi-ai 内置目录兜底，接口取到的 id 仍约束成员。
      return {
        loadedAt,
        models: fallbackModels(),
        degraded: {
          code: listed === undefined ? 'catalog_unavailable' : 'catalog_empty',
          detail: this.modelsDevError(),
        },
      }
    }
    let result = buildAccountModels(base, listed, endpointIds)
    // 接口 id 与目录对不上（过滤后为空）时回退到不过滤的目录成员，避免账号凭空没有模型。
    if (result.models.length === 0 && endpointIds !== undefined)
      result = buildAccountModels(base, listed, undefined)
    if (result.skipped.length > 0) {
      this.ctx.logger.warn(
        `dsh-subscriptions: models on "${key}" without a protocol template are skipped: ${result.skipped.join(', ')}`,
      )
    }
    if (result.models.length === 0) {
      return { loadedAt, models: fallbackModels(), degraded: { code: 'catalog_empty', detail: undefined } }
    }
    return { loadedAt, models: result.models }
  }

  /** 有模型列表接口的 Provider 用账号凭据取支持的模型 id；失败只是无法确定成员，回退到目录。 */
  private async modelsEndpointIds(entry: AccountEntry): Promise<ReadonlySet<string> | undefined> {
    const { family } = entry.provider
    if (!hasModelsEndpoint(entry.provider.id)) return undefined
    try {
      // OpenCode Go 的模型列表接口与模型请求不同源，走显式覆盖表。
      const baseUrl = MODELS_ENDPOINT_BASE_URL[entry.provider.id] ?? family.baseUrl
      if (baseUrl === undefined || baseUrl === '') return undefined
      return await fetchSupportedModelIds(baseUrl, await this.authOf(entry), {
        headers: family.getModels()[0]?.headers,
        fetch: this.fetcher,
      })
    } catch (error) {
      this.ctx.logger.warn(
        `dsh-subscriptions: model list for "${entry.key}" could not be fetched; falling back: ${errMsg(error)}`,
      )
      return undefined
    }
  }

  /** 账号的请求鉴权：oauth 账号经 pi-ai 解析（过期令牌在存储锁内刷新），zcode 是 PAT，opencode 是 access token。 */
  private async authOf(entry: AccountEntry): Promise<ModelAuth> {
    if (entry.provider.kind === 'zcode') return { apiKey: await this.projectToken(entry) }
    if (entry.provider.kind === 'opencode') return { apiKey: await this.accessToken(entry) }
    this.authCollection ??= this.oauthCollection()
    const result = await this.authCollection.getAuth(entry.key)
    if (result === undefined) {
      throw new LlmError(
        `dsh-subscriptions: account "${entry.key}" has no usable credential`,
        'MISSING_CREDENTIAL',
      )
    }
    return result.auth
  }

  private oauthCollection(): Models {
    const collection = this.piAi.builtinModels({ credentials: this.store, authContext: closedAuthContext })
    collection.clearProviders()
    for (const entry of this.accounts.values()) {
      if (entry.provider.kind !== 'oauth') continue
      const { piProvider } = this.profileOf(entry)
      if (piProvider !== undefined) collection.setProvider(piProvider)
    }
    return collection
  }

  private async projectToken(entry: AccountEntry): Promise<string> {
    const grant = zcodeGrantOf(entry.envelope)
    const zcode = entry.provider.zcode
    if (grant === undefined || zcode === undefined) {
      throw new LlmError(`dsh-subscriptions: account "${entry.key}" is not signed in`, 'MISSING_CREDENTIAL')
    }
    const cached = this.pats.get(entry.key)
    if (
      cached?.accessToken === grant.accessToken &&
      cached.pat !== undefined &&
      Date.now() < cached.pat.expiresAt - PAT_REFRESH_LEAD_MS
    ) {
      return cached.pat.token
    }
    try {
      const pat = await issueProjectToken({
        family: zcode.family,
        loginToken: grant.accessToken,
        ...(cached?.accessToken === grant.accessToken ? { location: cached.pat } : {}),
        fetch: this.fetcher,
      })
      this.pats.set(entry.key, { accessToken: grant.accessToken, pat })
      return pat.token
    } catch (error) {
      throw new LlmError(errMsg(error), 'MISSING_CREDENTIAL', { cause: error })
    }
  }

  /**
   * OpenCode 账号的 access token：临期用 refresh token 续期，换得的令牌写回凭据记录，
   * 重启后仍可用；refresh 已失效（invalid_grant）时按缺凭据报错，等用户重新登录。
   */
  private accessToken(entry: AccountEntry): Promise<string> {
    const inflight = this.refreshing.get(entry.key)
    if (inflight !== undefined) return inflight
    const task = this.refreshOrReuseToken(entry).finally(() => {
      if (this.refreshing.get(entry.key) === task) this.refreshing.delete(entry.key)
    })
    this.refreshing.set(entry.key, task)
    return task
  }

  /** 并发调用已在 accessToken 合并为一次刷新：refresh token 可能轮换，不能并发换新。 */
  private async refreshOrReuseToken(entry: AccountEntry): Promise<string> {
    const grant = opencodeGrantOf(entry.envelope)
    if (grant === undefined) {
      throw new LlmError(`dsh-subscriptions: account "${entry.key}" is not signed in`, 'MISSING_CREDENTIAL')
    }
    const cached = this.tokens.get(entry.key)
    const valid = (token: { refreshToken: string; expiresAt: number }): boolean =>
      token.refreshToken === grant.refreshToken && Date.now() < token.expiresAt - TOKEN_REFRESH_LEAD_MS
    // 缓存缺失时信任凭据里的令牌（重启后的首个请求不必白白刷新）；临期、被拒（占位条目）、重登换人的走刷新。
    if (cached !== undefined ? valid(cached) : valid(grant)) return cached?.accessToken ?? grant.accessToken
    try {
      const refreshed = await refreshConsoleToken({
        server: grant.server,
        refreshToken: grant.refreshToken,
        fetch: this.fetcher,
      })
      this.tokens.set(entry.key, {
        refreshToken: refreshed.refreshToken,
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
      })
      // 写回的同时桥接内存条目：record-updated 的 sync 尚未跑到时，下一个请求也能命中新缓存，
      // 不会拿旧信封再刷新一轮（refresh token 可能轮换，二次刷新会被判 invalid_grant）。
      entry.envelope = {
        v: 1,
        kind: 'opencode',
        provider: entry.provider.id,
        credential: { ...grant, ...refreshed },
      }
      // 账号已退出（记录消失或换人）时不写回：旧登录态不得复话。
      await this.ctx.credentials.modifyRecord(recordKeyFor(entry.key), async (current) => {
        const envelope = envelopeOf(current)
        const currentGrant = opencodeGrantOf(envelope)
        if (envelope === undefined || envelope.kind !== 'opencode' || currentGrant === undefined)
          return undefined
        return {
          kind: 'grant',
          payload: {
            v: 1,
            kind: 'opencode',
            provider: envelope.provider,
            credential: {
              ...currentGrant,
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken,
              expiresAt: refreshed.expiresAt,
              ...(refreshed.orgID === undefined ? {} : { orgID: refreshed.orgID }),
            },
          },
        }
      })
      return refreshed.accessToken
    } catch (error) {
      throw new LlmError(errMsg(error), 'MISSING_CREDENTIAL', { cause: error })
    }
  }

  private providerOf(providerId: string): AccountProvider {
    const provider = this.providers.find((item) => item.id === providerId)
    if (provider === undefined) throw new HttpError(404, `Provider「${providerId}」不支持账号登录`)
    return provider
  }

  private nameOf(provider: AccountProvider): string {
    return providerNameOf(provider.id, this.language) ?? provider.family.name
  }

  /** 模型选择器、账号行与登录弹窗共用的路由名：Provider 名，多账号时带后缀。 */
  private displayNameOf(key: string, provider: AccountProvider): string {
    return routeDisplayName(this.nameOf(provider), this.accountSuffix(key, provider))
  }

  /** 路由名括号里的后缀：登录用户名优先，没有的用路由键去掉 Provider 前缀的部分。 */
  private accountSuffix(key: string, provider: AccountProvider): string | undefined {
    return profileNameOf(this.accounts.get(key)?.envelope) ?? suffixOf(key, provider.id)
  }

  /** 进行中登录的目标：已有账号取账号，新账号取登录开始前登记的目标。 */
  private accountOrTarget(key: string): AccountProvider | undefined {
    return this.accounts.get(key)?.provider ?? this.targets.get(key)
  }

  /** 为新账号选定路由键并立即开始登录；登录成功后记录出现，下一次 sync 即成为账号。 */
  startAccount(providerId: string): string {
    const provider = this.providerOf(providerId)
    // 其他适配器占用的路由键也要避开：撞上会被注册表判为 DUPLICATE_ADAPTER。
    const key = nextRouteKey(
      providerId,
      new Set([...this.accounts.keys(), ...this.ctx.llm.listProviders().map((row) => row.id)]),
    )
    this.targets.set(key, provider)
    this.ensureFlow(key, provider)
    try {
      this.begin(key)
    } catch (error) {
      this.releaseTarget(key)
      throw error
    }
    return key
  }

  signIn(key: string): void {
    const entry = this.accounts.get(key)
    if (entry === undefined) throw new HttpError(404, `账号「${key}」不存在`)
    this.ensureFlow(key, entry.provider)
    this.begin(key)
  }

  private ensureFlow(key: string, provider: AccountProvider) {
    if (this.flows.has(key)) return
    this.flows.set(
      key,
      this.ctx.authorization.registerFlow({
        key: recordKeyFor(key),
        label: provider.family.name,
        methods: [{ id: provider.kind, label: provider.loginLabel }],
        run: (session) => this.runLogin(key, provider, session),
      }),
    )
  }

  private async runLogin(
    key: string,
    provider: AccountProvider,
    session: AuthorizationSession,
  ): Promise<void> {
    if (provider.kind === 'zcode' && provider.zcode !== undefined) {
      const grant = await zcodeLogin({
        provider: provider.zcode.loginProvider,
        signal: session.signal,
        notify: (notice) => session.notify(notice),
        fetch: this.fetcher,
      })
      const payload: AccountEnvelope = { v: 1, kind: 'zcode', provider: provider.id, credential: grant }
      await session.commit({ kind: 'grant', payload })
      return
    }
    if (provider.kind === 'opencode') {
      const grant = await consoleLogin({
        signal: session.signal,
        notify: (notice) => session.notify(notice),
        fetch: this.fetcher,
      })
      // 登录即播种缓存：登录后的首个请求直接用新令牌，不必立刻刷新一轮。
      this.tokens.set(key, {
        refreshToken: grant.refreshToken,
        accessToken: grant.accessToken,
        expiresAt: grant.expiresAt,
      })
      const payload: AccountEnvelope = { v: 1, kind: 'opencode', provider: provider.id, credential: grant }
      await session.commit({ kind: 'grant', payload })
      return
    }
    // 只装被登录 Provider 的独立集合：登录不服务请求，凭据经共享存储落盘。
    const collection = this.piAi.builtinModels({ credentials: this.store, authContext: closedAuthContext })
    collection.clearProviders()
    collection.setProvider({ ...provider.family, id: key })
    await collection.login(
      key,
      'oauth',
      {
        signal: session.signal,
        notify: (event) => notifyPiAiEvent(event, session),
        prompt: (prompt) => session.prompt(restatePiAiPrompt(prompt)),
      },
      {
        getDeviceId: () => this.deviceId,
        agentName: 'DeepSeek Harness',
      },
    )
  }

  // begin 的尝试直到结束才确定结果（用户需在浏览器完成授权），先返回再由事件流接管；
  // 预检已覆盖「已有登录进行中」，异步失败以 outcome 事件抵达面板。
  private begin(key: string) {
    if (this.attempt?.relay.running) throw new HttpError(409, '已有登录进行中；请先完成或取消')
    if (this.ctx.authorization.describe(recordKeyFor(key))?.inFlight) {
      throw new HttpError(409, '该账号的登录已在其他入口进行中')
    }
    const relay = new AuthAttemptRelay()
    this.attempt = { key, relay }
    void this.ctx.authorization
      .begin({ key: recordKeyFor(key), interaction: relay })
      .then(
        (outcome) => relay.settle(outcome.status),
        (error: unknown) => relay.settle('failed', errMsg(error)),
      )
      .then(() => this.releaseTarget(key))
  }

  /** 没留下记录的尝试（取消 / 失败）释放它预订的路由键与登录流程；记录出现后 sync 会重新登记。 */
  private releaseTarget(key: string) {
    if (this.accounts.has(key)) return
    this.targets.delete(key)
    this.flows.get(key)?.()
    this.flows.delete(key)
  }

  attemptKey(): string | undefined {
    return this.attempt?.relay.running ? this.attempt.key : undefined
  }

  eventsAfter(after: number): { events: readonly AuthSequencedEvent[]; running: boolean } {
    return this.attempt?.relay.eventsAfter(after) ?? { events: [], running: false }
  }

  /** 应答挂起的登录问题；没有挂起的问题时返回 false（调用方给显式 409）。 */
  answer(answer: { value: string } | { declined: true }): boolean {
    const relay = this.attempt?.relay
    if (relay === undefined) return false
    return 'declined' in answer ? relay.decline() : relay.answer(answer.value)
  }

  cancel() {
    const key = this.attemptKey()
    if (key !== undefined) this.ctx.authorization.cancel(recordKeyFor(key))
  }

  async signOut(key: string): Promise<void> {
    if (this.attemptKey() === key || this.ctx.authorization.describe(recordKeyFor(key))?.inFlight) {
      throw new HttpError(409, '该账号的登录正在进行中；请先完成或取消')
    }
    if (!this.accounts.has(key)) throw new HttpError(404, `账号「${key}」不存在`)
    await this.ctx.credentials.deleteRecord(recordKeyFor(key))
    // 记录事件也会触发 sync；这里同步等待，调用方返回时路由已释放。
    await this.sync()
  }

  /** 用量等旁路读取账号凭据；只留在 host half，绝不下发 client。 */
  envelopeOf(key: string): AccountEnvelope | undefined {
    return this.accounts.get(key)?.envelope
  }

  /** 智谱账号的 PAT 与登录态，供用量接口使用。 */
  async zhipuCredential(key: string): Promise<{ family: ZhipuFamily; pat: string; loginToken: string }> {
    const entry = this.accounts.get(key)
    const grant = zcodeGrantOf(entry?.envelope)
    if (entry === undefined || entry.provider.zcode === undefined || grant === undefined) {
      throw new LlmError(`dsh-subscriptions: account "${key}" is not a Zhipu account`, 'MISSING_CREDENTIAL')
    }
    return {
      family: entry.provider.zcode.family,
      pat: await this.projectToken(entry),
      loginToken: grant.accessToken,
    }
  }

  /**
   * OpenCode Go 用量查询所需的有效登录令牌与工作区 id。令牌走模型请求同一续期链，
   * 401 时由调用方传 refresh=true 强制换票；旧记录缺 orgID 时只在唯一工作区下补出，
   * 多工作区不猜归属。
   */
  async opencodeUsageCredential(
    key: string,
    refresh = false,
  ): Promise<{ accessToken: string; orgID: string | undefined }> {
    const entry = this.accounts.get(key)
    if (
      entry === undefined ||
      entry.provider.kind !== 'opencode' ||
      opencodeGrantOf(entry.envelope) === undefined
    ) {
      throw new LlmError(
        `dsh-subscriptions: account "${key}" is not an OpenCode account`,
        'MISSING_CREDENTIAL',
      )
    }
    // 与 onAuthRejected 相同：空 refreshToken 的占位条目过不了有效期校验，强制走刷新。
    if (refresh) this.tokens.set(key, { refreshToken: '', accessToken: '', expiresAt: 0 })
    const accessToken = await this.accessToken(entry)
    const grant = opencodeGrantOf(entry.envelope)
    if (grant === undefined) {
      throw new LlmError(`dsh-subscriptions: account "${key}" is not signed in`, 'MISSING_CREDENTIAL')
    }
    if (grant.orgID !== undefined) return { accessToken, orgID: grant.orgID }
    const remembered = this.opencodeOrgs.get(key)
    if (remembered?.refreshToken === grant.refreshToken) return { accessToken, orgID: remembered.orgID }
    let ids: string[]
    try {
      ids = await consoleOrgIDs({
        server: grant.server,
        accessToken,
        fetch: this.fetcher,
      })
    } catch (error) {
      throw new LlmError(`读取 OpenCode 工作区失败：${errMsg(error)}`, 'MISSING_CREDENTIAL', {
        cause: error,
      })
    }
    if (ids.length !== 1) return { accessToken, orgID: undefined }
    const orgID = ids[0]!
    this.opencodeOrgs.set(key, { refreshToken: grant.refreshToken, orgID })
    return { accessToken, orgID }
  }

  async dispose(): Promise<void> {
    this.cancel()
    for (const dispose of this.flows.values()) dispose()
    this.flows.clear()
    this.webRegistry?.dispose()
    this.registration?.()
    try {
      await this.hiddenModels.close()
    } catch (error) {
      this.ctx.logger.warn(`dsh-subscriptions: closing hidden models failed: ${errMsg(error)}`)
    }
  }
}
