import { describe, expect, it } from 'vitest'
import { ConfigError, fromStandardJson } from '../../src/mcpConfig'
import { messageText } from '../../src/client/locales'
import { makeT } from '../i18n'

describe('fromStandardJson', () => {
  it('解析 mcpServers 包装的多个服务器，官方行不支持的键忽略并备注', () => {
    const result = fromStandardJson(
      JSON.stringify({
        mcpServers: {
          context7: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp'],
            env: { API_KEY: 'k' },
            reconnect: { retries: 3 },
          },
          remote: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { 'X-Tenant': 'a' } },
        },
      }),
    )
    expect(result.problems).toEqual([])
    expect(result.rows).toHaveLength(2)
    const [first, second] = result.rows
    expect(first?.serverName).toBe('context7')
    expect(first?.draft).toEqual({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@upstash/context7-mcp'],
      env: { API_KEY: 'k' },
    })
    expect(first?.notes.some((note) => messageText(note, makeT()).includes('reconnect'))).toBe(true)
    expect(second?.serverName).toBe('remote')
    expect(second?.draft.transport).toBe('streamable-http')
    expect(second?.draft.url).toBe('https://mcp.example.com/mcp')
  })

  it('单个服务器对象：从 command / URL 自动推导名称，无需手填', () => {
    const byCommand = fromStandardJson(JSON.stringify({ command: 'uvx', args: ['mcp-server'] }))
    expect(byCommand.rows[0]?.serverName).toBe('uvx')
    expect(byCommand.rows[0]?.draft.transport).toBe('stdio')
    expect(messageText(byCommand.rows[0]!.notes[0]!, makeT())).toContain('已自动命名')

    const byUrl = fromStandardJson(JSON.stringify({ url: 'https://mcp.example.com/mcp' }))
    expect(byUrl.rows[0]?.serverName).toBe('mcp-example-com')
    expect(byUrl.rows[0]?.draft.transport).toBe('streamable-http')

    const byWindowsPath = fromStandardJson(JSON.stringify({ command: 'C:\\tools\\server.exe' }))
    expect(byWindowsPath.rows[0]?.serverName).toBe('server')
  })

  it('{"名称": {...}} 直接映射：键名即服务器名', () => {
    const result = fromStandardJson(
      JSON.stringify({
        context7: { type: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
        remote: { type: 'http', url: 'https://mcp.example.com/mcp' },
      }),
    )
    expect(result.problems).toEqual([])
    expect(result.rows.map((row) => row.serverName)).toEqual(['context7', 'remote'])
    expect(result.rows[1]?.draft.transport).toBe('streamable-http')
  })

  it('直接映射里的非对象值进入 problems 而不是整体失败', () => {
    const result = fromStandardJson(JSON.stringify({ good: { command: 'x' }, bad: 1 }))
    expect(result.rows.map((row) => row.serverName)).toEqual(['good'])
    expect(result.problems[0]?.name).toBe('bad')
  })

  it('type 缺失时按 command / url 推断传输形态', () => {
    const result = fromStandardJson(
      JSON.stringify({ mcpServers: { a: { command: 'x' }, b: { url: 'https://x/mcp' } } }),
    )
    expect(result.rows[0]?.draft.transport).toBe('stdio')
    expect(result.rows[1]?.draft.transport).toBe('streamable-http')
  })

  it('sse 归一为 streamable-http 并提示已弃用', () => {
    const result = fromStandardJson(
      JSON.stringify({ mcpServers: { a: { type: 'sse', url: 'https://x/sse' } } }),
    )
    expect(result.rows[0]?.draft.transport).toBe('streamable-http')
    expect(result.rows[0]?.notes.some((note) => messageText(note, makeT()).includes('已弃用'))).toBe(true)
  })

  it('disabled 键没有导入语义：忽略并备注，行照常产出', () => {
    const result = fromStandardJson(
      JSON.stringify({ mcpServers: { a: { type: 'stdio', command: 'x', disabled: true } } }),
    )
    const row = result.rows[0]!
    expect(row.draft).toEqual({ transport: 'stdio', command: 'x' })
    expect(row.notes.some((note) => messageText(note, makeT()).includes('disabled'))).toBe(true)
  })

  it('${PLUGIN_ROOT} 类占位符报为问题条目', () => {
    const result = fromStandardJson(
      JSON.stringify({
        mcpServers: { a: { type: 'stdio', command: './bin/x', args: ['${PLUGIN_ROOT}/c'] } },
      }),
    )
    expect(result.rows).toHaveLength(0)
    expect(messageText(result.problems[0]!.message, makeT())).toContain('占位符')
  })

  it('非法 serverName 键与缺少必填字段进入 problems', () => {
    const result = fromStandardJson(
      JSON.stringify({
        mcpServers: { 'bad name!': { command: 'x' }, b: { type: 'stdio' }, c: { type: 'http' } },
      }),
    )
    expect(result.rows).toHaveLength(0)
    expect(result.problems.map((problem) => messageText(problem.message, makeT()))).toEqual([
      '名称「bad name!」需匹配 ^[A-Za-z0-9_-]{1,32}$',
      'stdio 服务器缺少 command',
      'HTTP 服务器缺少 url',
    ])
  })

  it('跨传输形态的专属键被忽略并给出提示', () => {
    const result = fromStandardJson(
      JSON.stringify({ mcpServers: { a: { type: 'http', url: 'https://x/mcp', command: 'x' } } }),
    )
    expect(result.rows[0]?.notes.some((note) => messageText(note, makeT()).includes('command'))).toBe(true)
    expect(result.rows[0]?.draft).toEqual({ transport: 'streamable-http', url: 'https://x/mcp' })
  })

  it('顶层结构问题抛带词典描述子的 ConfigError', () => {
    expect(() => fromStandardJson('')).toThrow(ConfigError)
    expect(() => fromStandardJson('[]')).toThrow(ConfigError)
    expect(() => fromStandardJson('{"mcpServers": {}}')).toThrow(ConfigError)
    expect(() => fromStandardJson('{}')).toThrow(ConfigError)

    let thrown: unknown
    try {
      fromStandardJson('not json')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(ConfigError)
    const descriptor = (thrown as ConfigError).descriptor
    expect(descriptor && messageText(descriptor, makeT())).toContain('不是合法的 JSON')
  })
})
