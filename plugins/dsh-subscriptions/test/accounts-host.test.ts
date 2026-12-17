import type { IncomingMessage, ServerResponse } from 'node:http'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { isExpectedHost } from '@dsh-plugins/shared/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index'
import { ACCOUNTS_PATH, LOCALE_PATH, USAGE_PATH } from '../src/accounts/wire'
import type { AccountsDirectoryWire } from '../src/accounts/wire'
import { fakeHost, oauthRecord, zcodeRecord } from './accounts-harness'
import type { FakeHost } from './accounts-harness'

// 镜像替身：快照与 onChange 由测试驱动，验证「快照变化 → 清单重建」的装配。
const mirrorState = vi.hoisted(() => ({
  instances: [] as Array<{ onChange?: () => void }>,
  snapshot: { body: null as Buffer | null, etag: null as string | null, lastError: null as string | null },
}))

vi.mock('../src/mirror', () => ({
  CatalogMirror: class {
    constructor(options: { onChange?: () => void }) {
      mirrorState.instances.push(options)
    }
    loadPersisted() {
      return Promise.resolve()
    }
    start() {}
    stop() {}
    snapshot() {
      return { ...mirrorState.snapshot }
    }
  },
}))

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
interface RequestOptions {
  body?: unknown
  host?: string
  /** 跨站标记：sec-fetch-site 为 cross-site 的 POST 必须被拒绝。 */
  crossSite?: boolean
}

/** 装配插件：seams=false 时宿主缺少 llm / credentials / authorization / storageDomain，运行时不启动。 */
function setup(options: { seams?: boolean } = {}) {
  const host = fakeHost()
  const handlers = new Map<string, Handler>()
  const disposers: Array<() => unknown> = []
  const ctx = {
    logger: host.logger,
    effect: (register: () => unknown) => {
      const dispose = register()
      if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
    },
    inject: (_deps: string[], callback: (scoped: unknown) => void) => {
      if (options.seams === false) return
      callback(host.ctx)
    },
    webServer: {
      host: '127.0.0.1',
      register: ({ path, handler }: { path: string; handler: Handler }) => {
        handlers.set(path, handler)
        return () => handlers.delete(path)
      },
    },
  }
  apply(ctx as never)
  const request = async (method: string, url: string, options: RequestOptions = {}) => {
    const handler = handlers.get(url.split('?')[0] ?? '')
    if (handler === undefined) throw new Error(`路由未注册：${url}`)
    const chunks = options.body === undefined ? [] : [Buffer.from(JSON.stringify(options.body))]
    const req = {
      method,
      url,
      headers: {
        host: options.host ?? '127.0.0.1:19387',
        ...(options.crossSite ? { 'sec-fetch-site': 'cross-site' } : {}),
      },
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) {
          yield chunk
          await Promise.resolve()
        }
      },
    } as unknown as IncomingMessage
    const captured = { status: 0, body: undefined as unknown }
    const res = {
      writeHead: (status: number) => {
        captured.status = status
      },
      end: (data?: Buffer) => {
        if (data) captured.body = JSON.parse(data.toString()) as unknown
      },
    } as unknown as ServerResponse
    await handler(req, res)
    return captured
  }
  const dispose = () => disposers.forEach((dispose) => dispose())
  return { host, request, handlers, dispose }
}

async function ready(request: ReturnType<typeof setup>['request']) {
  await vi.waitFor(async () => {
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      status: 200,
      body: { runtime: { ok: true } },
    })
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  mirrorState.instances.length = 0
  mirrorState.snapshot = { body: null, etag: null, lastError: null }
})

