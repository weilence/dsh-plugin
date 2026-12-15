import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import type { Api, Model, ModelAuth, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { ModelsDevCatalog, ModelsDevModel } from '../catalog/types'

/** 账号 Provider 在 models.dev 里的目录；未收录的 Provider（openai-codex、radius）由 pi-ai 内置目录兜底。 */
const MODELS_DEV_PROVIDER: Record<string, string> = {
  'zai-coding-cn': 'zhipuai-coding-plan',
  zai: 'zai-coding-plan',
  'github-copilot': 'github-copilot',
  anthropic: 'anthropic',
  openai: 'openai',
  meta: 'meta',
  'kimi-coding': 'kimi-code-plan-cn',
  openrouter: 'openrouter',
  xai: 'xai',
  'opencode-go': 'opencode-go',
}

/** 有模型列表接口的 Provider：接口返回的 id 列表决定该账号支持哪些模型，模型信息再去 models.dev 查。 */
const MODELS_ENDPOINT_PROVIDERS = new Set([
  'zai-coding-cn',
  'zai',
  'openrouter',
  'xai',
  'github-copilot',
  'opencode-go',
])

/** 模型列表接口与模型请求不同源的 Provider：列表请求发这里（缺省用 pi-ai Provider 的 baseUrl）。 */
export const MODELS_ENDPOINT_BASE_URL: Record<string, string> = {
  // OpenCode Go 的模型请求在 /inference/go/*，模型清单在公开的 /inference/v1。
  'opencode-go': 'https://opencode.ai/inference/v1',
}

const LISTING_TIMEOUT_MS = 8_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/** pi-ai 的全部推理档位（`MODEL_THINKING_LEVELS` 没有从包入口导出，按类型校验）。 */
const THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly (keyof ThinkingLevelMap)[]

type Json = Record<string, unknown>

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

async function readJson(response: Response, url: string): Promise<unknown> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error(`${url} answered ${response.status}`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error(`${url} answered without a body`)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES)
        throw new Error(`${url} answered with more than ${MAX_RESPONSE_BYTES} bytes`)
      chunks.push(value)
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
  } catch {
    throw new Error(`${url} did not answer with JSON`)
  }
}

export function modelsDevProviderId(providerId: string): string | undefined {
  return MODELS_DEV_PROVIDER[providerId]
}

export function hasModelsEndpoint(providerId: string): boolean {
  return MODELS_ENDPOINT_PROVIDERS.has(providerId)
}

/** models.dev 里能当对话模型用的条目：文本输出、未标记 deprecated；embedding / image / video 等类型显式排除。 */
function isChatModel(model: ModelsDevModel): boolean {
  return (
    (model.type === undefined || model.type === 'chat') &&
    model.status !== 'deprecated' &&
    model.modalities.output.length === 1 &&
    model.modalities.output[0] === 'text'
  )
}

/** models.dev 目录里该 Provider 的对话模型；目录未就绪或 Provider 未收录返回 undefined。 */
export function modelsDevModels(
  catalog: ModelsDevCatalog | null,
  providerId: string,
): readonly ModelsDevModel[] | undefined {
  const target = modelsDevProviderId(providerId)
  if (catalog === null || target === undefined) return undefined
  const provider = catalog.providerById.get(target)
  if (provider === undefined) return []
  return provider.models.filter(isChatModel).map((model) => {
    const npm = model.protocol?.npm ?? provider.npm
    const api = model.protocol?.api ?? provider.api
    if (npm === model.protocol?.npm && api === model.protocol?.api) return model
    return {
      ...model,
      ...(npm === undefined && api === undefined
        ? {}
        : { protocol: { ...(npm === undefined ? {} : { npm }), ...(api === undefined ? {} : { api }) } }),
    }
  })
}

