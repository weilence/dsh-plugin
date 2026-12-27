import { describe, expect, it } from 'vitest'
import { AcpModelControl, ModelConfigError } from '../../src/model-control'

const modelCatalog: Record<string, Array<{ id: string; name: string; description?: string }>> = {
  deepseek: [
    { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning model' },
  ],
  other: [{ id: 'other-model', name: 'Other Model' }],
}

function fakeLlm(): unknown {
  return {
    listProviders: () => [
      { id: 'deepseek', name: 'DeepSeek' },
      { id: 'other', name: 'Other' },
    ],
    listModels: async (provider: string) => modelCatalog[provider] ?? [],
    resolveModelInfo: async (provider: string, model: string) => {
      if (model === 'deepseek-reasoner') {
        return {
          provider,
          model,
          inputModalities: ['text'],
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High', description: 'Deep reasoning' },
            ],
          },
        }
      }
      if (model === 'other-model') {
        return {
          provider,
          model,
          inputModalities: ['text'],
          reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] },
        }
      }
      return { provider, model, inputModalities: ['text'] }
    },
    resolveCallConfig: async (selection: { provider: string; model: string; reasoningEffort?: string }) => {
      const entry = modelCatalog[selection.provider]?.find((item) => item.id === selection.model)
      if (entry === undefined) throw new Error(`unknown model: ${selection.provider}/${selection.model}`)
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      }
    },
  }
}

function fakeModel(selection: { provider: string; model: string; reasoningEffort?: string }) {
  let current = { ...selection }
  return {
    current: () => ({ ...current }),
    select: (next: { provider: string; model: string; reasoningEffort?: string }) => {
      current = { ...next }
    },
  }
}

describe('AcpModelControl', () => {
  it('列出按 provider 分组的模型与依赖的推理档位', async () => {
    const model = fakeModel({ provider: 'deepseek', model: 'deepseek-reasoner' })
    const control = new AcpModelControl(fakeLlm() as never, model as never)
    const options = await control.options()
    expect(options.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    const modelOption = options[0]
    expect(modelOption?.type).toBe('select')
    if (modelOption?.type === 'select') {
      expect(modelOption.currentValue).toBe(JSON.stringify(['deepseek', 'deepseek-reasoner']))
      expect(Array.isArray(modelOption.options) ? modelOption.options.length : 0).toBe(2)
    }
    const reasoning = options[1]
    if (reasoning?.type === 'select') {
      expect(reasoning.currentValue).toBe('')
      expect(
        Array.isArray(reasoning.options)
          ? reasoning.options.flatMap((option) =>
              'value' in option ? [option.value] : option.options.map((item) => item.value),
            )
          : [],
      ).toEqual(['', 'low', 'high'])
    }
  })

  it('切换模型和推理档位作用于 Agent 的下一次选择', async () => {
    const model = fakeModel({ provider: 'deepseek', model: 'deepseek-reasoner' })
    const control = new AcpModelControl(fakeLlm() as never, model as never)
    const nextModel = JSON.stringify(['other', 'other-model'])
    const afterModel = await control.set('model', nextModel)
    expect(model.current()).toEqual({ provider: 'other', model: 'other-model' })
    const reasoning = afterModel.find((option) => option.id === 'reasoning_effort')
    if (reasoning?.type === 'select') expect(reasoning.currentValue).toBe('')
    await control.set('reasoning_effort', 'medium')
    expect(model.current()).toEqual({ provider: 'other', model: 'other-model', reasoningEffort: 'medium' })
    await control.set('reasoning_effort', '')
    expect(model.current()).toEqual({ provider: 'other', model: 'other-model' })
  })

  it('未知模型、未知档位和非字符串值给出可纠正错误', async () => {
    const model = fakeModel({ provider: 'deepseek', model: 'deepseek-reasoner' })
    const control = new AcpModelControl(fakeLlm() as never, model as never)
    await expect(control.set('model', JSON.stringify(['deepseek', 'missing']))).rejects.toThrow(
      ModelConfigError,
    )
    await expect(control.set('reasoning_effort', 'extreme')).rejects.toThrow('unknown reasoning effort')
    await expect(control.set('model', true)).rejects.toThrow('requires a select value')
    await expect(control.set('temperature', '1')).rejects.toThrow('unknown session config option')
    await expect(control.set('model', true)).rejects.toBeInstanceOf(ModelConfigError)
  })

  it('无模型选择时返回空配置', async () => {
    const model = fakeModel({ provider: 'deepseek', model: 'deepseek-chat' })
    model.select = () => {}
    const undefinedModel = {
      current: () => undefined,
      select: () => {},
    }
    const control = new AcpModelControl(fakeLlm() as never, undefinedModel as never)
    expect(await control.options()).toEqual([])
  })
})
