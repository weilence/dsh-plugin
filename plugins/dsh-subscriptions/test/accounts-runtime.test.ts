import { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization'
import type { AuthorizationNotice, AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { HttpError } from '@dsh-plugins/shared/http'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage, OAuthAuth } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyPiAiEvent, restatePiAiPrompt } from '../src/accounts/flows'
import { HiddenModelsStore } from '../src/accounts/hidden-models'
import { accountProvidersOf, type AccountRuntime } from '../src/accounts/runtime'
import type {
  ModelsDevCatalog,
  ModelsDevModel,
  ModelsDevProvider,
  ModelsDevReasoningOption,
} from '../src/catalog/types'
import { issueProjectToken } from '../src/zhipu/project-token'
import { zcodeLogin } from '../src/zhipu/zcode-login'
import type { OpenCodeGrant } from '../src/opencode/console-login'
import { consoleLogin, refreshConsoleToken } from '../src/opencode/console-login'
import {
  createRuntime,
  fakeHost,
  fakeModel,
  fakeOpenCodeProvider,
  fakeOAuth,
  fakeProvider,
  fakeZcodeProvider,
  jsonResponse,
  memoryHiddenTable,
  opencodeRecord,
  oauthRecord,
  zcodeRecord,
} from './accounts-harness'
import type { FakeHost } from './accounts-harness'

vi.mock('../src/zhipu/zcode-login', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/zhipu/zcode-login')>()),
  zcodeLogin: vi.fn(),
}))

vi.mock('../src/zhipu/project-token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/zhipu/project-token')>()),
  issueProjectToken: vi.fn(),
}))

vi.mock('../src/opencode/console-login', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/opencode/console-login')>()),
  consoleLogin: vi.fn(),
  refreshConsoleToken: vi.fn(),
}))

const CONFLICT = '路由键已被其他适配器占用（如同名的手填 Provider），请先删除或改名'

/** 永不完成的登录：让尝试停在「进行中」，由测试决定何时取消。 */
const hang: OAuthAuth['login'] = () => new Promise<never>(() => {})

async function listed(runtime: AccountRuntime, key: string) {
  await vi.waitFor(() => {
    expect(runtime.directory().accounts.find((account) => account.key === key)?.models).toBeDefined()
  })
}

/** 等当前登录尝试结束，返回全部事件。 */
async function settled(runtime: AccountRuntime) {
  await vi.waitFor(() => expect(runtime.attemptKey()).toBeUndefined())
  return runtime.eventsAfter(0).events
}

async function prompted(runtime: AccountRuntime) {
  await vi.waitFor(() => expect(runtime.eventsAfter(0).events.at(-1)?.kind).toBe('prompt'))
}

const adaptersUpdated = (host: FakeHost) =>
  host.emitted.filter((name) => name === 'llm/adapters-updated').length

