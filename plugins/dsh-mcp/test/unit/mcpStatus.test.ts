import { describe, expect, it, vi } from 'vitest'
import type { McpManagedServerStatus, McpManagedServerView } from '@deepseek-ai/dsh-api-remotes/client'
import {
  describeAuthorization,
  describeMcpServer,
  describeProbe,
  followMcpServers,
  probeRequestFailure,
} from '../../src/mcpStatus'
import { messageText, type PanelMessage } from '../../src/client/locales'
import { makeT } from '../i18n'

const t = makeT('zh')
const text = (message: PanelMessage): string => messageText(message, t)
const time = (epochMs: number): string => `[${epochMs}]`

function server(
  status: McpManagedServerStatus,
  configured = true,
  authorization?: Parameters<typeof describeAuthorization>[0],
): McpManagedServerView {
  return {
    name: 'demo',
    configured,
    status,
    ...(authorization === undefined ? {} : { authorization }),
  }
}

const closeConfirmed = { closeConfirmed: true }

describe('describeMcpServer 状态映射', () => {
  it('connected：工具数与连接时间', () => {
    const description = describeMcpServer(
      server({ state: 'connected', toolCount: 3, connectedAt: 1000 }),
      time,
    )
    expect(description.tone).toBe('success')
    expect(text(description.summary)).toBe('已连接 · 3 个工具')
    expect(description.details.map(text)).toEqual(['连接时间：[1000]'])
  })

  it('connecting：首次尝试无附加详情，后续尝试带次数', () => {
    const first = describeMcpServer(server({ state: 'connecting', attempt: 0 }), time)
    expect(first.tone).toBe('info')
    expect(text(first.summary)).toBe('正在连接')
    expect(first.details).toEqual([])

    const later = describeMcpServer(server({ state: 'connecting', attempt: 2 }), time)
    expect(later.details.map(text)).toEqual(['第 2 次尝试'])
  })

  it('reconnecting：次数、下次重试与最近错误', () => {
    const description = describeMcpServer(
      server({
        state: 'reconnecting',
        attempt: 2,
        maxAttempts: 5,
        nextRetryAtMs: 9000,
        lastError: 'socket closed',
      }),
      time,
    )
    expect(description.tone).toBe('warning')
    expect(text(description.summary)).toBe('重连中（第 2/5 次）')
    expect(description.details.map(text)).toEqual(['下次重试：[9000]', '最近错误：socket closed'])
  })

  it('waiting-credentials / waiting-authorization：错误原文与授权原因', () => {
    const credentials = describeMcpServer(
      server({ state: 'waiting-credentials', lastError: 'missing TOKEN' }),
      time,
    )
    expect(credentials.tone).toBe('warning')
    expect(text(credentials.summary)).toBe('等待凭据')
    expect(credentials.details.map(text)).toEqual(['最近错误：missing TOKEN'])

    const authorization = describeMcpServer(
      server({
        state: 'waiting-authorization',
        reason: 'scope',
        lastError: 'needs more scope',
      }),
      time,
    )
    expect(authorization.tone).toBe('warning')
    expect(text(authorization.summary)).toBe('等待 OAuth 授权')
    expect(authorization.details.map(text)).toEqual([
      '原因：授权缺少所需的权限范围',
      '最近错误：needs more scope',
    ])
  })

  it('disabled 与正常关闭', () => {
    const disabled = describeMcpServer(server({ state: 'disabled' }), time)
    expect(disabled.tone).toBe('neutral')
    expect(text(disabled.summary)).toBe('已停用')
    expect(disabled.details).toEqual([])

    const closed = describeMcpServer(server({ state: 'closed', result: closeConfirmed }), time)
    expect(closed.tone).toBe('warning')
    expect(text(closed.summary)).toBe('连接已关闭')
    expect(closed.details).toEqual([])
  })

  it('closed 清理异常：确认关闭与清理错误分列并标危险', () => {
    const description = describeMcpServer(
      server({
        state: 'closed',
        result: { closeConfirmed: false, cleanupError: 'process stuck' },
      }),
      time,
    )
    expect(description.tone).toBe('danger')
    expect(description.details.map(text)).toEqual(['连接未确认关闭', '清理错误：process stuck'])
  })

  it('failed 的全部原因各有摘要与详情', () => {
    const gaveUp = describeMcpServer(
      server({ state: 'failed', reason: 'gave-up', lastError: 'timeout' }),
      time,
    )
    expect(gaveUp.tone).toBe('danger')
    expect(text(gaveUp.summary)).toBe('连接失败，已停止重连')
    expect(gaveUp.details.map(text)).toEqual(['最近错误：timeout'])

    const reconnectDisabled = describeMcpServer(
      server({ state: 'failed', reason: 'reconnect-disabled', lastError: 'lost' }),
      time,
    )
    expect(text(reconnectDisabled.summary)).toBe('连接中断，未启用重连')
    expect(reconnectDisabled.details.map(text)).toEqual(['最近错误：lost'])

    const unclosed = describeMcpServer(
      server({ state: 'failed', reason: 'unclosed-generation', lastError: 'half closed' }),
      time,
    )
    expect(text(unclosed.summary)).toBe('连接未确认关闭')
    expect(unclosed.details.map(text)).toEqual(['最近错误：half closed', '连接未确认关闭'])

    const load = describeMcpServer(server({ state: 'failed', reason: 'load', lastError: 'bad config' }), time)
    expect(text(load.summary)).toBe('加载失败')
    expect(load.details.map(text)).toEqual(['最近错误：bad config'])

    const cleanup = describeMcpServer(
      server({
        state: 'failed',
        reason: 'cleanup',
        result: { closeConfirmed: false, cleanupError: 'leak' },
      }),
      time,
    )
    expect(text(cleanup.summary)).toBe('连接清理失败')
    expect(cleanup.details.map(text)).toEqual(['连接未确认关闭', '清理错误：leak'])
  })

  it('已移除但仍在清理的条目首行说明配置已移除', () => {
    const description = describeMcpServer(
      server({ state: 'failed', reason: 'cleanup', result: closeConfirmed }, false),
      time,
    )
    expect(description.details[0]).toEqual({ key: 'mcp.detail.removed' })
  })
})

