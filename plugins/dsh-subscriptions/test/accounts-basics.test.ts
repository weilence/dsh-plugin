import { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization'
import type { AuthorizationPrompt } from '@deepseek-ai/dsh-authorization'
import type { Context } from '@deepseek-ai/cordis'
import type { CredentialKey, CredentialRecord, CredentialRecordEntry } from '@deepseek-ai/dsh-credentials'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import type { Api, Credential, Model, ModelAuth } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import {
  accountCredentialStore,
  closedAuthContext,
  envelopeOf,
  recordKeyFor,
} from '../src/accounts/credential-store'
import type { AccountEnvelope, LoginTargetResolver } from '../src/accounts/credential-store'
import { nextRouteKey, routeDisplayName, suffixOf } from '../src/accounts/keys'
import {
  buildAccountModels,
  fetchSupportedModelIds,
  hasModelsEndpoint,
  modelsDevModels,
  modelsDevProviderId,
} from '../src/accounts/listing'
import { providerNameOf, uiLanguageOf } from '../src/accounts/names'
import { AuthAttemptRelay } from '../src/accounts/relay'
import type { ModelsDevCatalog, ModelsDevModel, ModelsDevReasoningOption } from '../src/catalog/types'

describe('Provider 界面语言名', () => {
  it('zh 系语言取中文名，宿主其余语言回退英文名', () => {
    for (const locale of ['zh', 'zh-CN', 'ZH']) expect(uiLanguageOf(locale)).toBe('zh')
    for (const locale of ['en', 'ja', 'pt-BR']) expect(uiLanguageOf(locale)).toBe('en')
  })

  it('智谱国内与国际计划是两个品牌；名字表未收录的 Provider 交给调用方回退', () => {
    expect(providerNameOf('zai-coding-cn', 'zh')).toBe('智谱 GLM Coding Plan')
    expect(providerNameOf('zai-coding-cn', 'en')).toBe('Zhipu GLM Coding Plan')
    expect(providerNameOf('zai', 'zh')).toBe('Z.ai GLM Coding Plan')
    expect(providerNameOf('zai', 'en')).toBe('Z.ai GLM Coding Plan')
    expect(providerNameOf('openai', 'zh')).toBe('ChatGPT')
    expect(providerNameOf('openai', 'en')).toBe('ChatGPT')
    expect(providerNameOf('openai-codex', 'zh')).toBeUndefined()
    expect(providerNameOf('nope', 'zh')).toBeUndefined()
  })
})

describe('账号路由键', () => {
  it('suffixOf 取路由键去掉 Provider 前缀的部分，裸 Provider 键没有后缀', () => {
    expect(suffixOf('github-copilot', 'github-copilot')).toBeUndefined()
    expect(suffixOf('github-copilot-2', 'github-copilot')).toBe('2')
  })

  it('nextRouteKey 取首个空闲的顺序键', () => {
    expect(nextRouteKey('zai-coding-cn', new Set())).toBe('zai-coding-cn')
    expect(nextRouteKey('zai-coding-cn', new Set(['zai-coding-cn']))).toBe('zai-coding-cn-2')
    expect(nextRouteKey('zai-coding-cn', new Set(['zai-coding-cn', 'zai-coding-cn-2']))).toBe(
      'zai-coding-cn-3',
    )
  })

  it('routeDisplayName 多账号时带后缀', () => {
    expect(routeDisplayName('Copilot', undefined)).toBe('Copilot')
    expect(routeDisplayName('Copilot', '2')).toBe('Copilot (2)')
  })

  it('recordKeyFor 生成凭据键 dsh-subscriptions/<路由键>', () => {
    expect(String(recordKeyFor('github-copilot'))).toBe('dsh-subscriptions/github-copilot')
    expect(String(recordKeyFor('zai-coding-cn-work'))).toBe('dsh-subscriptions/zai-coding-cn-work')
  })
})

const oauthEnvelope = (credential: unknown, provider = 'github-copilot') => ({
  kind: 'grant' as const,
  payload: { v: 1, kind: 'oauth' as const, provider, credential },
})

const zcodeEnvelope = (credential: unknown, provider = 'zai-coding-cn') => ({
  kind: 'grant' as const,
  payload: { v: 1, kind: 'zcode' as const, provider, credential },
})

const credentialFixture = (extra: Record<string, unknown> = {}): Credential => ({
  type: 'oauth',
  refresh: 'r',
  access: 'a',
  expires: 1,
  accountId: 'acc',
  ...extra,
})

function fakeCredentials(records: Record<string, CredentialRecord> = {}) {
  const store = new Map(Object.entries(records))
  const readRecord = vi.fn(async (key: CredentialKey) => store.get(String(key)))
  const listRecords = vi.fn(async () =>
    [...store].map(([key, record]): CredentialRecordEntry => ({
      key: key as CredentialKey,
      kind: record.kind,
    })),
  )
  const modifyRecord = vi.fn(
    async (
      key: CredentialKey,
      mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    ) => {
      const current = store.get(String(key))
      const next = await mutate(current)
      if (next !== undefined) store.set(String(key), next)
      return next ?? current
    },
  )
  const deleteRecord = vi.fn(async (key: CredentialKey) => {
    store.delete(String(key))
  })
  const ctx = {
    credentials: { readRecord, listRecords, modifyRecord, deleteRecord },
  } as unknown as Pick<Context, 'credentials'>
  return { ctx, store, readRecord, listRecords, modifyRecord, deleteRecord }
}

describe('账号信封解析', () => {
  it('grant 记录载荷合规时原样返回', () => {
    const payload: AccountEnvelope = { v: 1, kind: 'oauth', provider: 'x', credential: credentialFixture() }
    expect(envelopeOf({ kind: 'grant', payload })).toBe(payload)
    expect(envelopeOf(zcodeEnvelope({ pat: 'p' }))).toEqual({
      v: 1,
      kind: 'zcode',
      provider: 'zai-coding-cn',
      credential: { pat: 'p' },
    })
    expect(
      envelopeOf({
        kind: 'grant',
        payload: { v: 1, kind: 'opencode', provider: 'opencode-go', credential: {} },
      }),
    ).toEqual({
      v: 1,
      kind: 'opencode',
      provider: 'opencode-go',
      credential: {},
    })
  })

  it('api-key 记录、null 或数组载荷、错误版本、未知 kind 与缺失 provider 都返回 undefined', () => {
    const payload: AccountEnvelope = { v: 1, kind: 'oauth', provider: 'x', credential: credentialFixture() }
    expect(envelopeOf(undefined)).toBeUndefined()
    expect(envelopeOf({ kind: 'api-key', key: 'k' })).toBeUndefined()
    expect(envelopeOf({ kind: 'grant', payload: null })).toBeUndefined()
    expect(envelopeOf({ kind: 'grant', payload: [] })).toBeUndefined()
    expect(envelopeOf({ kind: 'grant', payload: { ...payload, v: 2 } })).toBeUndefined()
    expect(envelopeOf({ kind: 'grant', payload: { ...payload, kind: 'other' } })).toBeUndefined()
    expect(envelopeOf({ kind: 'grant', payload: { v: 1, kind: 'oauth', credential: {} } })).toBeUndefined()
  })
})

describe('账号凭据存储', () => {
  it('read：返回 oauth / api_key 凭据本体', async () => {
    const existing = credentialFixture()
    const apiKey = { type: 'api_key', key: 'sk' }
    const { ctx } = fakeCredentials({
      'dsh-subscriptions/work': oauthEnvelope(existing),
      'dsh-subscriptions/keyed': oauthEnvelope(apiKey, 'openrouter'),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    await expect(store.read('work')).resolves.toBe(existing)
    await expect(store.read('keyed')).resolves.toBe(apiKey)
  })

  it('read：记录缺失、zcode 信封与未知凭据类型都返回 undefined', async () => {
    const { ctx } = fakeCredentials({
      'dsh-subscriptions/zcode-account': zcodeEnvelope({ pat: 'p' }),
      'dsh-subscriptions/legacy': oauthEnvelope({ type: 'something', refresh: 'r', access: 'a', expires: 1 }),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    await expect(store.read('missing')).resolves.toBeUndefined()
    await expect(store.read('zcode-account')).resolves.toBeUndefined()
    await expect(store.read('legacy')).resolves.toBeUndefined()
  })

  it('read：路由键不符合凭据段语法时直接返回 undefined', async () => {
    const { ctx, readRecord } = fakeCredentials()
    const store = accountCredentialStore(ctx, () => undefined)
    await expect(store.read('Bad_Key')).resolves.toBeUndefined()
    expect(readRecord).not.toHaveBeenCalled()
  })

  it('modify：基于现有凭据产出 oauth grant，provider 沿用原信封', async () => {
    const existing = credentialFixture()
    const {
      ctx,
      store: records,
      modifyRecord,
    } = fakeCredentials({
      'dsh-subscriptions/work': oauthEnvelope(existing),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    const seen: unknown[] = []
    const next = credentialFixture({ access: 'a2' })
    const written = await store.modify('work', async (current) => {
      seen.push(current)
      return next
    })
    expect(written).toEqual(next)
    expect(seen).toEqual([existing])
    expect(modifyRecord).toHaveBeenCalledOnce()
    expect(String(modifyRecord.mock.calls[0]?.[0])).toBe('dsh-subscriptions/work')
    expect(records.get('dsh-subscriptions/work')).toEqual({
      kind: 'grant',
      payload: { v: 1, kind: 'oauth', provider: 'github-copilot', credential: next },
    })
  })

  it('modify：mutate 返回 undefined 时记录保持不变', async () => {
    const record = oauthEnvelope(credentialFixture())
    const { ctx, store: records } = fakeCredentials({ 'dsh-subscriptions/work': record })
    const store = accountCredentialStore(ctx, () => undefined)
    await expect(store.modify('work', async () => undefined)).resolves.toEqual(credentialFixture())
    expect(records.get('dsh-subscriptions/work')).toBe(record)
  })

  it('modify：记录不存在时经 targetOf 建信封，provider 取目标 id', async () => {
    const targetOf = vi.fn(() => ({ kind: 'oauth' as const, id: 'zai-coding-cn' }))
    const { ctx, store: records } = fakeCredentials()
    const store = accountCredentialStore(ctx, targetOf)
    const credential = credentialFixture()
    await store.modify('zai-coding-cn', async () => credential)
    expect(targetOf).toHaveBeenCalledWith('zai-coding-cn')
    expect(records.get('dsh-subscriptions/zai-coding-cn')).toEqual({
      kind: 'grant',
      payload: { v: 1, kind: 'oauth', provider: 'zai-coding-cn', credential },
    })
  })

  it.each([
    ['targetOf 无目标', (() => undefined) as LoginTargetResolver],
    ['targetOf 的 kind 不是 oauth', (() => ({ kind: 'zcode', id: 'zai-coding-cn' })) as LoginTargetResolver],
  ])('modify：%s 时回调抛错且不写记录', async (_name, targetOf) => {
    const { ctx, store: records } = fakeCredentials()
    const store = accountCredentialStore(ctx, targetOf)
    await expect(store.modify('work', async () => credentialFixture())).rejects.toThrow(
      '没有待写入的 OAuth 登录目标',
    )
    expect(records.has('dsh-subscriptions/work')).toBe(false)
  })

  it('modify：payload 按 JSON 语义取像——undefined 字段剔除、数组补 null、嵌套同规、非 plain object 原样', async () => {
    const { ctx, store: records } = fakeCredentials({
      'dsh-subscriptions/work': oauthEnvelope(credentialFixture()),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    const when = new Date(0)
    await store.modify('work', async () => ({
      ...credentialFixture(),
      dropped: undefined,
      list: ['x', undefined, 'y'],
      nested: { keep: 1, lose: undefined },
      when,
    }))
    const payload = envelopeOf(records.get('dsh-subscriptions/work'))
    expect(payload).toMatchObject({ v: 1, kind: 'oauth', provider: 'github-copilot' })
    const credential = payload?.credential as Record<string, unknown>
    expect(credential).toEqual({
      type: 'oauth',
      refresh: 'r',
      access: 'a',
      expires: 1,
      accountId: 'acc',
      list: ['x', null, 'y'],
      nested: { keep: 1 },
      when,
    })
    expect(credential).not.toHaveProperty('dropped')
    expect(credential.nested).not.toHaveProperty('lose')
    expect(credential.when).toBe(when)
  })

  it('list：只统计本插件 scope 下的 oauth 信封记录', async () => {
    const { ctx, readRecord } = fakeCredentials({
      'dsh-subscriptions/work': oauthEnvelope(credentialFixture()),
      'dsh-subscriptions/keyed': oauthEnvelope({ type: 'api_key', key: 'sk' }, 'openrouter'),
      'dsh-subscriptions/zcode-account': zcodeEnvelope({ pat: 'p' }),
      'other-scope/anthropic': oauthEnvelope(credentialFixture(), 'anthropic'),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    await expect(store.list()).resolves.toEqual([
      { providerId: 'work', type: 'oauth' },
      { providerId: 'keyed', type: 'api_key' },
    ])
    expect(readRecord).toHaveBeenCalledTimes(3)
  })

  it('delete：按路由键删除记录，非法键不触发', async () => {
    const { ctx, deleteRecord } = fakeCredentials({
      'dsh-subscriptions/work': oauthEnvelope(credentialFixture()),
    })
    const store = accountCredentialStore(ctx, () => undefined)
    await store.delete('work')
    expect(deleteRecord).toHaveBeenCalledOnce()
    expect(String(deleteRecord.mock.calls[0]?.[0])).toBe('dsh-subscriptions/work')
    await store.delete('Bad_Key')
    expect(deleteRecord).toHaveBeenCalledOnce()
  })

  it('closedAuthContext 不提供任何环境凭据', async () => {
    await expect(closedAuthContext.env('ANTHROPIC_API_KEY')).resolves.toBeUndefined()
    await expect(closedAuthContext.fileExists('~/.aws/credentials')).resolves.toBe(false)
  })
})

const textPrompt = (message = '输入代码'): AuthorizationPrompt => ({ kind: 'text', message })

describe('登录尝试中继', () => {
  it('notify 转成带 seq 的 notice 事件，缺省字段不出现在事件上', () => {
    const relay = new AuthAttemptRelay()
    relay.notify({ message: '打开浏览器', url: 'https://example.com', code: 'ABCD' })
    expect(relay.eventsAfter(0).events).toEqual([
      { kind: 'notice', message: '打开浏览器', url: 'https://example.com', code: 'ABCD', seq: 1 },
    ])
    relay.notify({ message: '仅消息' })
    const second = relay.eventsAfter(1).events
    expect(second).toEqual([{ kind: 'notice', message: '仅消息', seq: 2 }])
    expect(second[0]).not.toHaveProperty('url')
    expect(second[0]).not.toHaveProperty('code')
  })

  it('prompt 挂起等待，answer 送达应答并记录 answered 事件', async () => {
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt(textPrompt())
    expect(relay.eventsAfter(0).events).toEqual([
      { kind: 'prompt', promptId: 1, prompt: { kind: 'text', message: '输入代码' }, seq: 1 },
    ])
    expect(relay.answer('v')).toBe(true)
    await expect(pending).resolves.toBe('v')
    expect(relay.eventsAfter(1).events).toEqual([{ kind: 'answered', promptId: 1, seq: 2 }])
  })

  it('answer 二次调用返回 false；空字符串是合法应答', async () => {
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt(textPrompt())
    expect(relay.answer('')).toBe(true)
    await expect(pending).resolves.toBe('')
    expect(relay.answer('')).toBe(false)
  })

  it('select 提问的选项映射为 id + label', async () => {
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt({
      kind: 'select',
      message: '选择账号',
      options: [{ id: 'a', label: 'A 账号', description: '略' }],
    })
    expect(relay.eventsAfter(0).events[0]).toEqual({
      kind: 'prompt',
      promptId: 1,
      seq: 1,
      prompt: { kind: 'select', message: '选择账号', options: [{ id: 'a', label: 'A 账号' }] },
    })
    expect(relay.answer('a')).toBe(true)
    await expect(pending).resolves.toBe('a')
  })

  it('decline 以官方 AuthorizationDeclinedError 拒绝挂起提问', async () => {
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt(textPrompt())
    expect(relay.decline()).toBe(true)
    await expect(pending).rejects.toBeInstanceOf(AuthorizationDeclinedError)
    expect(relay.decline()).toBe(false)
  })

  it('提问被自带 signal 撤回时以普通 Error 拒绝', async () => {
    const controller = new AbortController()
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt({ ...textPrompt(), signal: controller.signal })
    controller.abort()
    const error = await pending.catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(AuthorizationDeclinedError)
    expect(relay.eventsAfter(1).events).toEqual([{ kind: 'withdrawn', promptId: 1, seq: 2 }])
  })

  it('settle 结束尝试：清挂起提问、写 outcome 事件、running 变 false', async () => {
    const relay = new AuthAttemptRelay()
    const pending = relay.prompt(textPrompt())
    relay.notify({ message: '进行中' })
    expect(relay.running).toBe(true)
    relay.settle('failed', '令牌交换失败')
    expect(relay.running).toBe(false)
    // 挂起问题是被结束清理的，不是被应答的：事件按撤回记录。
    expect(relay.eventsAfter(0).events.map((event) => event.kind)).toEqual([
      'prompt',
      'notice',
      'withdrawn',
      'outcome',
    ])
    expect(relay.eventsAfter(0).events.at(-1)).toEqual({
      kind: 'outcome',
      status: 'failed',
      error: '令牌交换失败',
      seq: 4,
    })
    await expect(pending).rejects.toThrow('登录已结束')
  })

  it('settle 不带错误时不写 error 字段，重复 settle 不再追加事件', () => {
    const relay = new AuthAttemptRelay()
    relay.notify({ message: '开始' })
    relay.settle('authorized')
    const { events } = relay.eventsAfter(0)
    expect(events.at(-1)).toEqual({ kind: 'outcome', status: 'authorized', seq: 2 })
    relay.settle('cancelled')
    expect(relay.eventsAfter(0).events).toEqual(events)
  })

  it('seq 跨事件单调递增，eventsAfter 只返回之后的事件', async () => {
    const relay = new AuthAttemptRelay()
    relay.notify({ message: '一' })
    relay.notify({ message: '二' })
    const pending = relay.prompt(textPrompt())
    expect(relay.answer('ok')).toBe(true)
    await expect(pending).resolves.toBe('ok')
    const all = relay.eventsAfter(0).events
    expect(all.map((event) => event.seq)).toEqual([1, 2, 3, 4])
    expect(all.map((event) => event.kind)).toEqual(['notice', 'notice', 'prompt', 'answered'])
    expect(relay.eventsAfter(2).events.map((event) => event.kind)).toEqual(['prompt', 'answered'])
    expect(relay.eventsAfter(99).events).toEqual([])
  })
})

function fakeModel(id: string, extra: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id,
    provider: 'p',
    name: id,
    api: 'openai-completions',
    baseUrl: 'https://x',
    input: ['text'],
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    reasoning: true,
    contextWindow: 1000,
    maxTokens: 100,
    ...extra,
  }
}

function devModel(id: string, extra: Partial<ModelsDevModel> = {}): ModelsDevModel {
  return {
    id,
    name: `dev ${id}`,
    type: undefined,
    status: undefined,
    reasoning: false,
    reasoningOptions: [],
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: undefined, output: undefined },
    ...extra,
  }
}

function devCatalog(
  providers: { id: string; models: ModelsDevModel[]; npm?: string; api?: string }[],
): ModelsDevCatalog {
  const entries = providers.map(({ id, models, ...protocol }) => ({ id, name: id, ...protocol, models }))
  return { providers: entries, providerById: new Map(entries.map((entry) => [entry.id, entry])) }
}

const effort = (...values: string[]): ModelsDevReasoningOption => ({ type: 'effort', values })

describe('models.dev 目录选取', () => {
  it('账号 Provider 映射到 models.dev 的目录；智谱走两个 coding plan 目录，未收录的没有映射', () => {
    expect(modelsDevProviderId('zai-coding-cn')).toBe('zhipuai-coding-plan')
    expect(modelsDevProviderId('zai')).toBe('zai-coding-plan')
    expect(modelsDevProviderId('kimi-coding')).toBe('kimi-code-plan-cn')
    for (const id of ['github-copilot', 'anthropic', 'openai', 'openrouter', 'xai', 'opencode-go']) {
      expect(modelsDevProviderId(id)).toBe(id)
    }
    for (const id of ['openai-codex', 'meta', 'radius', 'nope'])
      expect(modelsDevProviderId(id)).toBeUndefined()
  })

  it('只留文本输出的对话模型：显式的 embedding / image 类型、非文本输出与 deprecated 都排除', () => {
    const catalog = devCatalog([
      {
        id: 'zhipuai-coding-plan',
        models: [
          devModel('glm-5.4'),
          devModel('glm-5.2', { status: 'deprecated' }),
          devModel('embed', { type: 'embedding' }),
          devModel('imagine', { type: 'image', modalities: { input: ['text'], output: ['image'] } }),
          devModel('chat-image', {
            type: 'chat',
            modalities: { input: ['text'], output: ['text', 'image'] },
          }),
          devModel('glm-beta', { status: 'beta' }),
          devModel('no-output', { modalities: { input: ['text'], output: [] } }),
        ],
      },
    ])
    expect(modelsDevModels(catalog, 'zai-coding-cn')?.map((model) => model.id)).toEqual([
      'glm-5.4',
      'glm-beta',
    ])
  })

  it('目录未就绪或 Provider 未收录返回 undefined，映射到但目录里没有的 Provider 是空清单', () => {
    expect(modelsDevModels(null, 'zai')).toBeUndefined()
    expect(modelsDevModels(devCatalog([]), 'zai')).toEqual([])
    expect(modelsDevModels(devCatalog([]), 'nope')).toBeUndefined()
  })

  it('modelsDevModels 合并 Provider 级协议默认值与模型级 provider 覆写', () => {
    const catalog = devCatalog([
      {
        id: 'zhipuai-coding-plan',
        npm: '@ai-sdk/openai-compatible',
        api: 'https://provider.example/openai/v1',
        models: [
          devModel('glm-a'),
          devModel('glm-b', { protocol: { npm: '@ai-sdk/anthropic' } }),
          devModel('glm-c', { protocol: { api: 'https://model.example/api' } }),
        ],
      },
    ])
    expect(modelsDevModels(catalog, 'zai-coding-cn')?.map((model) => [model.id, model.protocol])).toEqual([
      ['glm-a', { npm: '@ai-sdk/openai-compatible', api: 'https://provider.example/openai/v1' }],
      ['glm-b', { npm: '@ai-sdk/anthropic', api: 'https://provider.example/openai/v1' }],
      ['glm-c', { npm: '@ai-sdk/openai-compatible', api: 'https://model.example/api' }],
    ])
  })
})

describe('账号模型清单', () => {
  it('模型信息与推理档位取 models.dev，协议实现参数与缓存 / 采样沿用 pi-ai 同 id 模板', () => {
    const base = [
      fakeModel('a-2', {
        name: 'pi name',
        contextWindow: 1000,
        maxTokens: 100,
        reasoning: true,
        thinkingLevelMap: { low: 'low' },
        promptCache: { short: 5 },
      }),
    ]
    const result = buildAccountModels(
      base,
      [
        devModel('a-2', {
          name: 'dev name',
          reasoning: true,
          reasoningOptions: [effort('high')],
          modalities: { input: ['text', 'image'], output: ['text'] },
          limit: { context: 2000, output: 300 },
        }),
      ],
      undefined,
    )
    expect(result.models[0]).toMatchObject({
      id: 'a-2',
      name: 'dev name',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 2000,
      maxTokens: 300,
      api: base[0]?.api,
      baseUrl: base[0]?.baseUrl,
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: null,
        medium: null,
        high: 'high',
        xhigh: null,
        max: null,
      },
      promptCache: { short: 5 },
    })
    expect(result.models[0]).not.toBe(base[0])
    expect(result.skipped).toEqual([])
  })

  it('pi-ai 不认识的以同族模型为模板合成：id / 名称 / 容量 / 输入 / 推理取 models.dev', () => {
    const template = fakeModel('glm-5.3', {
      compat: { supportsReasoningEffort: true, thinkingFormat: 'zai' },
      thinkingLevelMap: { low: 'low', high: 'high' },
      promptCache: { short: 5 },
      samplingParams: { temperature: 0.5 },
      headers: { 'x-template': 'yes' },
    })
    const { models } = buildAccountModels(
      [template],
      [
        devModel('glm-5.4', {
          name: 'GLM-5.4',
          reasoning: true,
          reasoningOptions: [effort('low', 'high', 'max')],
          modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
          limit: { context: 1_000_000, output: 131_072 },
        }),
      ],
      undefined,
    )
    expect(models[0]).toMatchObject({
      id: 'glm-5.4',
      name: 'GLM-5.4',
      api: template.api,
      baseUrl: template.baseUrl,
      provider: template.provider,
      compat: template.compat,
      headers: { 'x-template': 'yes' },
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 1_000_000,
      maxTokens: 131_072,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: 'low',
        medium: null,
        high: 'high',
        xhigh: null,
        max: 'max',
      },
    })
    // 模板里与具体模型绑定的能力不外推。
    expect(models[0]).not.toHaveProperty('promptCache')
    expect(models[0]).not.toHaveProperty('samplingParams')
  })

  it('容量缺省时沿用模板值，纯文本模型的输入只有 text', () => {
    const template = fakeModel('glm-5.3')
    const { models } = buildAccountModels([template], [devModel('glm-5.4')], undefined)
    expect(models[0]).toMatchObject({ input: ['text'], contextWindow: 1000, maxTokens: 100 })
  })

  it('档位表按 pi-ai 约定推导：none 对应 off；toggle / budget_tokens 与不推理的没有档位表', () => {
    const template = fakeModel('gpt-6', { api: 'openai-responses' })
    const build = (id: string, extra: Partial<ModelsDevModel>) =>
      buildAccountModels([template], [devModel(id, extra)], undefined).models[0]
    expect(
      build('gpt-6.2', { reasoning: true, reasoningOptions: [effort('none', 'low', 'xhigh')] })
        ?.thinkingLevelMap,
    ).toEqual({
      off: 'none',
      minimal: null,
      low: 'low',
      medium: null,
      high: null,
      xhigh: 'xhigh',
      max: null,
    })
    const toggle = build('gpt-6.3', { reasoning: true, reasoningOptions: [{ type: 'toggle', values: [] }] })
    expect(toggle?.reasoning).toBe(true)
    expect(toggle).not.toHaveProperty('thinkingLevelMap')
    const budget = build('gpt-6.4', {
      reasoning: true,
      reasoningOptions: [{ type: 'budget_tokens', values: [] }],
    })
    expect(budget?.reasoning).toBe(true)
    expect(budget).not.toHaveProperty('thinkingLevelMap')
    const plain = build('gpt-6.5', { reasoning: false })
    expect(plain?.reasoning).toBe(false)
    expect(plain).not.toHaveProperty('thinkingLevelMap')
  })

  it('模板协议不承载 reasoning_effort 时不编档位表', () => {
    const template = fakeModel('gemini-4-argon', { compat: { supportsReasoningEffort: false } })
    const { models } = buildAccountModels(
      [template],
      [devModel('gemini-4-neon', { reasoning: true, reasoningOptions: [effort('low', 'high')] })],
      undefined,
    )
    expect(models[0]?.reasoning).toBe(true)
    expect(models[0]).not.toHaveProperty('thinkingLevelMap')
  })

  it('混协议目录按同族选模板（并列取靠后的）；首个 token 就不同的无法判定协议，跳过并回报', () => {
    const base = [
      fakeModel('gpt-5', { api: 'openai-responses', headers: { 'x-template': 'gpt5' } }),
      fakeModel('gpt-6-sol', { api: 'openai-responses', headers: { 'x-template': 'sol6' } }),
      fakeModel('gpt-6.1-sol', { api: 'openai-responses', headers: { 'x-template': 'sol61' } }),
      fakeModel('claude-fable-5', { api: 'anthropic-messages', headers: { 'x-template': 'fable' } }),
      fakeModel('gemini-4-argon', { api: 'openai-completions', headers: { 'x-template': 'argon' } }),
    ]
    const result = buildAccountModels(
      base,
      [
        devModel('gpt-6.2-sol'),
        devModel('claude-fable-5.2'),
        devModel('gemini-4-neon'),
        devModel('mai-code-2'),
      ],
      undefined,
    )
    expect(result.models.map((model) => [model.id, model.api, model.headers?.['x-template']])).toEqual([
      ['gpt-6.2-sol', 'openai-responses', 'sol61'],
      ['claude-fable-5.2', 'anthropic-messages', 'fable'],
      ['gemini-4-neon', 'openai-completions', 'argon'],
    ])
    expect(result.skipped).toEqual(['mai-code-2'])
  })

  it('liveIds 过滤掉接口没有的模型，过滤后可以是空清单', () => {
    const base = [fakeModel('a-1')]
    const listed = [devModel('a-1'), devModel('a-2')]
    expect(buildAccountModels(base, listed, new Set(['a-1'])).models.map((model) => model.id)).toEqual([
      'a-1',
    ])
    expect(buildAccountModels(base, listed, new Set()).models).toEqual([])
  })

  it('协议族与端点取 models.dev：npm 映射协议族、api 映射 baseUrl（anthropic 地址去掉 /v1 尾），档位取 reasoning_options', () => {
    const base = [
      fakeModel('claude-x', {
        api: 'anthropic-messages',
        baseUrl: 'https://fallback.example/anthropic',
        thinkingLevelMap: { low: 'low' },
      }),
    ]
    const { models } = buildAccountModels(
      base,
      [
        devModel('claude-y', {
          protocol: { npm: '@ai-sdk/anthropic', api: 'https://gateway.example/anthropic/v1' },
          reasoning: true,
          reasoningOptions: [effort('low', 'high')],
          limit: { context: 1000, output: 100 },
        }),
      ],
      undefined,
    )
    expect(models[0]).toMatchObject({
      api: 'anthropic-messages',
      baseUrl: 'https://gateway.example/anthropic',
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: 'low',
        medium: null,
        high: 'high',
        xhigh: null,
        max: null,
      },
    })
  })

  it('models.dev 协议族与 pi-ai 同 id 模型不同的时候按 models.dev 选同协议族模板', () => {
    const base = [
      fakeModel('m-1', { api: 'anthropic-messages', baseUrl: 'https://anthropic.example' }),
      fakeModel('n-1', { api: 'openai-completions', baseUrl: 'https://openai.example/v1' }),
    ]
    const { models } = buildAccountModels(
      base,
      [
        devModel('m-1', {
          protocol: { npm: '@ai-sdk/openai-compatible', api: 'https://gateway.example/openai/v1' },
        }),
      ],
      undefined,
    )
    expect(models[0]).toMatchObject({
      api: 'openai-completions',
      baseUrl: 'https://gateway.example/openai/v1',
    })
  })

  it('未知 npm 包名不改变协议族，但 models.dev 的 api 地址仍决定 baseUrl', () => {
    const base = [fakeModel('claude-x', { api: 'anthropic-messages', baseUrl: 'https://fallback.example' })]
    const { models } = buildAccountModels(
      base,
      [
        devModel('claude-y', {
          protocol: { npm: '@openrouter/ai-sdk-provider', api: 'https://gateway.example/api/v1' },
        }),
      ],
      undefined,
    )
    expect(models[0]).toMatchObject({
      api: 'anthropic-messages',
      baseUrl: 'https://gateway.example/api',
    })
  })
})

describe('模型列表接口过滤', () => {
  it('GET <baseUrl>/models 并携带鉴权、accept、attribution 与 Provider 的请求头', async () => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }, { name: 'no-id' }] }),
    )
    const ids = await fetchSupportedModelIds(
      'https://api.example.com/',
      { apiKey: 'sk-test', headers: { 'x-tenant': 't1' } },
      { headers: { 'Editor-Version': 'vscode/1.107.0' }, fetch: request },
    )
    expect([...ids]).toEqual(['a', 'b'])
    const [url, init] = request.mock.calls[0]
    expect(url).toBe('https://api.example.com/models')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', signal: expect.any(AbortSignal) })
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer sk-test')
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.get('x-tenant')).toBe('t1')
    expect(headers.get('editor-version')).toBe('vscode/1.107.0')
    for (const [name, value] of Object.entries(attributionHeaders())) {
      expect(headers.get(name)).toBe(value)
    }
  })

  it('缺 data 数组与非 2xx 都抛错', async () => {
    const missing = vi.fn<typeof fetch>(async () => Response.json({}))
    await expect(
      fetchSupportedModelIds('https://api.example.com', { apiKey: 'k' }, { fetch: missing }),
    ).rejects.toThrow('模型列表响应缺少 data 数组')
    const http = vi.fn<typeof fetch>(async () => new Response('secret-body', { status: 503 }))
    await expect(
      fetchSupportedModelIds('https://api.example.com', { apiKey: 'k' }, { fetch: http }),
    ).rejects.toThrow('answered 503')
  })

  it('hasModelsEndpoint 只认接口返回支持模型 id 列表的 Provider', () => {
    for (const id of ['zai-coding-cn', 'zai', 'openrouter', 'xai', 'github-copilot', 'opencode-go']) {
      expect(hasModelsEndpoint(id)).toBe(true)
    }
    for (const id of ['anthropic', 'openai', 'nope']) expect(hasModelsEndpoint(id)).toBe(false)
  })
})