beforeEach(() => {
  vi.mocked(zcodeLogin).mockReset()
  vi.mocked(issueProjectToken).mockReset()
  vi.mocked(consoleLogin).mockReset()
  vi.mocked(refreshConsoleToken).mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('accountProvidersOf', () => {
  it('只收录显式支持的 Provider，不随 pi-ai 自动带出旧 Codex、Meta、Radius 或其他 API Key Provider', () => {
    const apiKey = { name: 'API Key', resolve: async () => undefined }
    const providers = accountProvidersOf([
      fakeProvider('github-copilot'),
      fakeProvider('openai-codex'),
      fakeProvider('meta'),
      fakeProvider('radius'),
      fakeProvider('zai-coding-cn', { auth: { apiKey } }),
      fakeProvider('zai'),
      fakeProvider('deepseek', { auth: { apiKey } }),
      fakeOpenCodeProvider('opencode-go'),
    ])
    expect(providers.map((provider) => [provider.id, provider.kind, provider.loginLabel])).toEqual([
      ['github-copilot', 'oauth', 'Sign in'],
      ['zai-coding-cn', 'zcode', 'Name zai-coding-cn'],
      ['zai', 'zcode', 'Name zai'],
      ['opencode-go', 'opencode', 'Name opencode-go'],
    ])
    expect(providers[1]?.zcode).toEqual({ loginProvider: 'bigmodel', family: 'bigmodel' })
    expect(providers[2]?.zcode).toEqual({ loginProvider: 'zai', family: 'zai' })
  })

  it('OAuth 登录方式名缺省时取 auth 名称', () => {
    const [provider] = accountProvidersOf([
      fakeProvider('anthropic', { auth: { oauth: fakeOAuth({ loginLabel: undefined }) } }),
    ])
    expect(provider?.loginLabel).toBe('Test OAuth')
  })
})

describe('AccountRuntime 路由', () => {
  it('sync 只按本插件的凭据记录注册路由：没有登录身份的多账号用键后缀区分，模型归属路由键', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    host.putAccount('github-copilot-work', oauthRecord('github-copilot'))
    host.putRecord('llm-pi-ai', 'anthropic', { kind: 'api-key', key: 'sk-' })
    host.putAccount('ghost', oauthRecord('no-such-provider'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    expect(host.llm.listProviders()).toEqual([
      { id: 'github-copilot', name: 'GitHub Copilot' },
      { id: 'github-copilot-work', name: 'GitHub Copilot (work)' },
    ])
    expect(host.flows.get(credentialKey('dsh-subscriptions', 'github-copilot-work'))).toMatchObject({
      label: 'Name github-copilot',
      methods: [{ id: 'oauth', label: 'Sign in' }],
    })
    expect(host.flows.has(credentialKey('dsh-subscriptions', 'ghost'))).toBe(false)
    await listed(runtime, 'github-copilot')
    const modelWire = (id: string) => ({
      id,
      name: id.toUpperCase(),
      contextWindow: 200_000,
      maxTokens: 8_192,
      input: ['text'],
      levels: [],
    })
    const account = {
      provider: 'github-copilot',
      error: undefined,
      models: [modelWire('github-copilot-m1'), modelWire('github-copilot-m2')],
      // 目录未就绪（测试没有 models.dev）：已映射的 Provider 暂用内置目录。
      degraded: { code: 'catalog_unavailable', detail: undefined },
      hiddenModels: [],
      hiddenRevision: 0,
    }
    expect(runtime.directory()).toEqual({
      runtime: { ok: true },
      providers: [{ id: 'github-copilot', kind: 'oauth', name: 'GitHub Copilot', usage: true }],
      accounts: [
        { key: 'github-copilot', displayName: 'GitHub Copilot', suffix: undefined, ...account },
        { key: 'github-copilot-work', displayName: 'GitHub Copilot (work)', suffix: 'work', ...account },
      ],
      attempt: null,
    })
    expect(await host.registered?.listModels('github-copilot-work')).toEqual([
      {
        provider: 'github-copilot-work',
        id: 'github-copilot-m1',
        name: 'GITHUB-COPILOT-M1',
        inputModalities: ['text'],
      },
      {
        provider: 'github-copilot-work',
        id: 'github-copilot-m2',
        name: 'GITHUB-COPILOT-M2',
        inputModalities: ['text'],
      },
    ])
  })

  it('ChatGPT 没有额度适配器，但账号目录下发官方用量页入口', async () => {
    const host = fakeHost()
    host.putAccount('openai', oauthRecord('openai'))
    const runtime = createRuntime(host, [fakeProvider('openai')])
    await runtime.sync()
    expect(runtime.directory().providers).toEqual([
      {
        id: 'openai',
        kind: 'oauth',
        name: 'ChatGPT',
        usage: false,
        usagePage: 'https://chatgpt.com/settings/usage',
      },
    ])
  })

  it('路由键被其他适配器占用时该账号标为冲突：不注册、不拉清单，键释放后重试即注册', async () => {
    const host = fakeHost()
    host.claim('github-copilot')
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    host.putAccount('github-copilot-work', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    // 其他适配器占用的路由仍在宿主的列表里；本插件没有提交它，名字仍是占用方写的。
    expect(host.llm.listProviders()).toEqual([
      { id: 'github-copilot', name: 'github-copilot' },
      { id: 'github-copilot-work', name: 'GitHub Copilot (work)' },
    ])
    expect(runtime.directory().accounts[0]).toMatchObject({ key: 'github-copilot', error: CONFLICT })
    await listed(runtime, 'github-copilot-work')
    expect(runtime.directory().accounts[0]?.models).toBeUndefined()
    // 仍被占用：重试不产生新的注册提交。
    const updates = adaptersUpdated(host)
    runtime.retryConflicts()
    expect(adaptersUpdated(host)).toBe(updates)
    host.release('github-copilot')
    runtime.retryConflicts()
    expect(host.llm.listProviders().map((row) => row.id)).toEqual(['github-copilot-work', 'github-copilot'])
    expect(runtime.directory().accounts[0]?.error).toBeUndefined()
    await listed(runtime, 'github-copilot')
  })

  it('记录删除（退出登录）后路由随之释放', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    await runtime.signOut('github-copilot')
    expect(host.records.has('dsh-subscriptions/github-copilot')).toBe(false)
    expect(host.llm.listProviders()).toEqual([])
    await runtime.sync()
    expect(runtime.directory().accounts).toEqual([])
  })

  it('没有变化的 sync 不重建路由集合', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    const updates = adaptersUpdated(host)
    await runtime.sync()
    await runtime.sync()
    expect(adaptersUpdated(host)).toBe(updates)
  })

  it('界面语言切换后已注册的路由换名重注册，目录同名；语言不变不触发注册提交', async () => {
    const host = fakeHost()
    host.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    // 第二个账号：记录 id 是自动编号的路由键，信封里的 provider 仍是 pi-ai 的 Provider。
    host.putAccount(
      'zai-coding-cn-2',
      zcodeRecord('zai-coding-cn', { accessToken: 't2', profile: { name: '李四' } }),
    )
    const runtime = createRuntime(host, [fakeZcodeProvider('zai-coding-cn')], { language: 'zh' })
    await runtime.sync()
    expect(host.llm.listProviders()).toEqual([
      { id: 'zai-coding-cn', name: '智谱 GLM Coding Plan (user@example.com)' },
      { id: 'zai-coding-cn-2', name: '智谱 GLM Coding Plan (李四)' },
    ])
    expect(runtime.directory()).toMatchObject({
      providers: [{ id: 'zai-coding-cn', name: '智谱 GLM Coding Plan' }],
      accounts: [
        { displayName: '智谱 GLM Coding Plan (user@example.com)', suffix: 'user@example.com' },
        { displayName: '智谱 GLM Coding Plan (李四)', suffix: '李四' },
      ],
    })
    const updates = adaptersUpdated(host)
    runtime.setLanguage('zh')
    expect(adaptersUpdated(host)).toBe(updates)
    runtime.setLanguage('en')
    expect(adaptersUpdated(host)).toBe(updates + 1)
    expect(host.llm.listProviders()).toEqual([
      { id: 'zai-coding-cn', name: 'Zhipu GLM Coding Plan (user@example.com)' },
      { id: 'zai-coding-cn-2', name: 'Zhipu GLM Coding Plan (李四)' },
    ])
    expect(runtime.directory().accounts.map((account) => account.displayName)).toEqual([
      'Zhipu GLM Coding Plan (user@example.com)',
      'Zhipu GLM Coding Plan (李四)',
    ])
  })

  it('重新登录换成别的账号后，已注册的路由换名重注册；仅令牌变化不重建', async () => {
    const host = fakeHost()
    host.putAccount(
      'zai-coding-cn',
      zcodeRecord('zai-coding-cn', { accessToken: 't1', profile: { name: '张三' } }),
    )
    const runtime = createRuntime(host, [fakeZcodeProvider('zai-coding-cn')], { language: 'zh' })
    await runtime.sync()
    expect(host.llm.listProviders()).toEqual([{ id: 'zai-coding-cn', name: '智谱 GLM Coding Plan (张三)' }])
    const updates = adaptersUpdated(host)
    // 同一账号的令牌轮换：路由集合不变。
    host.putAccount(
      'zai-coding-cn',
      zcodeRecord('zai-coding-cn', { accessToken: 't1b', profile: { name: '张三' } }),
    )
    await runtime.sync()
    expect(adaptersUpdated(host)).toBe(updates)
    // 换成另一个账号登录：路由名跟着换。
    host.putAccount(
      'zai-coding-cn',
      zcodeRecord('zai-coding-cn', { accessToken: 't2', profile: { name: '李四' } }),
    )
    await runtime.sync()
    expect(adaptersUpdated(host)).toBe(updates + 1)
    expect(host.llm.listProviders()).toEqual([{ id: 'zai-coding-cn', name: '智谱 GLM Coding Plan (李四)' }])
    expect(runtime.directory().accounts[0]).toMatchObject({
      displayName: '智谱 GLM Coding Plan (李四)',
      suffix: '李四',
    })
  })

  it('没有已注册路由时换语言不触发注册提交；进行中的登录在目录里带上将用的路由名', async () => {
    const host = fakeHost()
    const runtime = createRuntime(
      host,
      [fakeProvider('anthropic', { auth: { oauth: fakeOAuth({ login: hang }) } })],
      { language: 'zh' },
    )
    await runtime.sync()
    const updates = adaptersUpdated(host)
    // 没有已注册的路由：换语言只改名，不触发注册提交。
    runtime.setLanguage('en')
    expect(adaptersUpdated(host)).toBe(updates)
    runtime.startAccount('anthropic')
    expect(runtime.directory()).toMatchObject({
      providers: [{ id: 'anthropic', name: 'Claude Pro/Max' }],
      attempt: { key: 'anthropic', provider: 'anthropic', name: 'Claude Pro/Max' },
    })
    runtime.cancel()
    await settled(runtime)
  })

  it('读记录失败只记日志不抛出；dispose 注销登录流程与路由注册', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    vi.spyOn(host.ctx.credentials, 'listRecords').mockRejectedValueOnce(new Error('disk'))
    await expect(runtime.sync()).resolves.toBeUndefined()
    expect(host.logger.warn).toHaveBeenCalledWith('dsh-subscriptions: reading account records failed: disk')
    await runtime.sync()
    expect(host.flows.size).toBe(1)
    runtime.dispose()
    expect(host.flows.size).toBe(0)
    expect(host.llm.listProviders()).toEqual([])
  })

  it('隐藏模型：listModels 过滤，resolveModel 仍可用；目录带隐藏集与修订号并广播 models-updated', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    await listed(runtime, 'github-copilot')
    expect((await host.registered!.listModels('github-copilot')).map((model) => model.id)).toEqual([
      'github-copilot-m1',
      'github-copilot-m2',
    ])
    expect(runtime.directory().accounts[0]).toMatchObject({ hiddenModels: [], hiddenRevision: 0 })
    const updates = host.emitted.filter((name) => name === 'llm/models-updated').length
    expect(await runtime.setHiddenModels('github-copilot', ['github-copilot-m1'], 0)).toBe(1)
    expect((await host.registered!.listModels('github-copilot')).map((model) => model.id)).toEqual([
      'github-copilot-m2',
    ])
    await expect(host.registered!.resolveModel('github-copilot', 'github-copilot-m1')).resolves.toMatchObject(
      { id: 'github-copilot-m1' },
    )
    expect(runtime.directory().accounts[0]).toMatchObject({
      hiddenModels: ['github-copilot-m1'],
      hiddenRevision: 1,
    })
    expect(host.emitted.filter((name) => name === 'llm/models-updated').length).toBe(updates + 1)
  })

  it('隐藏按账号独立；未知模型、重复 id、旧修订号与未知账号各自被拒绝且不改状态', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    host.putAccount('github-copilot-work', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    await listed(runtime, 'github-copilot')
    await listed(runtime, 'github-copilot-work')
    await runtime.setHiddenModels('github-copilot', ['github-copilot-m1'], 0)
    expect((await host.registered!.listModels('github-copilot-work')).map((model) => model.id)).toEqual([
      'github-copilot-m1',
      'github-copilot-m2',
    ])
    await expect(runtime.setHiddenModels('github-copilot', ['nope'], 1)).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      runtime.setHiddenModels('github-copilot', ['github-copilot-m2', 'github-copilot-m2'], 1),
    ).rejects.toMatchObject({ status: 400 })
    await expect(runtime.setHiddenModels('github-copilot', ['github-copilot-m2'], 0)).rejects.toMatchObject({
      status: 409,
    })
    await expect(runtime.setHiddenModels('nope', [], 0)).rejects.toMatchObject({ status: 404 })
    expect(runtime.directory().accounts[0]).toMatchObject({
      hiddenModels: ['github-copilot-m1'],
      hiddenRevision: 1,
    })
  })
})

