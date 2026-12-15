import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { McpManagedServerStatus, McpManagedServerView } from '@deepseek-ai/dsh-api-remotes/client'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { McpKey, PanelMessage } from './client/locales'

/** 客户端 `ctx.remote.mcpManager` 的方法面（由 MCP 管理器的 Remote 声明合并供给）。 */
export type McpManagerFace = ClientContext['remote']['mcpManager']
type McpAuthorizationReason = Extract<McpManagedServerStatus, { state: 'waiting-authorization' }>['reason']
type McpCloseResult = Extract<McpManagedServerStatus, { state: 'closed' }>['result']
type McpOAuthAttemptView = NonNullable<McpManagedServerView['authorization']>
type McpProbeResult = Extract<Awaited<ReturnType<McpManagerFace['probe']>>, { ok: true }>['value']

export type McpStatusTone = Extract<TagTone, 'success' | 'info' | 'warning' | 'danger' | 'neutral'>

export interface McpStatusDescription {
  readonly tone: McpStatusTone
  readonly summary: PanelMessage
  readonly details: readonly PanelMessage[]
}

export interface McpProbeDescription {
  readonly tone: 'success' | 'danger'
  readonly summary: PanelMessage
  readonly details: readonly PanelMessage[]
  readonly toolNames: readonly string[]
}

const AUTH_REASON_KEYS = {
  missing: 'mcp.reason.missing',
  expired: 'mcp.reason.expired',
  binding: 'mcp.reason.binding',
  rejected: 'mcp.reason.rejected',
  scope: 'mcp.reason.scope',
} as const satisfies Record<McpAuthorizationReason, McpKey>

const AUTH_PHASE_KEYS = {
  starting: 'mcp.auth.starting',
  'waiting-browser': 'mcp.auth.waitingBrowser',
  exchanging: 'mcp.auth.exchanging',
  committing: 'mcp.auth.committing',
  authorized: 'mcp.auth.authorized',
  cancelled: 'mcp.auth.cancelled',
  failed: 'mcp.auth.failed',
} as const satisfies Record<McpOAuthAttemptView['phase'], McpKey>

function lastErrorLines(message: string | undefined): PanelMessage[] {
  return message === undefined ? [] : [{ key: 'mcp.detail.lastError', params: { message } }]
}

function cleanupProblem(result: McpCloseResult): boolean {
  return !result.closeConfirmed || result.cleanupError !== undefined
}

function cleanupLines(result: McpCloseResult): PanelMessage[] {
  const lines: PanelMessage[] = []
  if (!result.closeConfirmed) lines.push({ key: 'mcp.detail.closeUnconfirmed' })
  if (result.cleanupError !== undefined) {
    lines.push({ key: 'mcp.detail.cleanupError', params: { message: result.cleanupError } })
  }
  return lines
}

function describeStatus(
  status: McpManagedServerStatus,
  formatTime: (epochMs: number) => string,
): McpStatusDescription {
  switch (status.state) {
    case 'connected':
      return {
        tone: 'success',
        summary: { key: 'mcp.status.connected', params: { count: status.toolCount } },
        details: [{ key: 'mcp.detail.connectedAt', params: { time: formatTime(status.connectedAt) } }],
      }
    case 'connecting':
      return {
        tone: 'info',
        summary: { key: 'mcp.status.connecting' },
        details:
          status.attempt > 0 ? [{ key: 'mcp.detail.attempt', params: { attempt: status.attempt } }] : [],
      }
    case 'reconnecting':
      return {
        tone: 'warning',
        summary: {
          key: 'mcp.status.reconnecting',
          params: { attempt: status.attempt, max: status.maxAttempts },
        },
        details: [
          { key: 'mcp.detail.nextRetryAt', params: { time: formatTime(status.nextRetryAtMs) } },
          { key: 'mcp.detail.lastError', params: { message: status.lastError } },
        ],
      }
    case 'waiting-credentials':
      return {
        tone: 'warning',
        summary: { key: 'mcp.status.waitingCredentials' },
        details: [{ key: 'mcp.detail.lastError', params: { message: status.lastError } }],
      }
    case 'waiting-authorization':
      return {
        tone: 'warning',
        summary: { key: 'mcp.status.waitingAuthorization' },
        details: [
          { key: AUTH_REASON_KEYS[status.reason] },
          { key: 'mcp.detail.lastError', params: { message: status.lastError } },
        ],
      }
    case 'closed':
      return {
        tone: cleanupProblem(status.result) ? 'danger' : 'warning',
        summary: { key: 'mcp.status.closed' },
        details: cleanupLines(status.result),
      }
    case 'disabled':
      return { tone: 'neutral', summary: { key: 'mcp.status.disabled' }, details: [] }
    case 'failed':
      switch (status.reason) {
        case 'gave-up':
          return {
            tone: 'danger',
            summary: { key: 'mcp.status.failedGaveUp' },
            details: lastErrorLines(status.lastError),
          }
        case 'reconnect-disabled':
          return {
            tone: 'danger',
            summary: { key: 'mcp.status.failedReconnectDisabled' },
            details: lastErrorLines(status.lastError),
          }
        case 'unclosed-generation':
          return {
            tone: 'danger',
            summary: { key: 'mcp.status.failedUnclosedGeneration' },
            details: [...lastErrorLines(status.lastError), { key: 'mcp.detail.closeUnconfirmed' }],
          }
        case 'load':
          return {
            tone: 'danger',
            summary: { key: 'mcp.status.failedLoad' },
            details: lastErrorLines(status.lastError),
          }
        case 'cleanup':
          return {
            tone: 'danger',
            summary: { key: 'mcp.status.failedCleanup' },
            details: cleanupLines(status.result),
          }
        default: {
          const unreachable: never = status
          throw new Error(`dsh-mcp: unknown MCP server failure ${JSON.stringify(unreachable)}`)
        }
      }
    default: {
      const unreachable: never = status
      throw new Error(`dsh-mcp: unknown MCP server status ${JSON.stringify(unreachable)}`)
    }
  }
}