/** 用账号的有效凭据请求 Provider 的模型列表接口，取模型 id 集合；任何失败都抛出，由调用方回退到目录。 */
export async function fetchSupportedModelIds(
  baseUrl: string,
  auth: ModelAuth,
  options: { headers?: Record<string, string>; fetch?: typeof fetch } = {},
): Promise<ReadonlySet<string>> {
  const url = `${baseUrl.replace(/\/+$/, '')}/models`
  const headers = new Headers()
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value !== null) headers.set(name, value)
  }
  if (auth.apiKey !== undefined) headers.set('authorization', `Bearer ${auth.apiKey}`)
  headers.set('accept', 'application/json')
  for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)
  // Copilot 一类的端点要求请求带客户端标识头，与模型请求用同一组。
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value)
  const response = await (options.fetch ?? fetch)(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(LISTING_TIMEOUT_MS),
    redirect: 'error',
  })
  const data = object(await readJson(response, url))?.data
  if (!Array.isArray(data)) throw new Error('模型列表响应缺少 data 数组')
  return new Set(data.flatMap((raw) => text(object(raw)?.id) ?? []))
}

function tokensOf(id: string): string[] {
  return id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** 同族相近度：逐位相同的前缀 token 数优先，其次是共有的 token 数。 */
function familyScore(candidate: readonly string[], id: readonly string[]): readonly [number, number] {
  let leading = 0
  while (leading < candidate.length && leading < id.length && candidate[leading] === id[leading]) {
    leading += 1
  }
  const pool = new Map<string, number>()
  for (const token of candidate) pool.set(token, (pool.get(token) ?? 0) + 1)
  let shared = 0
  for (const token of id) {
    const count = pool.get(token)
    if (count === undefined) continue
    shared += 1
    if (count === 1) pool.delete(token)
    else pool.set(token, count - 1)
  }
  return [leading, shared]
}

/** 以目录里最同族的模型为协议模板；首个 token 就不同的无从判断协议。并列取目录里靠后的（较新）。 */
function templateFor(base: readonly Model<Api>[], id: string): Model<Api> | undefined {
  const tokens = tokensOf(id)
  let best: Model<Api> | undefined
  let bestScore: readonly [number, number] = [0, 0]
  for (const model of base) {
    const score = familyScore(tokensOf(model.id), tokens)
    if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] >= bestScore[1])) {
      best = model
      bestScore = score
    }
  }
  return bestScore[0] === 0 ? undefined : best
}

/**
 * models.dev 的 effort 值按 pi-ai 的约定写成档位表：支持的档位映射到同名线上值
 * （off 对应 none），其余显式 null。没有档位（toggle / budget_tokens）或模板协议不承载
 * reasoning_effort 的按开关处理，不编档位表。
 */
function thinkingLevelMapOf(model: ModelsDevModel, template: Model<Api>): ThinkingLevelMap | undefined {
  const effort = model.reasoningOptions.find((option) => option.type === 'effort')
  if (!model.reasoning || effort === undefined) return undefined
  const compat = template.compat as { supportsReasoningEffort?: boolean } | undefined
  if (compat?.supportsReasoningEffort === false) return undefined
  const values = new Set(effort.values)
  const map: ThinkingLevelMap = {}
  for (const level of THINKING_LEVELS) {
    map[level] =
      level === 'off'
        ? values.has('none')
          ? 'none'
          : values.has('off')
            ? 'off'
            : null
        : values.has(level)
          ? level
          : null
  }
  return map
}

/** models.dev 的协议包 npm 到 pi-ai 协议族的对应；未知包名由 pi-ai 模板决定协议族。 */
const NPM_API: Record<string, Api> = {
  '@ai-sdk/anthropic': 'anthropic-messages',
  '@ai-sdk/google': 'google-generative-ai',
  '@ai-sdk/openai': 'openai-responses',
  '@ai-sdk/xai': 'openai-responses',
  '@ai-sdk/openai-compatible': 'openai-completions',
}

function apiOfNpm(npm: string | undefined): Api | undefined {
  return npm === undefined ? undefined : NPM_API[npm]
}

function catalogBaseUrl(url: string | undefined, api: Api): string | undefined {
  if (url === undefined || url === '') return undefined
  const trimmed = url.replace(/\/+$/, '')
  // pi-ai 的 anthropic-messages 端点自己拼接 /v1/messages，models.dev 的 api 地址带 /v1。
  return api === 'anthropic-messages' ? trimmed.replace(/\/v1$/, '') : trimmed
}