describe('登录流程', () => {
  it('OAuth 登录：Provider 事件转成通知，凭据经共享存储写成账号信封，sync 后成为路由', async () => {
    const host = fakeHost()
    const runtime = createRuntime(host, [fakeProvider('anthropic')])
    await runtime.sync()
    expect(runtime.startAccount('anthropic')).toBe('anthropic')
    expect(runtime.directory().attempt).toEqual({
      key: 'anthropic',
      provider: 'anthropic',
      name: 'Claude Pro/Max',
    })
    expect(await settled(runtime)).toEqual([
      {
        kind: 'notice',
        message: '打开此页面完成登录',
        url: 'https://example.test/auth',
        hint: 'openLink',
        seq: 1,
      },
      { kind: 'outcome', status: 'authorized', seq: 2 },
    ])
    expect(host.records.get('dsh-subscriptions/anthropic')).toEqual({
      kind: 'grant',
      payload: {
        v: 1,
        kind: 'oauth',
        provider: 'anthropic',
        credential: { type: 'oauth', access: 'access-1', refresh: 'refresh-1', expires: expect.any(Number) },
      },
    })
    await runtime.sync()
    expect(runtime.directory().attempt).toBeNull()
    expect(host.llm.listProviders()).toEqual([{ id: 'anthropic', name: 'Claude Pro/Max' }])
    expect(host.flows.has(credentialKey('dsh-subscriptions', 'anthropic'))).toBe(true)
  })

  it('问题经 answer 送达流程（空字符串也是应答）；没有挂起问题时 answer 返回 false', async () => {
    const host = fakeHost()
    const login = vi.fn<OAuthAuth['login']>(async (interaction) => {
      const code = await interaction.prompt({
        type: 'manual_code',
        message: '粘贴授权码',
        placeholder: 'code',
      })
      return { type: 'oauth', access: code, refresh: 'r', expires: Date.now() + 3_600_000 }
    })
    const runtime = createRuntime(host, [
      fakeProvider('anthropic', { auth: { oauth: fakeOAuth({ login }) } }),
    ])
    runtime.startAccount('anthropic')
    await prompted(runtime)
    expect(runtime.eventsAfter(0).events.at(-1)).toEqual({
      kind: 'prompt',
      promptId: 1,
      prompt: { kind: 'text', message: '粘贴授权码', placeholder: 'code' },
      seq: 1,
    })
    expect(runtime.answer({ value: '' })).toBe(true)
    expect(runtime.answer({ value: 'again' })).toBe(false)
    expect((await settled(runtime)).map((event) => event.kind)).toEqual(['prompt', 'answered', 'outcome'])
    expect(host.records.get('dsh-subscriptions/anthropic')).toMatchObject({
      payload: { credential: { access: '' } },
    })
  })

  it('拒绝问题以 AuthorizationDeclinedError 退回流程：尝试结算为 cancelled，不落记录，流程随之注销', async () => {
    const host = fakeHost()
    const login = vi.fn<OAuthAuth['login']>(async (interaction) => {
      await interaction.prompt({ type: 'select', message: '选账号', options: [{ id: 'a', label: 'A' }] })
      throw new Error('unreachable')
    })
    const runtime = createRuntime(host, [
      fakeProvider('anthropic', { auth: { oauth: fakeOAuth({ login }) } }),
    ])
    runtime.startAccount('anthropic')
    await prompted(runtime)
    expect(runtime.eventsAfter(0).events.at(-1)).toMatchObject({
      kind: 'prompt',
      prompt: { kind: 'select', message: '选账号', options: [{ id: 'a', label: 'A' }] },
    })
    expect(runtime.answer({ declined: true })).toBe(true)
    await expect(login.mock.results[0]?.value).rejects.toBeInstanceOf(AuthorizationDeclinedError)
    expect((await settled(runtime)).at(-1)).toMatchObject({ kind: 'outcome', status: 'cancelled' })
    expect(host.records.size).toBe(0)
    expect(host.flows.size).toBe(0)
    expect(runtime.directory()).toMatchObject({ accounts: [], attempt: null })
  })

  it('同一时刻只允许一个登录尝试，登录进行中不允许退出登录；取消结算为 cancelled', async () => {
    const host = fakeHost()
    const oauth = fakeOAuth({ login: hang })
    const runtime = createRuntime(host, [
      fakeProvider('anthropic', { auth: { oauth } }),
      fakeProvider('openai', { auth: { oauth } }),
    ])
    await runtime.sync()
    runtime.startAccount('anthropic')
    expect(() => runtime.startAccount('openai')).toThrow('已有登录进行中')
    expect(host.flows.size).toBe(1)
    await expect(runtime.signOut('anthropic')).rejects.toThrow('该账号的登录正在进行中')
    runtime.cancel()
    expect((await settled(runtime)).at(-1)).toEqual({ kind: 'outcome', status: 'cancelled', seq: 1 })
    expect(host.flows.size).toBe(0)
    // 上一次取消后可以立即再次发起。
    runtime.startAccount('openai')
    expect(runtime.attemptKey()).toBe('openai')
    runtime.cancel()
    await settled(runtime)
  })

  it('路由键：避开已有账号与其他适配器占用的键，依次取 <provider>、-2、-3…；未知 Provider 404', async () => {
    const host = fakeHost()
    host.claim('openai-2')
    const oauth = fakeOAuth({ login: hang })
    const runtime = createRuntime(host, [
      fakeProvider('anthropic', { auth: { oauth } }),
      fakeProvider('openai', { auth: { oauth } }),
    ])
    await runtime.sync()
    expect(() => runtime.startAccount('nope')).toThrow(new HttpError(404, 'Provider「nope」不支持账号登录'))
    expect(host.flows.size).toBe(0)
    expect(runtime.startAccount('anthropic')).toBe('anthropic')
    runtime.cancel()
    await settled(runtime)
    expect(host.flows.size).toBe(0)
    host.putAccount('openai', oauthRecord('openai'))
    await runtime.sync()
    // openai-2 被其他适配器占用：跳到 openai-3。
    expect(runtime.startAccount('openai')).toBe('openai-3')
    runtime.cancel()
    await settled(runtime)
    expect(host.flows.size).toBe(1)
    // 已有账号的登录流程不随取消注销。
    runtime.signIn('openai')
    runtime.cancel()
    await settled(runtime)
    expect(host.flows.has(credentialKey('dsh-subscriptions', 'openai'))).toBe(true)
  })

  it('已有账号的登录在别处进行中时拒绝再次发起', async () => {
    const host = fakeHost()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    const runtime = createRuntime(host, [
      fakeProvider('anthropic', { auth: { oauth: fakeOAuth({ login: hang }) } }),
    ])
    await runtime.sync()
    runtime.signIn('anthropic')
    expect(() => runtime.signIn('anthropic')).toThrow('已有登录进行中')
    runtime.cancel()
    await settled(runtime)
  })
})

describe('OpenAI ChatGPT 订阅', () => {
  const deviceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

  it('OAuth 登录把持久化安装 UUID 与应用名作为 LoginOptions 交给 pi-ai', async () => {
    const host = fakeHost()
    const login = vi.fn(fakeOAuth().login)
    const runtime = createRuntime(host, [fakeProvider('openai', { auth: { oauth: fakeOAuth({ login }) } })], {
      deviceId,
    })
    expect(runtime.startAccount('openai')).toBe('openai')
    await settled(runtime)
    expect(login).toHaveBeenCalledTimes(1)
    const options = login.mock.calls[0]?.[1]
    expect(options).toMatchObject({ agentName: 'DeepSeek Harness' })
    expect(options?.getDeviceId?.()).toBe(deviceId)
    expect(host.records.has('dsh-subscriptions/openai')).toBe(true)
  })

  it('非首个账号交给协议实现前还原 model.provider=openai 与固定 API 端点', async () => {
    const host = fakeHost()
    const seen: Array<{ provider: string; baseUrl: string }> = []
    const rejected: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: 'openai-2',
      model: 'gpt-test',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'error',
      errorMessage: 'test response',
      timestamp: Date.now(),
    }
    const family = fakeProvider('openai', {
      baseUrl: 'https://api.openai.com/v1',
      getModels: () => [fakeModel('gpt-test')],
      streamSimple: (model) => {
        seen.push({ provider: model.provider, baseUrl: model.baseUrl })
        const stream = new AssistantMessageEventStream()
        stream.push({ type: 'error', reason: 'error', error: rejected })
        return stream
      },
    })
    host.putAccount('openai-2', oauthRecord('openai'))
    const runtime = createRuntime(host, [family])
    await runtime.sync()
    await listed(runtime, 'openai-2')
    const adapter = host.registered
    if (adapter === undefined) throw new Error('适配器未注册')
    for await (const _chunk of adapter.stream({
      provider: 'openai-2',
      model: 'gpt-test',
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } },
      ],
    } as unknown as GenerateOptions)) {
    }
    expect(seen).toEqual([{ provider: 'openai', baseUrl: 'https://api.openai.com/v1' }])
  })
})

