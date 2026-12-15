import type { ModelsDevCatalog, ModelsDevModel, ModelsDevProvider, ModelsDevReasoningOption } from './types'

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function string(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function bool(value: unknown) {
  return value === true
}

function positiveInt(value: unknown) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}

function strings(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => (typeof item === 'string' && item.trim() ? [item.trim()] : []))
}

function reasoningOptions(value: unknown): ModelsDevReasoningOption[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((option) => {
    const item = record(option)
    const type = item === null ? undefined : string(item.type)
    return type === undefined ? [] : [{ type, values: strings(item?.values) }]
  })
}

function parseModel(key: string, raw: unknown): ModelsDevModel | null {
  const item = record(raw)
  if (!item) return null
  const id = string(item.id) ?? key
  if (!id) return null
  const modalities = record(item.modalities)
  const limit = record(item.limit)
  const provider = record(item.provider)
  const npm = string(provider?.npm)
  const api = string(provider?.api)
  return {
    id,
    name: string(item.name) ?? id,
    type: string(item.type),
    status: string(item.status),
    reasoning: bool(item.reasoning),
    reasoningOptions: reasoningOptions(item.reasoning_options),
    modalities: {
      input: strings(modalities?.input),
      output: strings(modalities?.output),
    },
    limit: {
      context: positiveInt(limit?.context),
      output: positiveInt(limit?.output),
    },
    ...(npm === undefined && api === undefined
      ? {}
      : { protocol: { ...(npm === undefined ? {} : { npm }), ...(api === undefined ? {} : { api }) } }),
  }
}

export function parseCatalogWire(raw: unknown): ModelsDevCatalog {
  const root = record(raw)
  if (!root) throw new Error('models.dev 目录根节点不是对象')
  const providers: ModelsDevProvider[] = []
  for (const [key, value] of Object.entries(root)) {
    const item = record(value)
    if (!item) continue
    const id = string(item.id) ?? key
    const modelsObject = record(item.models)
    if (!id || !modelsObject) continue
    const models: ModelsDevModel[] = []
    for (const [modelKey, modelRaw] of Object.entries(modelsObject)) {
      const model = parseModel(modelKey, modelRaw)
      if (model) models.push(model)
    }
    models.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    const npm = string(item.npm)
    const api = string(item.api)
    providers.push({
      id,
      name: string(item.name) ?? id,
      ...(npm === undefined ? {} : { npm }),
      ...(api === undefined ? {} : { api }),
      models,
    })
  }
  if (providers.length === 0) throw new Error('models.dev 目录中没有有效 Provider')
  providers.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  return { providers, providerById: new Map(providers.map((provider) => [provider.id, provider])) }
}
