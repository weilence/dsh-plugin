import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createZhipuReader, parseReaderContent } from '../src/web/reader'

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

const readerTool = {
  name: 'webReader',
  inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.connect.mockResolvedValue(undefined)
  mocks.listTools.mockResolvedValue({ tools: [readerTool] })
  mocks.callTool.mockResolvedValue({ content: [{ type: 'text', text: '正文' }] })
  mocks.close.mockResolvedValue(undefined)
})

describe('智谱网页阅读结果解析', () => {
  it('解析 JSON 正文与 HTTP 契约的 reader_result.content 嵌套层', () => {
    // 双层编码：text 是 JSON 字符串，里面又是一层 JSON。
    const wrapped = JSON.stringify(JSON.stringify({ content: '正文' }))
    expect(parseReaderContent({ content: [{ type: 'text', text: wrapped }] })).toBe('正文')
    expect(
      parseReaderContent({ content: [{ type: 'text', text: JSON.stringify({ content: '正文' }) }] }),
    ).toBe('正文')
    expect(
      parseReaderContent({
        content: [{ type: 'text', text: JSON.stringify({ reader_result: { content: '正文' } }) }],
      }),
    ).toBe('正文')
  })

  it('非 JSON 文本按 Markdown 正文候选，structuredContent 只在无正文候选时兜底', () => {
    expect(parseReaderContent({ content: [{ type: 'text', text: '# Markdown 正文' }] })).toBe(
      '# Markdown 正文',
    )
    // 没有正文候选（text 块缺席）时 structuredContent 仍兜底。
    expect(parseReaderContent({ structuredContent: { content: '正文' }, content: [] })).toBe('正文')
    expect(
      parseReaderContent({
        structuredContent: { content: '正文' },
        content: [{ type: 'text', text: '{}' }],
      }),
    ).toBe('正文')
    // 兜底对象里也没有正文字段：报错并携带两侧实际形状。
    expect(() =>
      parseReaderContent({ structuredContent: { other: 1 }, content: [{ type: 'text', text: '{}' }] }),
    ).toThrow(/没有正文字段（文本 对象\(\)，structuredContent 对象\(other\)）/)
  })

  it('空正文、无正文字段、超体积与 isError 明确报错，不伪装成空页', () => {
    expect(() => parseReaderContent({ content: [{ type: 'text', text: '  ' }] })).toThrow('空正文')
    expect(() => parseReaderContent({ content: [{ type: 'text', text: '{"other":1}' }] })).toThrow(
      /没有正文字段（文本 对象\(other\)，structuredContent undefined）/,
    )
    // 超体积的 text 块不进 JSON 解析，落不到正文候选；体积上限由正文候选触发。
    expect(() =>
      parseReaderContent({ structuredContent: { content: 'a'.repeat(2_000_001) }, content: [] }),
    ).toThrow('超过大小限制')
    expect(() =>
      parseReaderContent({ isError: true, content: [{ type: 'text', text: '配额不足' }] }),
    ).toThrow('配额不足')
  })
})

