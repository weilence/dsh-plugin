import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import type { Api, Model, ModelAuth, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { ModelsDevCatalog, ModelsDevModel } from '../catalog/types'

/** 账号 Provider 在 models.dev 里的目录；未收录的 Provider（openai-codex、radius）只有 pi-ai 内置目录。 */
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

/** 模型列表接口返回的就是该账号可用模型的 Provider：目录清单再经它过滤。 */
const LIVE_FILTER_PROVIDERS = new Set([
  'zai-coding-cn',
  'zai',
  'openrouter',
  'xai',
  'github-copilot',
  'opencode-go',
])

/** 过滤接口与模型请求不同源的 Provider：过滤请求发这里（缺省用 pi-ai Provider 的 baseUrl）。 */
export const LIVE_FILTER_BASE_URL: Record<string, string> = {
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

export function hasLiveFilter(providerId: string): boolean {
  return LIVE_FILTER_PROVIDERS.has(providerId)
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
  return (catalog.providerById.get(target)?.models ?? []).filter(isChatModel)
}

/** 用账号的有效凭据请求 Provider 的模型列表接口，取模型 id 集合；任何失败都抛出，由调用方决定是否过滤。 */
export async function fetchLiveModelIds(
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

/** 以同族模板的协议参数为底，id / 名称 / 容量 / 输入 / 推理取 models.dev；成本按订阅记 0。 */
function synthesize(template: Model<Api>, model: ModelsDevModel): Model<Api> {
  // 模板里与具体模型绑定的能力不外推：缓存与采样参数清空。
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
    ...protocol
  } = template
  const levels = thinkingLevelMapOf(model, template)
  return {
    ...protocol,
    id: model.id,
    name: model.name,
    reasoning: model.reasoning,
    ...(levels === undefined ? {} : { thinkingLevelMap: levels }),
    input: model.modalities.input.includes('image') ? ['text', 'image'] : ['text'],
    contextWindow: model.limit.context ?? contextWindow,
    maxTokens: model.limit.output ?? maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
}

export interface AccountModels {
  models: Model<Api>[]
  /** 找不到同族模板、无法判定协议而跳过的模型 id。 */
  skipped: string[]
}

/**
 * 账号清单 = models.dev 的对话模型（经 liveIds 过滤）。pi-ai 认识的模型原样沿用它的定义：
 * 协议参数按端点调过，档位表不拿 models.dev 的覆盖；不认识的以同族内置模型为模板合成。
 */
export function buildAccountModels(
  base: readonly Model<Api>[],
  listed: readonly ModelsDevModel[],
  liveIds: ReadonlySet<string> | undefined,
): AccountModels {
  const result: AccountModels = { models: [], skipped: [] }
  for (const item of listed) {
    if (liveIds !== undefined && !liveIds.has(item.id)) continue
    const known = base.find((model) => model.id === item.id)
    if (known !== undefined) {
      result.models.push(known)
      continue
    }
    const template = templateFor(base, item.id)
    if (template === undefined) result.skipped.push(item.id)
    else result.models.push(synthesize(template, item))
  }
  return result
}