describe('host bridge guards', () => {
  it('只允许 webServer 监听地址，端口可不同', () => {
    expect(isExpectedHost({ headers: { host: '127.0.0.1:3080' } } as IncomingMessage, '127.0.0.1')).toBe(true)
    expect(isExpectedHost({ headers: { host: '127.0.0.1:9999' } } as IncomingMessage, '127.0.0.1')).toBe(true)
    expect(isExpectedHost({ headers: { host: 'localhost:3080' } } as IncomingMessage, '127.0.0.1')).toBe(true)
    expect(isExpectedHost({ headers: { host: '[::1]:3080' } } as IncomingMessage, '127.0.0.1')).toBe(true)
    expect(isExpectedHost({ headers: { host: '127.0.0.2:3080' } } as IncomingMessage, 'localhost')).toBe(true)
    expect(isExpectedHost({ headers: { host: '192.168.1.20:3080' } } as IncomingMessage, '127.0.0.1')).toBe(
      false,
    )
    expect(isExpectedHost({ headers: { host: 'user@127.0.0.1' } } as IncomingMessage, '127.0.0.1')).toBe(
      false,
    )
  })
})

describe('账号 HTTP 面', () => {
  it('拒绝错误 Host、跨站 POST 与方法不符的请求', async () => {
    const { request } = setup({ seams: false })
    for (const [method, url, options] of [
      ['GET', ACCOUNTS_PATH, { host: 'example.com' }],
      ['GET', USAGE_PATH, { host: 'example.com' }],
      ['POST', ACCOUNTS_PATH, { host: 'example.com' }],
      ['POST', `${ACCOUNTS_PATH}/sign-in`, { crossSite: true, body: { key: 'x' } }],
      ['POST', `${ACCOUNTS_PATH}/hidden-models`, { crossSite: true, body: {} }],
      ['DELETE', ACCOUNTS_PATH, {}],
      ['POST', `${ACCOUNTS_PATH}/events`, { body: {} }],
      ['GET', LOCALE_PATH, {}],
      ['POST', LOCALE_PATH, { host: 'example.com', body: { language: 'zh' } }],
      ['POST', LOCALE_PATH, { crossSite: true, body: { language: 'zh' } }],
    ] as const) {
      expect(await request(method, url, options)).toMatchObject({ status: 403, body: { error: 'forbidden' } })
    }
  })

  it('请求形状错误给 400：缺 provider、缺 key、应答不是 { value } 或 { declined }', async () => {
    const { request } = setup({ seams: false })
    expect(await request('POST', ACCOUNTS_PATH, { body: {} })).toMatchObject({
      status: 400,
      body: { error: '缺少 provider' },
    })
    expect(await request('POST', `${ACCOUNTS_PATH}/sign-in`, { body: {} })).toMatchObject({
      status: 400,
      body: { error: '缺少 key' },
    })
    expect(await request('POST', `${ACCOUNTS_PATH}/answer`, { body: {} })).toMatchObject({
      status: 400,
      body: { error: '应答必须是 { value } 或 { declined: true }' },
    })
    expect(await request('GET', `${USAGE_PATH}`)).toMatchObject({ status: 400, body: { error: '缺少 key' } })
    expect(await request('POST', ACCOUNTS_PATH)).toMatchObject({ status: 400 })
    for (const body of [{}, { language: 1 }, { language: 'zh; drop' }]) {
      expect(await request('POST', LOCALE_PATH, { body })).toMatchObject({
        status: 400,
        body: { error: 'language 必须是语言标签（如 zh、en）' },
      })
    }
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: 'anthropic', models: 'x', revision: 0 },
      }),
    ).toMatchObject({ status: 400, body: { error: 'models 必须是非空模型 id 的数组' } })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: 'anthropic', models: [''], revision: 0 },
      }),
    ).toMatchObject({ status: 400, body: { error: 'models 必须是非空模型 id 的数组' } })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: 'anthropic', models: [], revision: -1 },
      }),
    ).toMatchObject({ status: 400, body: { error: 'revision 必须是非负整数' } })
  })

  it('宿主缺少依赖服务时各接口给出 503 与原因，不抛未捕获异常', async () => {
    const { request } = setup({ seams: false })
    const reason = '宿主缺少 llm / credentials / authorization / storageDomain 服务，账号运行时未启动'
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({ status: 503, body: { error: reason } })
    expect(await request('POST', ACCOUNTS_PATH, { body: { provider: 'github-copilot' } })).toMatchObject({
      status: 503,
      body: { error: reason },
    })
    expect(await request('GET', `${ACCOUNTS_PATH}/events?after=0`)).toMatchObject({
      status: 503,
      body: { error: reason },
    })
    expect(await request('GET', `${USAGE_PATH}?key=x`)).toMatchObject({
      status: 503,
      body: { error: '账号运行时尚未就绪' },
    })
    // 界面语言上报不依赖运行时：照常记下，留给运行时就绪时生效。
    expect(await request('POST', LOCALE_PATH, { body: { language: 'zh' } })).toEqual({
      status: 200,
      body: { ok: true, changed: true },
    })
  })
})