describe('智谱账号', () => {
  const key = 'zai-coding-cn'
  const pat = {
    token: 'pat-1',
    expiresAt: Date.now() + 3_600_000,
    organizationId: 'o',
    projectId: 'p',
    apiKeyId: 'k',
  }
  const effort = (...values: string[]): ModelsDevReasoningOption => ({ type: 'effort', values })
  const devModel = (id: string, extra: Partial<ModelsDevModel> = {}): ModelsDevModel => ({
    id,
    name: `dev ${id}`,
    type: undefined,
    status: undefined,
    reasoning: false,
    reasoningOptions: [],
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: undefined, output: undefined },
    ...extra,
  })
  const devCatalog = (id: string, models: ModelsDevModel[]): ModelsDevCatalog => {
    const provider = { id, name: id, models }
    return { providers: [provider], providerById: new Map([[id, provider]]) }
  }

  function setup(overrides: Partial<Parameters<typeof fakeZcodeProvider>[1]> = {}) {
    const host = fakeHost()
    const listing = vi.fn<typeof fetch>(async () =>
      jsonResponse({ data: [{ id: 'glm-5.3' }, { id: 'glm-5.4' }, { id: 'glm-live' }] }),
    )
    const catalog = devCatalog('zhipuai-coding-plan', [
      devModel('glm-5.3', { name: 'GLM-5.3', reasoning: true }),
      devModel('glm-5.4', {
        name: 'GLM-5.4',
        reasoning: true,
        reasoningOptions: [effort('low', 'high', 'max')],
        limit: { context: 1_000_000, output: 131_072 },
      }),
      devModel('glm-5.2', { status: 'deprecated' }),
    ])
    const provider = fakeZcodeProvider(key, {
      getModels: () => [
        fakeModel('glm-5.3', {
          reasoning: true,
          compat: { supportsReasoningEffort: true, thinkingFormat: 'zai' },
          thinkingLevelMap: { low: 'low', high: 'high' },
        }),
        fakeModel('glm-4.6v'),
      ],
      ...overrides,
    })
    const runtime = createRuntime(host, [provider], { fetch: listing, modelsDev: () => catalog })
    host.putAccount(key, zcodeRecord(key))
    return { host, listing, runtime }
  }

  it('浏览器授权的结果经 session.commit 写成 zcode 信封，账号目录给出用户名', async () => {
    const host = fakeHost()
    const runtime = createRuntime(host, [fakeZcodeProvider(key)])
    vi.mocked(zcodeLogin).mockImplementationOnce(async ({ notify }) => {
      notify({ message: '打开此页面完成智谱授权', url: 'https://zcode.z.ai/oauth/authorize?state=s' })
      return { accessToken: 'zcode-jwt', refreshToken: 'r', profile: { name: '张三' } }
    })
    expect(runtime.startAccount(key)).toBe(key)
    expect(vi.mocked(zcodeLogin).mock.calls[0]?.[0]).toMatchObject({ provider: 'bigmodel' })
    expect(await settled(runtime)).toEqual([
      {
        kind: 'notice',
        message: '打开此页面完成智谱授权',
        url: 'https://zcode.z.ai/oauth/authorize?state=s',
        seq: 1,
      },
      { kind: 'outcome', status: 'authorized', seq: 2 },
    ])
    expect(host.records.get(`dsh-subscriptions/${key}`)).toEqual({
      kind: 'grant',
      payload: {
        v: 1,
        kind: 'zcode',
        provider: key,
        credential: { accessToken: 'zcode-jwt', refreshToken: 'r', profile: { name: '张三' } },
      },
    })
    await runtime.sync()
    expect(runtime.directory().accounts[0]).toMatchObject({
      key,
      provider: key,
      displayName: 'Zhipu GLM Coding Plan (张三)',
      suffix: '张三',
    })
  })

  it('清单 = models.dev 的对话模型经 /models 过滤：pi-ai 认识的沿用其定义，不认识的按同族合成并带推理档位', async () => {
    vi.mocked(issueProjectToken).mockResolvedValue(pat)
    const { host, listing, runtime } = setup()
    await runtime.sync()
    await listed(runtime, key)
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledWith({
      family: 'bigmodel',
      loginToken: 'zcode-token',
      fetch: listing,
    })
    expect(listing.mock.calls[0]?.[0]).toBe('https://open.bigmodel.cn/api/coding/paas/v4/models')
    expect(new Headers(listing.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer pat-1')
    const account = runtime.directory().accounts[0]
    expect(account?.degraded).toBeUndefined()
    // glm-5.2 是 deprecated 不进清单；glm-live 只在接口里、目录没有，不进清单；glm-4.6v 只有内置目录有，不进清单。
    expect(account?.models?.map((model) => [model.id, model.levels])).toEqual([
      ['glm-5.3', ['off', 'minimal', 'low', 'medium', 'high']],
      ['glm-5.4', ['low', 'high', 'max']],
    ])
    expect(host.emitted).toContain('llm/models-updated')
    expect(await host.registered?.listModels(key)).toEqual([
      { provider: key, id: 'glm-5.3', name: 'GLM-5.3', inputModalities: ['text'] },
      { provider: key, id: 'glm-5.4', name: 'GLM-5.4', inputModalities: ['text'] },
    ])
    // 合成模型的档位表抵达宿主的模型选择器。
    expect(await host.registered?.resolveModel(key, 'glm-5.4')).toMatchObject({
      context: { contextWindow: 1_000_000 },
      reasoning: { efforts: [{ id: 'low' }, { id: 'high' }, { id: 'max' }] },
    })
    expect(await runtime.zhipuCredential(key)).toEqual({
      family: 'bigmodel',
      pat: 'pat-1',
      loginToken: 'zcode-token',
    })
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledTimes(1)
  })

  it('PAT 临近过期时带原位置重新签发；登录令牌更换后不复用旧位置', async () => {
    vi.mocked(issueProjectToken).mockResolvedValue({ ...pat, expiresAt: Date.now() + 200_000 })
    const { host, runtime } = setup()
    await runtime.sync()
    await listed(runtime, key)
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledTimes(1)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 100_000)
    await runtime.zhipuCredential(key)
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(issueProjectToken).mock.calls[1]?.[0]).toMatchObject({
      location: { organizationId: 'o', projectId: 'p', apiKeyId: 'k' },
    })
    host.putAccount(key, zcodeRecord(key, { accessToken: 'zcode-jwt-2', profile: { name: '' } }))
    await runtime.sync()
    await runtime.zhipuCredential(key)
    expect(vi.mocked(issueProjectToken).mock.calls.at(-1)?.[0]).toMatchObject({ loginToken: 'zcode-jwt-2' })
    expect(vi.mocked(issueProjectToken).mock.calls.at(-1)?.[0]).not.toHaveProperty('location')
  })

  it('模型请求以 AUTH 失败结束时作废缓存的 PAT，下一次取凭据重新签发', async () => {
    vi.mocked(issueProjectToken).mockResolvedValue(pat)
    const rejected: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: key,
      model: 'glm-5.3',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'error',
      errorMessage: '401 {"error":{"message":"invalid api key"}}',
      timestamp: Date.now(),
    }
    const { host, runtime } = setup({
      streamSimple: () => {
        const stream = new AssistantMessageEventStream()
        stream.push({ type: 'error', reason: 'error', error: rejected })
        return stream
      },
    })
    await runtime.sync()
    await listed(runtime, key)
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledTimes(1)
    const adapter = host.registered
    if (adapter === undefined) throw new Error('适配器未注册')
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: key,
      model: 'glm-5.3',
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } },
      ],
    } as unknown as GenerateOptions)) {
      chunks.push(chunk)
    }
    expect(chunks.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'AUTH' } },
    })
    await runtime.zhipuCredential(key)
    expect(vi.mocked(issueProjectToken)).toHaveBeenCalledTimes(2)
  })
})