describe('describeAuthorization OAuth 授权态', () => {
  it.each([
    ['starting', 'OAuth 授权：正在准备'],
    ['waiting-browser', 'OAuth 授权：等待浏览器完成'],
    ['exchanging', 'OAuth 授权：正在交换授权码'],
    ['committing', 'OAuth 授权：正在保存授权'],
    ['authorized', 'OAuth 授权：已完成'],
    ['cancelled', 'OAuth 授权：已取消'],
    ['failed', 'OAuth 授权：失败'],
  ] as const)('phase %s', (phase, expected) => {
    const lines = describeAuthorization({ id: 'attempt' as never, phase })
    expect(text(lines[0]!)).toBe(expected)
  })

  it('浏览器地址与错误原文按事实列出', () => {
    const lines = describeAuthorization({
      id: 'attempt' as never,
      phase: 'waiting-browser',
      authorizationUrl: 'https://auth.example/authorize',
      lastError: 'callback failed',
    })
    expect(lines.map(text)).toEqual([
      'OAuth 授权：等待浏览器完成',
      '授权地址：https://auth.example/authorize',
      '授权错误：callback failed',
    ])
  })
})

describe('describeProbe 探测结果', () => {
  it('成功：服务器身份、工具名、截断说明与清理结果', () => {
    const result: Parameters<typeof describeProbe>[0] = {
      ok: true,
      serverInfo: { name: 'demo', version: '1.0.0' },
      toolNames: ['alpha', 'beta'],
      truncated: true,
      durationMs: 120,
      closeConfirmed: true,
    }
    const description = describeProbe(result)
    expect(description.tone).toBe('success')
    expect(text(description.summary)).toBe('探测成功：2 个工具，耗时 120 ms')
    expect(description.details.map(text)).toEqual(['服务器：demo 1.0.0', '工具列表超过返回上限，只列出 2 个'])
    expect(description.toolNames).toEqual(['alpha', 'beta'])
  })

  it('成功但清理异常：结果仍带清理告警', () => {
    const description = describeProbe({
      ok: true,
      toolNames: [],
      truncated: false,
      durationMs: 5,
      closeConfirmed: false,
      cleanupError: 'stuck',
    })
    expect(description.tone).toBe('success')
    expect(description.details.map(text)).toEqual(['连接未确认关闭', '清理错误：stuck'])
  })

  it('失败：按连接 / 读取工具阶段给出摘要并附清理结果', () => {
    const connect = describeProbe({
      ok: false,
      stage: 'connect',
      message: 'refused',
      durationMs: 7,
      closeConfirmed: true,
    })
    expect(connect.tone).toBe('danger')
    expect(text(connect.summary)).toBe('探测失败（连接阶段）：refused，耗时 7 ms')
    expect(connect.details).toEqual([])
    expect(connect.toolNames).toEqual([])

    const list = describeProbe({
      ok: false,
      stage: 'list',
      message: 'bad page',
      durationMs: 9,
      closeConfirmed: false,
      cleanupError: 'leak',
    })
    expect(text(list.summary)).toBe('探测失败（读取工具阶段）：bad page，耗时 9 ms')
    expect(list.details.map(text)).toEqual(['连接未确认关闭', '清理错误：leak'])
  })

  it('Remote 请求失败给出请求级原因', () => {
    const description = probeRequestFailure('manager unavailable')
    expect(description.tone).toBe('danger')
    expect(text(description.summary)).toBe('探测请求失败：manager unavailable')
    expect(description.toolNames).toEqual([])
  })
})