describe('智谱网页阅读核心', () => {
  it('每次读取凭据、发现工具并传递取消信号，连接关闭后不保留状态', async () => {
    const resolveToken = vi.fn().mockResolvedValue('test-key')
    const read = createZhipuReader(resolveToken)
    const signal = new AbortController().signal
    const content = await read('https://example.com', signal)
    expect(content).toBe('正文')
    expect(resolveToken).toHaveBeenCalledOnce()
    expect(mocks.transport).toHaveBeenCalledWith(new URL('https://open.bigmodel.cn/api/mcp/web_reader/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer test-key' }, redirect: 'error' },
    })
    expect(mocks.connect.mock.calls[0]?.[1]).toMatchObject({ signal })
    expect(mocks.callTool).toHaveBeenCalledWith(
      { name: 'webReader', arguments: { url: 'https://example.com' } },
      { signal, timeout: 60_000, toolDefinition: readerTool },
    )
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('接受蛇形工具名，拒绝缺失、重复或不兼容的参数 schema', async () => {
    const read = createZhipuReader(async () => 'test-key')
    mocks.listTools.mockResolvedValueOnce({ tools: [{ ...readerTool, name: 'web_reader' }] })
    await read('https://example.com')
    expect(mocks.callTool.mock.calls[0]?.[0].name).toBe('web_reader')
    mocks.listTools.mockResolvedValueOnce({ tools: [] })
    await expect(read('https://example.com')).rejects.toThrow('找到 0 个')
    mocks.listTools.mockResolvedValueOnce({ tools: [readerTool, { ...readerTool, name: 'web_reader' }] })
    await expect(read('https://example.com')).rejects.toThrow('找到 2 个')
    mocks.listTools.mockResolvedValueOnce({ tools: [{ ...readerTool, inputSchema: { type: 'object' } }] })
    await expect(read('https://example.com')).rejects.toThrow('url 参数')
    expect(mocks.close).toHaveBeenCalledTimes(4)
  })

  it('上游失败不回退，已取消时不发起连接', async () => {
    const read = createZhipuReader(async () => 'test-key')
    mocks.callTool.mockRejectedValueOnce(new Error('网络断开'))
    await expect(read('https://example.com')).rejects.toThrow('网络断开')
    expect(mocks.close).toHaveBeenCalledOnce()
    const controller = new AbortController()
    controller.abort()
    await expect(read('https://example.com', controller.signal)).rejects.toMatchObject({
      code: 'WEB_ABORTED',
    })
    expect(mocks.connect).toHaveBeenCalledOnce()
  })
})

describe('智谱网页阅读瞬时失败重试', () => {
  const transient = {
    isError: true,
    content: [
      {
        type: 'text',
        text: 'MCP error -500: 500 Internal Server Error: "{"error":{"code":"1234","message":"网络错误，错误id：2026122322594333c8156d34ba45fa，请稍后重试"}}"',
      },
    ],
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('同一会话内对 -500 网络错误重试一次后成功', async () => {
    vi.useFakeTimers()
    mocks.callTool
      .mockResolvedValueOnce(transient)
      .mockResolvedValueOnce({ content: [{ type: 'text', text: '正文' }] })
    const read = createZhipuReader(async () => 'test-key')
    const pending = read('https://example.com')
    await vi.advanceTimersByTimeAsync(200)
    await expect(pending).resolves.toBe('正文')
    expect(mocks.connect).toHaveBeenCalledOnce()
    expect(mocks.listTools).toHaveBeenCalledOnce()
    expect(mocks.callTool).toHaveBeenCalledTimes(2)
    expect(mocks.callTool.mock.calls[1]?.[0]).toEqual({
      name: 'webReader',
      arguments: { url: 'https://example.com' },
    })
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('重试仍返回瞬时失败时只尝试两次并保留原始错误与错误 id', async () => {
    vi.useFakeTimers()
    mocks.callTool.mockResolvedValue(transient)
    const read = createZhipuReader(async () => 'test-key')
    const pending = expect(read('https://example.com')).rejects.toThrow(
      /智谱网页阅读失败：MCP error -500[\s\S]*2026122322594333c8156d34ba45fa/,
    )
    await vi.advanceTimersByTimeAsync(200)
    await pending
    expect(mocks.callTool).toHaveBeenCalledTimes(2)
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('非瞬时 isError（4xx）不重试，原样失败', async () => {
    mocks.callTool.mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text: 'MCP error -400: 目标 URL 无效' }],
    })
    const read = createZhipuReader(async () => 'test-key')
    await expect(read('https://example.com')).rejects.toThrow('MCP error -400: 目标 URL 无效')
    expect(mocks.callTool).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('等待重试期间取消不再发起第二次请求', async () => {
    vi.useFakeTimers()
    mocks.callTool.mockResolvedValueOnce(transient)
    const controller = new AbortController()
    const read = createZhipuReader(async () => 'test-key')
    const pending = read('https://example.com', controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.callTool).toHaveBeenCalledOnce()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(mocks.callTool).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
  })
})