describe('OpenCode 账号', () => {
  const key = 'opencode-go'
  const grant = (overrides: Partial<OpenCodeGrant> = {}): OpenCodeGrant => ({
    server: 'https://opencode.ai/console',
    accessToken: 'oc-access-1',
    refreshToken: 'oc-refresh-1',
    expiresAt: Date.now() + 3_600_000,
    accountID: 'user_1',
    email: 'dev@example.com',
    ...overrides,
  })
  const effort = (...values: string[]): ModelsDevReasoningOption => ({ type: 'effort', values })
  const devModel = (id: string, extra: Partial<ModelsDevModel> = {}): ModelsDevModel => ({
    id,
    name: `dev ${id}`,
    type: undefined,
    status: undefined,
    reasoning: false,
    reasoningOptions: [],
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: undefined, output: undefined },
    ...extra,
  })
  const devCatalog = (models: ModelsDevModel[]): ModelsDevCatalog => {
    const provider = { id: key, name: key, models }
    return { providers: [provider], providerById: new Map([[key, provider]]) }
  }

  function setup(
    grantOverrides: Partial<OpenCodeGrant> = {},
    providerOverrides: Partial<Parameters<typeof fakeOpenCodeProvider>[1]> = {},
  ) {
    const host = fakeHost()
    const listing = vi.fn<typeof fetch>(async () =>
      jsonResponse({ data: [{ id: 'glm-5.3' }, { id: 'glm-5.4' }, { id: 'glm-live' }] }),
    )
    const catalog = devCatalog([
      devModel('glm-5.3'),
      devModel('glm-5.4', {
        name: 'GLM-5.4',
        reasoning: true,
        reasoningOptions: [effort('low', 'high')],
        limit: { context: 200_000, output: 32_768 },
      }),
      devModel('glm-5.2', { status: 'deprecated' }),
    ])
    const provider = fakeOpenCodeProvider(key, {
      getModels: () => [
        fakeModel('glm-5.3', { reasoning: true, thinkingLevelMap: { high: 'high' } }),
        fakeModel('glm-4.6v'),
      ],
      ...providerOverrides,
    })
    const runtime = createRuntime(host, [provider], { fetch: listing, modelsDev: () => catalog })
    host.putAccount(key, opencodeRecord(key, grant(grantOverrides)))
    return { host, listing, runtime }
  }

  it('设备授权登录写成 opencode 信封：通知带 openLink 提示，账号目录后缀是登录邮箱', async () => {
    const host = fakeHost()
    const runtime = createRuntime(host, [fakeOpenCodeProvider(key)])
    const signedIn = grant()
    vi.mocked(consoleLogin).mockImplementationOnce(async ({ notify }) => {
      notify({
        message: '打开此页面完成 OpenCode 登录',
        url: 'https://opencode.ai/console/device?user_code=X',
        hint: 'openLink',
      })
      return signedIn
    })
    expect(runtime.startAccount(key)).toBe(key)
    expect(await settled(runtime)).toEqual([
      {
        kind: 'notice',
        message: '打开此页面完成 OpenCode 登录',
        url: 'https://opencode.ai/console/device?user_code=X',
        hint: 'openLink',
        seq: 1,
      },
      { kind: 'outcome', status: 'authorized', seq: 2 },
    ])
    expect(host.records.get(`dsh-subscriptions/${key}`)).toEqual({
      kind: 'grant',
      payload: { v: 1, kind: 'opencode', provider: key, credential: signedIn },
    })
    await runtime.sync()
    expect(runtime.directory().accounts[0]).toMatchObject({
      key,
      provider: key,
      displayName: 'OpenCode Go (dev@example.com)',
      suffix: 'dev@example.com',
    })
    expect(runtime.directory().providers).toEqual([
      { id: 'opencode-go', kind: 'opencode', name: 'OpenCode Go', usage: true },
    ])
  })

  it('临期刷新：过滤接口拿到新令牌，换得的令牌写回凭据记录，有效期内不重复刷新', async () => {
    let refreshCount = 0
    vi.mocked(refreshConsoleToken).mockImplementation(async () => {
      refreshCount += 1
      return {
        accessToken: `oc-access-${refreshCount + 1}`,
        refreshToken: `oc-refresh-${refreshCount + 1}`,
        expiresAt: Date.now() + 3_600_000,
      }
    })
    const { host, listing, runtime } = setup({ expiresAt: Date.now() + 60_000 })
    await runtime.sync()
    await listed(runtime, key)
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledWith({
      server: 'https://opencode.ai/console',
      refreshToken: 'oc-refresh-1',
      fetch: listing,
    })
    expect(listing.mock.calls[0]?.[0]).toBe('https://opencode.ai/inference/v1/models')
    expect(new Headers(listing.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer oc-access-2')
    expect(host.records.get(`dsh-subscriptions/${key}`)).toMatchObject({
      kind: 'grant',
      payload: { kind: 'opencode', credential: { accessToken: 'oc-access-2', refreshToken: 'oc-refresh-2' } },
    })
    // 写回经事件触发 sync，账号信封随后就是新令牌。
    await runtime.sync()
    await host.registered?.listModels(key)
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledTimes(1)
    // 越过提前量窗口后「刷新模型」再刷新一次。
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_500_000)
    await runtime.refreshListing(key)
    await listed(runtime, key)
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledTimes(2)
    expect(new Headers(listing.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer oc-access-3')
  })

  it('模型请求以 AUTH 失败结束时强制刷新，下一次请求换上新令牌', async () => {
    const rejected: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: key,
      model: 'glm-5.3',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'error',
      errorMessage: '401 {"error":{"message":"invalid api key"}}',
      timestamp: Date.now(),
    }
    vi.mocked(refreshConsoleToken).mockResolvedValue({
      accessToken: 'oc-access-2',
      refreshToken: 'oc-refresh-2',
      expiresAt: Date.now() + 3_600_000,
    })
    const { host, runtime } = setup(
      {},
      {
        streamSimple: () => {
          const stream = new AssistantMessageEventStream()
          stream.push({ type: 'error', reason: 'error', error: rejected })
          return stream
        },
      },
    )
    await runtime.sync()
    await listed(runtime, key)
    const adapter = host.registered
    if (adapter === undefined) throw new Error('适配器未注册')
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: key,
      model: 'glm-5.3',
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } },
      ],
    } as unknown as GenerateOptions)) {
      chunks.push(chunk)
    }
    expect(chunks.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'AUTH' } },
    })
    await adapter.listModels(key)
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(refreshConsoleToken).mock.calls[0]?.[0]).toMatchObject({ refreshToken: 'oc-refresh-1' })
  })

  it('刷新被拒按缺凭据处理：模型层拿到空清单，等用户重新登录', async () => {
    vi.mocked(refreshConsoleToken).mockRejectedValue(new Error('OpenCode 登录已失效，请重新登录'))
    const { host, runtime } = setup({ expiresAt: Date.now() + 60_000 })
    await runtime.sync()
    await listed(runtime, key)
    expect(await host.registered?.listModels(key)).toEqual([])
  })

  it('并发取令牌合并为一次刷新（refresh token 不能并发换新）', async () => {
    let release!: () => void
    vi.mocked(refreshConsoleToken).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              accessToken: 'oc-access-2',
              refreshToken: 'oc-refresh-2',
              expiresAt: Date.now() + 3_600_000,
            })
        }),
    )
    const { host, runtime } = setup({ expiresAt: Date.now() + 60_000 })
    await runtime.sync()
    const listing = runtime.refreshListing(key)
    const models = host.registered?.listModels(key)
    release()
    await Promise.all([listing, models])
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledTimes(1)
  })

  it('用量凭据复用登录令牌与已保存的工作区；强制刷新会换票并保留工作区', async () => {
    vi.mocked(refreshConsoleToken).mockResolvedValueOnce({
      accessToken: 'oc-access-2',
      refreshToken: 'oc-refresh-2',
      expiresAt: Date.now() + 3_600_000,
    })
    const { host, runtime } = setup({ orgID: 'wrk_7' })
    await runtime.sync()
    expect(await runtime.opencodeUsageCredential(key)).toEqual({
      accessToken: 'oc-access-1',
      orgID: 'wrk_7',
    })
    expect(vi.mocked(refreshConsoleToken)).not.toHaveBeenCalled()
    expect(await runtime.opencodeUsageCredential(key, true)).toEqual({
      accessToken: 'oc-access-2',
      orgID: 'wrk_7',
    })
    expect(vi.mocked(refreshConsoleToken)).toHaveBeenCalledTimes(1)
    expect(host.records.get(`dsh-subscriptions/${key}`)).toMatchObject({
      kind: 'grant',
      payload: {
        kind: 'opencode',
        credential: {
          accessToken: 'oc-access-2',
          refreshToken: 'oc-refresh-2',
          orgID: 'wrk_7',
        },
      },
    })
  })

  it('旧记录缺工作区时只在唯一工作区下补出，并按 refresh token 记住', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === 'https://opencode.ai/console/api/orgs') return jsonResponse([{ id: 'wrk_7', name: 'Work' }])
      return jsonResponse({ data: [{ id: 'glm-5.3' }] })
    })
    const host = fakeHost()
    host.putAccount(key, opencodeRecord(key, grant()))
    const runtime = createRuntime(host, [fakeOpenCodeProvider(key)], { fetch: fetchMock })
    await runtime.sync()
    expect(await runtime.opencodeUsageCredential(key)).toEqual({
      accessToken: 'oc-access-1',
      orgID: 'wrk_7',
    })
    expect(await runtime.opencodeUsageCredential(key)).toEqual({
      accessToken: 'oc-access-1',
      orgID: 'wrk_7',
    })
    const orgCalls = fetchMock.mock.calls.filter(
      ([input]) => String(input) === 'https://opencode.ai/console/api/orgs',
    )
    expect(orgCalls).toHaveLength(1)
    expect(new Headers(orgCalls[0]?.[1]?.headers).get('authorization')).toBe('Bearer oc-access-1')
  })

  it('旧记录能看到多个工作区时不猜归属；列表接口失败带上真实原因', async () => {
    const fetchMultiple = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === 'https://opencode.ai/console/api/orgs')
        return jsonResponse([
          { id: 'wrk_7', name: 'One' },
          { id: 'wrk_8', name: 'Two' },
        ])
      return jsonResponse({ data: [{ id: 'glm-5.3' }] })
    })
    const host = fakeHost()
    host.putAccount(key, opencodeRecord(key, grant()))
    const runtime = createRuntime(host, [fakeOpenCodeProvider(key)], { fetch: fetchMultiple })
    await runtime.sync()
    expect(await runtime.opencodeUsageCredential(key)).toEqual({
      accessToken: 'oc-access-1',
      orgID: undefined,
    })

    const fetchBroken = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === 'https://opencode.ai/console/api/orgs')
        return new Response('down', { status: 503 })
      return jsonResponse({ data: [{ id: 'glm-5.3' }] })
    })
    const otherHost = fakeHost()
    otherHost.putAccount(key, opencodeRecord(key, grant()))
    const other = createRuntime(otherHost, [fakeOpenCodeProvider(key)], { fetch: fetchBroken })
    await other.sync()
    await expect(other.opencodeUsageCredential(key)).rejects.toThrow(
      '读取 OpenCode 工作区失败：OpenCode Console 工作区列表返回 HTTP 503',
    )
  })
})