describe('followMcpServers 列表流', () => {
  it('按帧回调并在流意外结束时上报错误；释放会调用句柄 dispose', async () => {
    const first = [server({ state: 'disabled' })]
    const second = [server({ state: 'connected', toolCount: 1, connectedAt: 1 })]
    const dispose = vi.fn()
    const stream = Object.assign(
      (async function* () {
        yield first
        yield second
      })(),
      {
        send: () => {
          throw new Error('unexpected send')
        },
        end: () => {},
        dispose,
      },
    )
    const manager = { watch: () => stream } as unknown as Parameters<typeof followMcpServers>[0]
    const lists: (readonly McpManagedServerView[])[] = []
    const errors: unknown[] = []
    const stop = followMcpServers(
      manager,
      (servers) => {
        lists.push(servers)
      },
      (error) => {
        errors.push(error)
      },
    )
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    stop()
    expect(lists).toEqual([first, second])
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(Error)
    expect((errors[0] as Error).message).toBe('MCP server list stream ended')
  })

  it('流抛错时上报原始错误', async () => {
    const failure = new Error('transport lost')
    const stream = Object.assign(
      (async function* () {
        yield []
        throw failure
      })(),
      {
        send: () => {},
        end: () => {},
        dispose: () => {},
      },
    )
    const manager = { watch: () => stream } as unknown as Parameters<typeof followMcpServers>[0]
    const errors: unknown[] = []
    followMcpServers(
      manager,
      () => {},
      (error) => {
        errors.push(error)
      },
    )
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    expect(errors).toEqual([failure])
  })

  it('watch 同步抛错时立即上报，返回空释放', () => {
    const failure = new Error('not mounted')
    const manager = {
      watch: () => {
        throw failure
      },
    } as unknown as Parameters<typeof followMcpServers>[0]
    const errors: unknown[] = []
    const stop = followMcpServers(
      manager,
      () => {},
      (error) => {
        errors.push(error)
      },
    )
    stop()
    expect(errors).toEqual([failure])
  })
})