/** 把一台受管服务器的实时状态转成状态标签与详情行。 */
export function describeMcpServer(
  view: McpManagedServerView,
  formatTime: (epochMs: number) => string,
): McpStatusDescription {
  const description = describeStatus(view.status, formatTime)
  if (view.configured) return description
  return {
    ...description,
    details: [{ key: 'mcp.detail.removed' }, ...description.details],
  }
}

/** OAuth 授权尝试的可见状态；浏览器地址与错误原文按事实展示。 */
export function describeAuthorization(authorization: McpOAuthAttemptView): readonly PanelMessage[] {
  const lines: PanelMessage[] = [{ key: AUTH_PHASE_KEYS[authorization.phase] }]
  if (authorization.authorizationUrl !== undefined) {
    lines.push({ key: 'mcp.auth.url', params: { url: authorization.authorizationUrl } })
  }
  if (authorization.lastError !== undefined) {
    lines.push({ key: 'mcp.auth.error', params: { message: authorization.lastError } })
  }
  return lines
}

/** 一次探测的结论：成功带服务器身份与工具名，失败按阶段给出原因，清理结果单独列出。 */
export function describeProbe(result: McpProbeResult): McpProbeDescription {
  const cleanup = cleanupLines(result)
  if (result.ok) {
    const details: PanelMessage[] = []
    if (result.serverInfo !== undefined) {
      details.push({
        key: 'mcp.probe.serverInfo',
        params: { name: result.serverInfo.name, version: result.serverInfo.version },
      })
    }
    if (result.truncated) {
      details.push({ key: 'mcp.probe.truncated', params: { count: result.toolNames.length } })
    }
    details.push(...cleanup)
    return {
      tone: 'success',
      summary: {
        key: 'mcp.probe.passed',
        params: { count: result.toolNames.length, duration: result.durationMs },
      },
      details,
      toolNames: result.toolNames,
    }
  }
  return {
    tone: 'danger',
    summary: {
      key: result.stage === 'connect' ? 'mcp.probe.failedConnect' : 'mcp.probe.failedList',
      params: { message: result.message, duration: result.durationMs },
    },
    details: cleanup,
    toolNames: [],
  }
}

export function probeRequestFailure(message: string): McpProbeDescription {
  return {
    tone: 'danger',
    summary: { key: 'mcp.probe.requestFailed', params: { message } },
    details: [],
    toolNames: [],
  }
}

/**
 * 订阅管理器的服务器列表流：每帧回调一次，流异常或意外结束回调 onError。
 * 返回释放函数会停止订阅并静默取消底层流。
 */
export function followMcpServers(
  manager: Pick<McpManagerFace, 'watch'>,
  onList: (servers: readonly McpManagedServerView[]) => void,
  onError: (error: unknown) => void,
): () => void {
  let disposed = false
  let stream: ReturnType<McpManagerFace['watch']>
  try {
    stream = manager.watch()
  } catch (error) {
    onError(error)
    return () => {}
  }
  void (async () => {
    try {
      for await (const servers of stream) {
        if (disposed) return
        onList(servers)
      }
      if (!disposed) onError(new Error('MCP server list stream ended'))
    } catch (error) {
      if (!disposed) onError(error)
    }
  })()
  return () => {
    disposed = true
    stream.dispose()
  }
}