describe('模型清单降级与刷新', () => {
  const devModel = (id: string, extra: Partial<ModelsDevModel> = {}): ModelsDevModel => ({
    id,
    name: `dev ${id}`,
    type: undefined,
    status: undefined,
    reasoning: false,
    reasoningOptions: [],
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: 4096, output: 1024 },
    ...extra,
  })
  const devCatalog = (id: string, models: ModelsDevModel[]): ModelsDevCatalog => {
    const provider: ModelsDevProvider = { id, name: id, models }
    return { providers: [provider], providerById: new Map([[id, provider]]) }
  }
  const openrouter = () => devCatalog('openrouter', [devModel('openrouter-m3', { name: 'OR Extra' })])
  const failing = vi.fn<typeof fetch>(async () => jsonResponse({ error: 'down' }, 503))
  const accountOf = (runtime: AccountRuntime, key: string) =>
    runtime.directory().accounts.find((account) => account.key === key)

  beforeEach(() => {
    failing.mockClear()
  })

  it('目录未就绪：已映射的 Provider 用内置目录兜底并带镜像原因，接口 id 仍约束成员', async () => {
    const host = fakeHost()
    host.putAccount('openrouter', oauthRecord('openrouter'))
    const runtime = createRuntime(host, [fakeProvider('openrouter')], {
      modelsDevError: () => 'models.dev 返回 HTTP 503',
      fetch: failing,
    })
    await runtime.sync()
    await listed(runtime, 'openrouter')
    // 已映射且有模型列表接口的 Provider 仍会尝试接口；接口失败则不过滤。
    expect(failing).toHaveBeenCalledTimes(1)
    expect(accountOf(runtime, 'openrouter')).toMatchObject({
      degraded: { code: 'catalog_unavailable', detail: 'models.dev 返回 HTTP 503' },
      models: [{ id: 'openrouter-m1' }, { id: 'openrouter-m2' }],
    })
  })

  it('目录里没有可选的对话模型：暂用内置目录并带 catalog_empty', async () => {
    const host = fakeHost()
    host.putAccount('xai', oauthRecord('xai'))
    const runtime = createRuntime(host, [fakeProvider('xai')], {
      fetch: failing,
      modelsDev: () =>
        devCatalog('xai', [
          devModel('grok-imagine-image', {
            type: 'image',
            modalities: { input: ['text'], output: ['image'] },
          }),
          devModel('grok-4.1', { status: 'deprecated' }),
        ]),
    })
    await runtime.sync()
    await listed(runtime, 'xai')
    expect(accountOf(runtime, 'xai')).toMatchObject({
      degraded: { code: 'catalog_empty', detail: undefined },
      models: [{ id: 'xai-m1' }, { id: 'xai-m2' }],
    })
  })

  it('模型列表接口失败回退到目录、不标降级；接口 id 与目录对不上时也回退到目录', async () => {
    const host = fakeHost()
    host.putAccount('openrouter', oauthRecord('openrouter'))
    const runtime = createRuntime(host, [fakeProvider('openrouter')], {
      modelsDev: () => openrouter(),
      fetch: failing,
    })
    await runtime.sync()
    await listed(runtime, 'openrouter')
    // OAuth 账号的过滤请求带 Provider 的访问令牌。
    expect(failing.mock.calls[0]?.[0]).toBe('https://openrouter.test/v1/models')
    expect(new Headers(failing.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer stored')
    expect(host.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('model list for "openrouter" could not be fetched; falling back'),
    )
    expect(accountOf(runtime, 'openrouter')?.degraded).toBeUndefined()
    expect(accountOf(runtime, 'openrouter')?.models?.map((model) => [model.id, model.name])).toEqual([
      ['openrouter-m3', 'OR Extra'],
    ])

    const bare = fakeHost()
    bare.putAccount('openrouter', oauthRecord('openrouter'))
    const mismatched = vi.fn<typeof fetch>(async () =>
      jsonResponse({ data: [{ id: 'nothing-in-the-catalog' }] }),
    )
    const unfiltered = createRuntime(bare, [fakeProvider('openrouter')], {
      modelsDev: () => openrouter(),
      fetch: mismatched,
    })
    await unfiltered.sync()
    await listed(unfiltered, 'openrouter')
    expect(accountOf(unfiltered, 'openrouter')?.degraded).toBeUndefined()
    expect(accountOf(unfiltered, 'openrouter')?.models?.map((model) => model.id)).toEqual(['openrouter-m3'])
  })

  it('Copilot 的过滤请求带 Provider 内置模型的请求头', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const listing = vi.fn<typeof fetch>(async () => jsonResponse({ data: [{ id: 'github-copilot-m1' }] }))
    const runtime = createRuntime(
      host,
      [
        fakeProvider('github-copilot', {
          getModels: () => [
            fakeModel('github-copilot-m1', { headers: { 'Editor-Version': 'vscode/1.107.0' } }),
          ],
        }),
      ],
      {
        modelsDev: () =>
          devCatalog('github-copilot', [devModel('github-copilot-m1'), devModel('github-copilot-m2')]),
        fetch: listing,
      },
    )
    await runtime.sync()
    await listed(runtime, 'github-copilot')
    const headers = new Headers(listing.mock.calls[0]?.[1]?.headers)
    expect(headers.get('authorization')).toBe('Bearer stored')
    expect(headers.get('editor-version')).toBe('vscode/1.107.0')
    expect(accountOf(runtime, 'github-copilot')?.models?.map((model) => model.id)).toEqual([
      'github-copilot-m1',
    ])
  })

  it('有模型列表接口时接口 id 决定成员、models.dev 决定模型信息：pi-ai 已知模型也取目录名称', async () => {
    const host = fakeHost()
    host.putAccount('openrouter', oauthRecord('openrouter'))
    const listing = vi.fn<typeof fetch>(async () =>
      jsonResponse({ data: [{ id: 'openrouter-m1' }, { id: 'openrouter-live-only' }] }),
    )
    const runtime = createRuntime(host, [fakeProvider('openrouter')], {
      modelsDev: () =>
        devCatalog('openrouter', [
          devModel('openrouter-m1', { name: 'Catalog Name', limit: { context: 1234, output: 567 } }),
          devModel('openrouter-m2', { name: 'Catalog Other' }),
        ]),
      fetch: listing,
    })
    await runtime.sync()
    await listed(runtime, 'openrouter')
    expect(accountOf(runtime, 'openrouter')).toMatchObject({
      degraded: undefined,
      models: [{ id: 'openrouter-m1', name: 'Catalog Name', contextWindow: 1234, maxTokens: 567 }],
    })
  })

  it('没有模型列表接口时直接用 models.dev 的数据，不发列表请求', async () => {
    const host = fakeHost()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    const listing = vi.fn<typeof fetch>(async () => jsonResponse({ data: [] }))
    const runtime = createRuntime(host, [fakeProvider('anthropic')], {
      modelsDev: () => devCatalog('anthropic', [devModel('anthropic-m1', { name: 'Catalog Name' })]),
      fetch: listing,
    })
    await runtime.sync()
    await listed(runtime, 'anthropic')
    expect(listing).not.toHaveBeenCalled()
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      degraded: undefined,
      models: [{ id: 'anthropic-m1', name: 'Catalog Name' }],
    })
  })

  it('models.dev 没有数据时用 pi-ai 内置目录兜底，模型列表接口的 id 仍约束成员', async () => {
    const host = fakeHost()
    host.putAccount('openrouter', oauthRecord('openrouter'))
    const listing = vi.fn<typeof fetch>(async () => jsonResponse({ data: [{ id: 'openrouter-m2' }] }))
    const runtime = createRuntime(host, [fakeProvider('openrouter')], { fetch: listing })
    await runtime.sync()
    await listed(runtime, 'openrouter')
    expect(accountOf(runtime, 'openrouter')).toMatchObject({
      degraded: { code: 'catalog_unavailable' },
      models: [{ id: 'openrouter-m2' }],
    })
  })

  it('目录快照变化后 reloadListings 重建清单并广播', async () => {
    let current: ModelsDevCatalog | null = null
    const host = fakeHost()
    host.putAccount('xai', oauthRecord('xai'))
    const runtime = createRuntime(host, [fakeProvider('xai')], {
      fetch: failing,
      modelsDev: () => current,
    })
    await runtime.sync()
    await listed(runtime, 'xai')
    expect(accountOf(runtime, 'xai')?.degraded).toMatchObject({ code: 'catalog_unavailable' })
    current = devCatalog('xai', [devModel('xai-m3')])
    const updates = () => host.emitted.filter((name) => name === 'llm/models-updated').length
    const before = updates()
    await runtime.reloadListings()
    expect(accountOf(runtime, 'xai')).toMatchObject({
      degraded: undefined,
      models: [{ id: 'xai-m3', name: 'dev xai-m3' }],
    })
    expect(updates()).toBe(before + 1)
  })

  it('refreshListing 重新过滤，未知账号 404；清单超过保质期后下一次请求前自动重拉', async () => {
    const listing = vi.fn<typeof fetch>(async () => jsonResponse({ data: [{ id: 'openrouter-m3' }] }))
    const host = fakeHost()
    host.putAccount('openrouter', oauthRecord('openrouter'))
    const runtime = createRuntime(host, [fakeProvider('openrouter')], {
      modelsDev: () => openrouter(),
      fetch: listing,
    })
    await runtime.sync()
    await listed(runtime, 'openrouter')
    expect(listing).toHaveBeenCalledTimes(1)
    await runtime.refreshListing('openrouter')
    expect(listing).toHaveBeenCalledTimes(2)
    await expect(runtime.refreshListing('nope')).rejects.toMatchObject({ status: 404 })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000)
    await host.registered?.listModels('openrouter')
    await vi.waitFor(() => expect(listing).toHaveBeenCalledTimes(3))
  })

  it('清单移除模型后清理失效隐藏偏好，恢复的模型不再自动隐藏；写入只接受当前清单模型', async () => {
    let current = devCatalog('anthropic', [devModel('anthropic-m1'), devModel('anthropic-m2')])
    const host = fakeHost()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    const hidden = new HiddenModelsStore(memoryHiddenTable())
    const runtime = createRuntime(host, [fakeProvider('anthropic')], {
      modelsDev: () => current,
      hiddenModels: hidden,
    })
    await runtime.sync()
    await listed(runtime, 'anthropic')
    expect(await runtime.setHiddenModels('anthropic', ['anthropic-m1', 'anthropic-m2'], 0)).toBe(1)
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      hiddenModels: ['anthropic-m1', 'anthropic-m2'],
      hiddenRevision: 1,
    })
    current = devCatalog('anthropic', [devModel('anthropic-m1')])
    await runtime.refreshListing('anthropic')
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      models: [{ id: 'anthropic-m1' }],
      hiddenModels: ['anthropic-m1'],
      hiddenRevision: 2,
    })
    expect(hidden.get('anthropic')).toEqual({ models: ['anthropic-m1'], revision: 2 })
    expect((await host.registered!.listModels('anthropic')).map((model) => model.id)).toEqual([])
    await expect(
      runtime.setHiddenModels('anthropic', ['anthropic-m1', 'anthropic-m2'], 2),
    ).rejects.toMatchObject({ status: 400 })
    current = devCatalog('anthropic', [devModel('anthropic-m1'), devModel('anthropic-m2')])
    await runtime.refreshListing('anthropic')
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      models: [{ id: 'anthropic-m1' }, { id: 'anthropic-m2' }],
      hiddenModels: ['anthropic-m1'],
      hiddenRevision: 2,
    })
    expect((await host.registered!.listModels('anthropic')).map((model) => model.id)).toEqual([
      'anthropic-m2',
    ])
  })

  it('降级兜底清单不清理隐藏偏好：目录只下发当前清单内的隐藏项，正常清单恢复后重新生效', async () => {
    let current: ModelsDevCatalog | null = devCatalog('anthropic', [
      devModel('anthropic-m1'),
      devModel('anthropic-m2'),
      devModel('anthropic-m3'),
    ])
    const host = fakeHost()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    const hidden = new HiddenModelsStore(memoryHiddenTable())
    const runtime = createRuntime(host, [fakeProvider('anthropic')], {
      modelsDev: () => current,
      hiddenModels: hidden,
      modelsDevError: () => 'models.dev 暂时不可用',
    })
    await runtime.sync()
    await listed(runtime, 'anthropic')
    expect(await runtime.setHiddenModels('anthropic', ['anthropic-m2', 'anthropic-m3'], 0)).toBe(1)
    current = null
    await runtime.refreshListing('anthropic')
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      models: [{ id: 'anthropic-m1' }, { id: 'anthropic-m2' }],
      degraded: { code: 'catalog_unavailable', detail: 'models.dev 暂时不可用' },
      hiddenModels: ['anthropic-m2'],
      hiddenRevision: 1,
    })
    expect(hidden.get('anthropic')).toEqual({ models: ['anthropic-m2', 'anthropic-m3'], revision: 1 })
    current = devCatalog('anthropic', [
      devModel('anthropic-m1'),
      devModel('anthropic-m2'),
      devModel('anthropic-m3'),
    ])
    await runtime.refreshListing('anthropic')
    expect(accountOf(runtime, 'anthropic')).toMatchObject({
      degraded: undefined,
      hiddenModels: ['anthropic-m2', 'anthropic-m3'],
      hiddenRevision: 1,
    })
  })
})

