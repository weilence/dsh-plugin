import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiLanguage } from '../src/accounts/names'
import { ZhipuWebRegistry } from '../src/web/registry'

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  listTools: vi.fn(),
  callTool: vi.fn(),
  close: vi.fn(),
  transport: vi.fn(),
}))

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    connect = mocks.connect
    listTools = mocks.listTools
    callTool = mocks.callTool
    close = mocks.close
  },
  StreamableHTTPClientTransport: class {
    constructor(url: URL, options: unknown) {
      mocks.transport(url, options)
    }
  },
}))

const searchTool = {
  name: 'web_search_prime',
  inputSchema: {
    type: 'object',
    properties: { search_query: { type: 'string' } },
    required: ['search_query'],
  },
}
const readerTool = {
  name: 'webReader',
  inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
}

function fakeWeb() {
  const capability = () => {
    const registered = new Map<string, unknown>()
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
}

type FakeWeb = ReturnType<typeof fakeWeb>

function registryOf(web: FakeWeb, language: UiLanguage, resolveToken: (key: string) => Promise<string>) {
  return new ZhipuWebRegistry(
    web as unknown as ConstructorParameters<typeof ZhipuWebRegistry>[0],
    () => language,
    resolveToken,
    (message) => {
      throw new Error(`不该出现注册警告：${message}`)
    },
  )
}

const titled = (value: unknown) => value as { title?: string }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.connect.mockResolvedValue(undefined)
  mocks.close.mockResolvedValue(undefined)
})

describe('ZhipuWebRegistry', () => {
  it('每个账号注册一对 provider：id 内嵌路由键，标题带账号标识；无后缀不带括号', () => {
    const web = fakeWeb()
    const registry = registryOf(web, 'en', async () => 'pat')
    registry.reconcile([
      { key: 'zai-coding-cn', suffix: 'user@example.com' },
      { key: 'zai-coding-cn-2', suffix: undefined },
    ])
    expect([...web.search.keys()]).toEqual(['zhipu-search:zai-coding-cn', 'zhipu-search:zai-coding-cn-2'])
    expect(titled(web.search.get('zhipu-search:zai-coding-cn')).title).toBe(
      'Zhipu Web Search (user@example.com)',
    )
    expect(titled(web.fetch.get('zhipu-fetch:zai-coding-cn')).title).toBe(
      'Zhipu Web Reader (user@example.com)',
    )
    expect(titled(web.search.get('zhipu-search:zai-coding-cn-2')).title).toBe('Zhipu Web Search')
  })

  it('语言切换经注销重注册换标题；账号退出即注销；集合不变不重复注册', () => {
    const web = fakeWeb()
    let language: UiLanguage = 'en'
    const registry = new ZhipuWebRegistry(
      web as unknown as ConstructorParameters<typeof ZhipuWebRegistry>[0],
      () => language,
      async () => 'pat',
      () => {
        throw new Error('不该出现注册警告')
      },
    )
    const targets = [{ key: 'zai-coding-cn', suffix: 'user' as const }]
    registry.reconcile(targets)
    const first = titled(web.search.get('zhipu-search:zai-coding-cn'))
    language = 'zh'
    registry.reconcile(targets)
    expect(titled(web.search.get('zhipu-search:zai-coding-cn')).title).toBe('智谱联网搜索 (user)')
    expect(titled(web.search.get('zhipu-search:zai-coding-cn'))).not.toBe(first)
    // 集合与标题都不变：不注销重注册（对象身份不变）。
    const stable = titled(web.search.get('zhipu-search:zai-coding-cn'))
    registry.reconcile(targets)
    expect(titled(web.search.get('zhipu-search:zai-coding-cn'))).toBe(stable)
    registry.reconcile([])
    expect(web.search.size).toBe(0)
    expect(web.fetch.size).toBe(0)
  })

  it('provider 调用直通核心：按账号解析凭据并作为 Bearer 发起', async () => {
    const web = fakeWeb()
    const resolveToken = vi.fn().mockResolvedValue('pat-1')
    const registry = registryOf(web, 'en', resolveToken)
    registry.reconcile([{ key: 'zai-coding-cn', suffix: undefined }])
    mocks.listTools.mockResolvedValue({ tools: [searchTool] })
    mocks.callTool.mockResolvedValue({ content: [{ type: 'text', text: '[]' }] })
    const searchProvider = web.search.get('zhipu-search:zai-coding-cn')
    expect(searchProvider).toBeDefined()
    const search = searchProvider as {
      search(request: {
        query: string
        maxResults: number
      }): Promise<{ sources: unknown[]; truncated: boolean }>
    }
    expect(await search.search({ query: '测试', maxResults: 5 })).toEqual({ sources: [], truncated: false })
    expect(resolveToken).toHaveBeenCalledWith('zai-coding-cn')
    const [url, init] = mocks.transport.mock.calls[0] as [
      URL,
      { requestInit: { headers: Record<string, string> } },
    ]
    expect(String(url)).toBe('https://open.bigmodel.cn/api/mcp/web_search_prime/mcp')
    expect(init.requestInit.headers.Authorization).toBe('Bearer pat-1')
    mocks.listTools.mockResolvedValue({ tools: [readerTool] })
    mocks.callTool.mockResolvedValue({ content: [{ type: 'text', text: '正文' }] })
    const fetchProvider = web.fetch.get('zhipu-fetch:zai-coding-cn')
    const fetch = fetchProvider as {
      fetch(request: {
        url: string
      }): Promise<{ url: string; statusCode: number; body: unknown; truncated: boolean }>
    }
    expect(await fetch.fetch({ url: 'https://example.com' })).toEqual({
      url: 'https://example.com',
      statusCode: 200,
      body: { kind: 'text', content: '正文' },
      truncated: false,
    })
  })

  it('注册失败（重复 id）不留在册并记警告，下次对账重试', () => {
    const registered = new Map<string, { id: string }>()
    const warnings: string[] = []
    // 搜索侧 id 先被外部占用：搜索注册抛错，fetch 侧不落、整对不入册。
    registered.set('s:zhipu-search:zai-coding-cn', { id: 'occupied' })
    const web = {
      registerSearchProvider: (provider: { id: string }) => {
        if (registered.has(`s:${provider.id}`)) throw new Error(`duplicate web provider "${provider.id}"`)
        registered.set(`s:${provider.id}`, provider)
        return () => registered.delete(`s:${provider.id}`)
      },
      registerFetchProvider: (provider: { id: string }) => {
        if (registered.has(`f:${provider.id}`)) throw new Error(`duplicate web provider "${provider.id}"`)
        registered.set(`f:${provider.id}`, provider)
        return () => registered.delete(`f:${provider.id}`)
      },
    }
    const registry = new ZhipuWebRegistry(
      web as unknown as ConstructorParameters<typeof ZhipuWebRegistry>[0],
      () => 'en',
      async () => 'pat',
      (message) => warnings.push(message),
    )
    // 搜索侧先被外部占用同名 id：fetch 侧注册成功前搜索侧抛错，整对回滚。
    registry.reconcile([{ key: 'zai-coding-cn', suffix: undefined }])
    expect(warnings).toHaveLength(1)
    expect(registered.has('f:zhipu-fetch:zai-coding-cn')).toBe(false)
    registered.clear()
    registry.reconcile([{ key: 'zai-coding-cn', suffix: undefined }])
    expect(warnings).toHaveLength(1)
    expect(registered.has('s:zhipu-search:zai-coding-cn')).toBe(true)
  })
})