/** 选协议模板：优先与 models.dev 协议族同族的 pi-ai 模型，其次同 id 或同族模型；pi-ai 是协议实现的兜底。 */
function catalogTemplate(
  base: readonly Model<Api>[],
  item: ModelsDevModel,
  devApi: Api | undefined,
): { template: Model<Api>; exact: boolean } | undefined {
  if (devApi !== undefined) {
    const exact = base.find((model) => model.id === item.id && model.api === devApi)
    if (exact !== undefined) return { template: exact, exact: true }
    const sameApi = base.filter((model) => model.api === devApi)
    const template = templateFor(sameApi, item.id) ?? sameApi[0]
    if (template !== undefined) return { template, exact: false }
  }
  const exact = base.find((model) => model.id === item.id)
  if (exact !== undefined) return { template: exact, exact: true }
  const template = templateFor(base, item.id)
  return template === undefined ? undefined : { template, exact: false }
}

/**
 * 模型的协议族、端点与档位取 models.dev，协议实现参数由 pi-ai 模板提供；同 id 同协议族的模板保留
 * 模型专属的缓存 / 采样参数与成本，合成模板不外推这些能力并按订阅成本记 0。
 */
function fromCatalog(
  template: Model<Api>,
  model: ModelsDevModel,
  exact: boolean,
  api: Api,
  baseUrl: string,
): Model<Api> {
  const levels = thinkingLevelMapOf(model, template)
  const {
    id,
    name,
    reasoning,
    input,
    contextWindow,
    maxTokens,
    cost,
    thinkingLevelMap,
    promptCache,
    samplingParams,
    samplingParamsByThinkingLevel,
    api: templateApi,
    baseUrl: templateBaseUrl,
    ...protocol
  } = template
  const catalogInput: Model<Api>['input'] = model.modalities.input.includes('image')
    ? ['text', 'image']
    : ['text']
  const built = {
    ...protocol,
    api,
    baseUrl,
    id: model.id,
    name: model.name,
    reasoning: model.reasoning,
    ...(levels === undefined ? {} : { thinkingLevelMap: levels }),
    input: catalogInput,
    contextWindow: model.limit.context ?? contextWindow,
    maxTokens: model.limit.output ?? maxTokens,
  }
  if (!exact) {
    return {
      ...built,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }
  }
  return {
    ...built,
    cost,
    ...(promptCache === undefined ? {} : { promptCache }),
    ...(samplingParams === undefined ? {} : { samplingParams }),
    ...(samplingParamsByThinkingLevel === undefined ? {} : { samplingParamsByThinkingLevel }),
  }
}

export interface AccountModels {
  models: Model<Api>[]
  /** 找不到协议实现模板（无法判定协议）而跳过的模型 id。 */
  skipped: string[]
}

/**
 * 账号清单 = models.dev 的对话模型（有模型列表接口时按接口 id 约束成员）。每条模型信息取 models.dev；
 * 协议族、端点与推理档位也取 models.dev（缺省项才回退 pi-ai）；pi-ai 内置模型提供协议实现模板。
 */
export function buildAccountModels(
  base: readonly Model<Api>[],
  listed: readonly ModelsDevModel[],
  liveIds: ReadonlySet<string> | undefined,
): AccountModels {
  const result: AccountModels = { models: [], skipped: [] }
  for (const item of listed) {
    if (liveIds !== undefined && !liveIds.has(item.id)) continue
    const devApi = apiOfNpm(item.protocol?.npm)
    const choice = catalogTemplate(base, item, devApi)
    if (choice === undefined) {
      result.skipped.push(item.id)
      continue
    }
    const api = devApi ?? choice.template.api
    const baseUrl = catalogBaseUrl(item.protocol?.api, api) ?? choice.template.baseUrl
    result.models.push(fromCatalog(choice.template, item, choice.exact, api, baseUrl))
  }
  return result
}