describe('默认推理档', () => {
  const fullLevels = {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  }
  const cappedLevels = {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: null,
  }

  it('zcode 账号：provider 级默认档取全系共同最高档（uniform = max），无档位请求不再落到 off', async () => {
    const host = fakeHost()
    host.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    const runtime = createRuntime(host, [
      fakeZcodeProvider('zai-coding-cn', {
        getModels: () => [
          fakeModel('glm-a', { reasoning: true, thinkingLevelMap: fullLevels }),
          fakeModel('glm-b', { reasoning: true, thinkingLevelMap: fullLevels }),
        ],
      }),
    ])
    await runtime.sync()
    expect(await host.registered!.resolveModel('zai-coding-cn', 'glm-a')).toMatchObject({
      reasoning: { defaultEffort: 'max' },
    })
    expect(await host.registered!.resolveModel('zai-coding-cn', 'glm-b')).toMatchObject({
      reasoning: { defaultEffort: 'max' },
    })
    // 混合最高档（一个模型封顶 high）：provider 级退到共同档 high，两个模型都合法。
    const cappedHost = fakeHost()
    cappedHost.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    const cappedRuntime = createRuntime(cappedHost, [
      fakeZcodeProvider('zai-coding-cn', {
        getModels: () => [
          fakeModel('glm-a', { reasoning: true, thinkingLevelMap: fullLevels }),
          fakeModel('glm-b', { reasoning: true, thinkingLevelMap: cappedLevels }),
        ],
      }),
    ])
    await cappedRuntime.sync()
    expect(await cappedHost.registered!.resolveModel('zai-coding-cn', 'glm-a')).toMatchObject({
      reasoning: { defaultEffort: 'high' },
    })
    expect(await cappedHost.registered!.resolveModel('zai-coding-cn', 'glm-b')).toMatchObject({
      reasoning: { defaultEffort: 'high' },
    })
  })

  it('oauth 账号：不设 provider 级值，adapter 出口按各模型最高档改写默认', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [
      fakeProvider('github-copilot', {
        getModels: () => [
          fakeModel('cop-a', { reasoning: true, thinkingLevelMap: fullLevels }),
          fakeModel('cop-b', { reasoning: true, thinkingLevelMap: cappedLevels }),
        ],
      }),
    ])
    await runtime.sync()
    expect(await host.registered!.resolveModel('github-copilot', 'cop-a')).toMatchObject({
      reasoning: { defaultEffort: 'max' },
    })
    expect(await host.registered!.resolveModel('github-copilot', 'cop-b')).toMatchObject({
      reasoning: { defaultEffort: 'high' },
    })
  })

  it('不推理的模型没有默认档', async () => {
    const host = fakeHost()
    host.putAccount('github-copilot', oauthRecord('github-copilot'))
    const runtime = createRuntime(host, [fakeProvider('github-copilot')])
    await runtime.sync()
    const resolved = await host.registered!.resolveModel('github-copilot', 'github-copilot-m1')
    expect(resolved.reasoning).toBeUndefined()
  })
})

