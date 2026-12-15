import { describe, expect, it } from 'vitest'
import { parseCatalogWire } from '../src/catalog/parse'

describe('parseCatalogWire', () => {
  it('按 models.dev 的线上形状取字段：类型 / 状态 / 推理选项 / 模态 / 容量；模型与 Provider 按名称排序', () => {
    const catalog = parseCatalogWire({
      zhipuai: {
        id: 'zhipuai-coding-plan',
        name: 'Zhipu AI Coding Plan',
        npm: '@ai-sdk/openai-compatible',
        env: ['ZHIPU_API_KEY'],
        models: {
          'glm-5.3-flash': {
            id: 'glm-5.3-flash',
            name: 'GLM-5.3-Flash',
            family: 'glm-flash',
            tool_call: true,
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
            modalities: { input: ['text', 'image'], output: ['text', 'pdf'] },
            limit: { context: 1_000_000, output: 131_072 },
            status: 'deprecated',
            type: 'image',
          },
          legacy: {
            reasoning: 'yes',
            reasoning_options: { type: 'toggle' },
            limit: { context: 'x', output: -1 },
          },
        },
      },
      broken: { name: 'no models' },
      'raw-key': { models: { m: { id: 'm', limit: { context: 1000 } } } },
    })
    expect(catalog.providers.map((provider) => [provider.id, provider.name])).toEqual([
      ['raw-key', 'raw-key'],
      ['zhipuai-coding-plan', 'Zhipu AI Coding Plan'],
    ])
    expect(catalog.providerById.get('zhipuai-coding-plan')?.models).toEqual([
      {
        id: 'glm-5.3-flash',
        name: 'GLM-5.3-Flash',
        type: 'image',
        status: 'deprecated',
        reasoning: true,
        reasoningOptions: [{ type: 'effort', values: ['low', 'high', 'max'] }],
        modalities: { input: ['text', 'image'], output: ['text', 'pdf'] },
        limit: { context: 1_000_000, output: 131_072 },
      },
      {
        id: 'legacy',
        name: 'legacy',
        type: undefined,
        status: undefined,
        reasoning: false,
        reasoningOptions: [],
        modalities: { input: [], output: [] },
        limit: { context: undefined, output: undefined },
      },
    ])
  })

  it('根节点不是对象或没有有效 Provider 时抛错', () => {
    expect(() => parseCatalogWire([])).toThrow('models.dev 目录根节点不是对象')
    expect(() => parseCatalogWire({ a: { name: 'no models' } })).toThrow('没有有效 Provider')
  })

  it('解析 Provider 级与模型级协议字段：npm / api 与模型级 provider 覆写', () => {
    const catalog = parseCatalogWire({
      gateway: {
        id: 'gateway',
        name: 'Gateway',
        npm: '@ai-sdk/openai-compatible',
        api: 'https://gw.example/openai/v1',
        models: {
          a: {
            id: 'a',
            provider: { npm: '@ai-sdk/anthropic', api: 'https://gw.example/anthropic/v1' },
          },
          b: { id: 'b', provider: { api: 'https://model.example/api' } },
        },
      },
    })
    const provider = catalog.providerById.get('gateway')
    expect(provider).toMatchObject({
      npm: '@ai-sdk/openai-compatible',
      api: 'https://gw.example/openai/v1',
    })
    expect(provider?.models.find((model) => model.id === 'a')?.protocol).toEqual({
      npm: '@ai-sdk/anthropic',
      api: 'https://gw.example/anthropic/v1',
    })
    expect(provider?.models.find((model) => model.id === 'b')?.protocol).toEqual({
      api: 'https://model.example/api',
    })
  })
})