describe('插件装配', () => {
  it('依赖齐备后运行时就绪：Provider 目录来自 pi-ai，智谱两个 Provider 走 zcode 登录', async () => {
    const { request } = setup()
    await ready(request)
    const providers = (await request('GET', ACCOUNTS_PATH)).body as {
      providers: { id: string; kind: string }[]
    }
    expect(providers.providers).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'github-copilot', kind: 'oauth' })]),
    )
    expect(
      providers.providers
        .filter((provider) => provider.kind === 'zcode')
        .map((provider) => provider.id)
        .sort(),
    ).toEqual(['zai', 'zai-coding-cn'])
    expect(providers.providers.some((provider) => provider.id === 'anthropic')).toBe(true)
    expect(providers.providers.some((provider) => provider.id === 'deepseek')).toBe(false)
  })

  it('凭据记录事件触发同步：账号出现在目录里，路由随之注册', async () => {
    const { host, request } = setup()
    await ready(request)
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await host.ctx.emit('credentials/record-updated', credentialKey('dsh-subscriptions', 'anthropic'))
    await vi.waitFor(() =>
      expect(host.llm.listProviders()).toEqual([expect.objectContaining({ id: 'anthropic' })]),
    )
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      body: { accounts: [{ key: 'anthropic', provider: 'anthropic' }] },
    })
    // 其他插件的记录事件不触发同步。
    const before = host.logger.warn.mock.calls.length
    await host.ctx.emit('credentials/record-updated', credentialKey('llm-pi-ai', 'anthropic'))
    expect(host.logger.warn.mock.calls.length).toBe(before)
  })

  it('界面语言上报：运行时就绪前先记下、就绪后按它取名；语言变化时已注册的路由换名', async () => {
    const { host, request } = setup()
    expect(await request('POST', LOCALE_PATH, { body: { language: 'zh' } })).toEqual({
      status: 200,
      body: { ok: true, changed: true },
    })
    // zh-CN 与 zh 是同一种取名语言：不重复通知换名。
    expect(await request('POST', LOCALE_PATH, { body: { language: 'zh-CN' } })).toEqual({
      status: 200,
      body: { ok: true, changed: false },
    })
    await ready(request)
    // 智谱账号的路由名带登录用户名，随界面语言一起换。
    host.putAccount(
      'zai-coding-cn',
      zcodeRecord('zai-coding-cn', { accessToken: 't', profile: { name: '张三' } }),
    )
    await host.ctx.emit('credentials/record-updated', credentialKey('dsh-subscriptions', 'zai-coding-cn'))
    await vi.waitFor(() =>
      expect(host.llm.listProviders()).toEqual([
        { id: 'zai-coding-cn', name: '智谱 GLM Coding Plan (张三)' },
      ]),
    )
    expect(await request('POST', LOCALE_PATH, { body: { language: 'en' } })).toEqual({
      status: 200,
      body: { ok: true, changed: true },
    })
    await vi.waitFor(() =>
      expect(host.llm.listProviders()).toEqual([
        { id: 'zai-coding-cn', name: 'Zhipu GLM Coding Plan (张三)' },
      ]),
    )
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      body: {
        accounts: [{ key: 'zai-coding-cn', displayName: 'Zhipu GLM Coding Plan (张三)', suffix: '张三' }],
      },
    })
  })

  it('models.dev 快照变化后，已注册账号的清单按新快照重建', async () => {
    const { host, request } = setup()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await ready(request)
    await vi.waitFor(async () => {
      expect((await request('GET', ACCOUNTS_PATH)).body).toMatchObject({
        accounts: [{ key: 'anthropic', degraded: { code: 'catalog_unavailable' } }],
      })
    })
    mirrorState.snapshot = {
      body: Buffer.from(
        JSON.stringify({
          anthropic: {
            id: 'anthropic',
            name: 'Anthropic',
            models: {
              'claude-fable-5-2': {
                id: 'claude-fable-5-2',
                name: 'Claude Fable 5.2',
                reasoning: true,
                reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
                modalities: { input: ['text'], output: ['text'] },
                limit: { context: 1_000_000, output: 128_000 },
              },
            },
          },
        }),
      ),
      etag: '"v1"',
      lastError: null,
    }
    mirrorState.instances.at(-1)?.onChange?.()
    await vi.waitFor(async () => {
      const { accounts } = (await request('GET', ACCOUNTS_PATH)).body as AccountsDirectoryWire
      expect(accounts[0]?.degraded).toBeUndefined()
      expect(accounts[0]?.models?.map((model) => [model.id, model.levels])).toEqual([
        // 档位由 models.dev 的 reasoning_options effort 决定。
        ['claude-fable-5-2', ['low', 'high']],
      ])
    })
  })

  it('其他适配器释放路由键后自动重试冲突账号', async () => {
    const { host, request } = setup()
    host.claim('anthropic')
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await ready(request)
    await vi.waitFor(() => expect(host.llm.listProviders()).toEqual([{ id: 'anthropic', name: 'anthropic' }]))
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      body: {
        accounts: [expect.objectContaining({ error: expect.stringContaining('路由键已被其他适配器占用') })],
      },
    })
    host.release('anthropic')
    await vi.waitFor(() =>
      expect(host.llm.listProviders()).toEqual([expect.objectContaining({ id: 'anthropic' })]),
    )
    expect(host.llm.listProviders()[0]?.name).not.toBe('anthropic')
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({ body: { accounts: [{ key: 'anthropic' }] } })
  })

  it('登录尝试经 HTTP 面驱动：发起、事件流、取消；未知账号 404；登录进行中不能退出、没有待应答问题时 409', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<never>(() => {})),
    )
    const { host, request } = setup()
    await ready(request)
    const started = await request('POST', ACCOUNTS_PATH, { body: { provider: 'github-copilot' } })
    expect(started).toEqual({ status: 200, body: { key: 'github-copilot' } })
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      body: {
        attempt: { key: 'github-copilot', provider: 'github-copilot', name: 'GitHub Copilot' },
        accounts: [],
      },
    })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/sign-out`, { body: { key: 'github-copilot' } }),
    ).toMatchObject({
      status: 409,
      body: { error: '该账号的登录正在进行中；请先完成或取消' },
    })
    expect(await request('POST', ACCOUNTS_PATH, { body: { provider: 'openai' } })).toMatchObject({
      status: 409,
    })
    expect(await request('GET', `${ACCOUNTS_PATH}/events?after=0`)).toMatchObject({ body: { running: true } })
    expect(await request('POST', `${ACCOUNTS_PATH}/cancel`, { body: {} })).toMatchObject({
      status: 200,
      body: { ok: true },
    })
    await vi.waitFor(async () => {
      expect(await request('GET', `${ACCOUNTS_PATH}/events?after=0`)).toMatchObject({
        status: 200,
        body: {
          running: false,
          events: expect.arrayContaining([expect.objectContaining({ kind: 'outcome', status: 'cancelled' })]),
        },
      })
    })
    // after 游标只取其后的事件。
    expect(await request('GET', `${ACCOUNTS_PATH}/events?after=99`)).toMatchObject({ body: { events: [] } })
    expect(await request('GET', `${ACCOUNTS_PATH}/events?after=-1`)).toMatchObject({ status: 200 })
    expect(await request('POST', `${ACCOUNTS_PATH}/answer`, { body: { value: 'x' } })).toMatchObject({
      status: 409,
      body: { error: '当前没有待应答的登录问题' },
    })
    expect(await request('POST', `${ACCOUNTS_PATH}/sign-out`, { body: { key: 'nope' } })).toMatchObject({
      status: 404,
      body: { error: '账号「nope」不存在' },
    })
    expect(await request('POST', `${ACCOUNTS_PATH}/refresh`, { body: { key: 'nope' } })).toMatchObject({
      status: 404,
    })
    expect(await request('POST', `${ACCOUNTS_PATH}/sign-in`, { body: { key: 'nope' } })).toMatchObject({
      status: 404,
    })
    // 取消的尝试不留下记录、路由与登录流程。
    expect(host.records.size).toBe(0)
    expect(host.flows.size).toBe(0)
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({ body: { attempt: null, accounts: [] } })
  })

  it('用量接口按账号路由键查询；没有用量适配器的账号给出稳定原因码', async () => {
    const { host, request } = setup()
    await ready(request)
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await host.ctx.emit('credentials/record-updated', credentialKey('dsh-subscriptions', 'anthropic'))
    await vi.waitFor(() => expect(host.llm.listProviders()).toHaveLength(1))
    expect(await request('GET', `${USAGE_PATH}?key=anthropic`)).toMatchObject({
      status: 200,
      body: {
        kind: 'unavailable',
        key: 'anthropic',
        code: 'not_signed_in',
        detail: '账号「anthropic」没有用量适配器',
      },
    })
  })

  it('隐藏模型接口：用完整隐藏集合与修订号写入，目录随即可见；旧修订号 409，未知账号 404', async () => {
    const { host, request } = setup()
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await ready(request)
    await vi.waitFor(async () => {
      const { accounts } = (await request('GET', ACCOUNTS_PATH)).body as AccountsDirectoryWire
      expect(accounts[0]?.models?.length ?? 0).toBeGreaterThan(0)
    })
    const directory = (await request('GET', ACCOUNTS_PATH)).body as AccountsDirectoryWire
    const account = directory.accounts[0]!
    const model = account.models![0]!
    expect(account).toMatchObject({ hiddenModels: [], hiddenRevision: 0 })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: account.key, models: [model.id], revision: 0 },
      }),
    ).toEqual({ status: 200, body: { revision: 1 } })
    expect(await request('GET', ACCOUNTS_PATH)).toMatchObject({
      body: { accounts: [{ hiddenModels: [model.id], hiddenRevision: 1 }] },
    })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: account.key, models: [], revision: 0 },
      }),
    ).toMatchObject({ status: 409 })
    expect(
      await request('POST', `${ACCOUNTS_PATH}/hidden-models`, {
        body: { key: 'nope', models: [], revision: 1 },
      }),
    ).toMatchObject({ status: 404 })
  })

  it('插件停用注销路由与登录流程', async () => {
    const { host, request, dispose } = setup()
    await ready(request)
    host.putAccount('anthropic', oauthRecord('anthropic'))
    await host.ctx.emit('credentials/record-updated', credentialKey('dsh-subscriptions', 'anthropic'))
    await vi.waitFor(() => expect(host.llm.listProviders()).toHaveLength(1))
    expect(host.flows.size).toBe(1)
    dispose()
    await vi.waitFor(() => expect(host.llm.listProviders()).toEqual([]))
    expect(host.flows.size).toBe(0)
  })
})