describe('pi-ai 登录事件转写', () => {
  it('auth_url 没有说明时带 openLink 提示，有说明原样展示；device_code 带 enterCode 提示', () => {
    const notices: AuthorizationNotice[] = []
    const session = {
      notify: (notice: AuthorizationNotice) => notices.push(notice),
    } satisfies Pick<AuthorizationSession, 'notify'>
    notifyPiAiEvent({ type: 'auth_url', url: 'https://a.test' }, session)
    notifyPiAiEvent({ type: 'auth_url', url: 'https://a.test', instructions: 'Open A' }, session)
    notifyPiAiEvent(
      { type: 'device_code', userCode: 'ABCD', verificationUri: 'https://d.test', intervalSeconds: 5 },
      session,
    )
    notifyPiAiEvent({ type: 'info', message: 'hi', links: [{ url: 'https://l.test', label: 'L' }] }, session)
    notifyPiAiEvent({ type: 'progress', message: 'half' }, session)
    expect(notices).toEqual([
      { message: '打开此页面完成登录', url: 'https://a.test', hint: 'openLink' },
      { message: 'Open A', url: 'https://a.test' },
      { message: '在验证页面输入此设备码完成登录', url: 'https://d.test', code: 'ABCD', hint: 'enterCode' },
      { message: 'hi', url: 'https://l.test' },
      { message: 'half' },
    ])
  })

  it('问题转交保留 signal 与选项，manual_code 归为 text', () => {
    const controller = new AbortController()
    expect(
      restatePiAiPrompt({
        type: 'select',
        message: '?',
        options: [{ id: 'a', label: 'A' }],
        signal: controller.signal,
      }),
    ).toEqual({ signal: controller.signal, kind: 'select', message: '?', options: [{ id: 'a', label: 'A' }] })
    expect(restatePiAiPrompt({ type: 'manual_code', message: 'paste', placeholder: 'x' })).toEqual({
      kind: 'text',
      message: 'paste',
      placeholder: 'x',
    })
    expect(restatePiAiPrompt({ type: 'secret', message: 's' })).toEqual({ kind: 'secret', message: 's' })
  })
})

describe('智谱 web provider', () => {
  it('sync 后每个国内智谱账号注册一对 provider（id 内嵌路由键、标题带用户名），退出登录即注销', async () => {
    const host = fakeHost()
    host.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    host.putAccount('zai-coding-cn-2', zcodeRecord('zai-coding-cn'))
    const runtime = createRuntime(host, [fakeZcodeProvider('zai-coding-cn')], { web: host.web })
    await runtime.sync()
    expect([...host.web.search.keys()]).toEqual([
      'zhipu-search:zai-coding-cn',
      'zhipu-search:zai-coding-cn-2',
    ])
    expect(host.web.search.get('zhipu-search:zai-coding-cn')?.title).toBe(
      'Zhipu Web Search (user@example.com)',
    )
    expect(host.web.fetch.get('zhipu-fetch:zai-coding-cn-2')?.title).toBe(
      'Zhipu Web Reader (user@example.com)',
    )
    await runtime.signOut('zai-coding-cn-2')
    expect([...host.web.search.keys()]).toEqual(['zhipu-search:zai-coding-cn'])
  })

  it('国际 zai 账号不注册（MCP 端点仅验证过国内侧），重登换用户名后注销重注册', async () => {
    const host = fakeHost()
    host.putAccount('zai', zcodeRecord('zai'))
    const runtime = createRuntime(host, [fakeZcodeProvider('zai')], { web: host.web })
    await runtime.sync()
    expect(host.web.search.size).toBe(0)
    expect(host.web.fetch.size).toBe(0)

    const cnHost = fakeHost()
    cnHost.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    const cnRuntime = createRuntime(cnHost, [fakeZcodeProvider('zai-coding-cn')], { web: cnHost.web })
    await cnRuntime.sync()
    const first = cnHost.web.search.get('zhipu-search:zai-coding-cn')
    expect(first?.title).toBe('Zhipu Web Search (user@example.com)')
    cnHost.putAccount(
      'zai-coding-cn',
      zcodeRecord('zai-coding-cn', { accessToken: 'zcode-token', profile: { name: 'other' } }),
    )
    await cnRuntime.sync()
    expect(cnHost.web.search.get('zhipu-search:zai-coding-cn')?.title).toBe('Zhipu Web Search (other)')
    expect(cnHost.web.search.get('zhipu-search:zai-coding-cn')).not.toBe(first)
  })

  it('界面语言切换换标题；无 web 服务时对账整体缺席', async () => {
    const host = fakeHost()
    host.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    const runtime = createRuntime(host, [fakeZcodeProvider('zai-coding-cn')], { web: host.web })
    await runtime.sync()
    runtime.setLanguage('zh')
    expect(host.web.search.get('zhipu-search:zai-coding-cn')?.title).toBe('智谱联网搜索 (user@example.com)')
    expect(host.web.fetch.get('zhipu-fetch:zai-coding-cn')?.title).toBe('智谱网页阅读 (user@example.com)')

    const plainHost = fakeHost()
    plainHost.putAccount('zai-coding-cn', zcodeRecord('zai-coding-cn'))
    const plainRuntime = createRuntime(plainHost, [fakeZcodeProvider('zai-coding-cn')])
    await plainRuntime.sync()
    expect(plainRuntime.directory().accounts).toHaveLength(1)
  })
})
