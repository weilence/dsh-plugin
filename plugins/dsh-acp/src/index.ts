import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import { AcpBridge } from './adapter'
import {
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_SESSION_LIST_PAGE_SIZE,
  DEFAULT_WRITE_TIMEOUT_MS,
  errorMessage,
  resolveStateDir,
  tokensEqual,
  type PersistedState,
} from './shared'
import { StateStore } from './store'
import { LocalAcpServer, createEndpoint } from './transport'

// 包名与仓库目录更名后保持内部插件 ID 与状态目录稳定，复用既有 profile 挂载和会话归属。
export const name = 'dsh-acp-server'
export const inject = [
  'sessionController',
  'sessionPersistence',
  'workspaceRegistry',
  'sessions',
  'agents',
  'llm',
]

export interface Config {
  /** 可读取/接入的会话范围；缺省 owned 只包含本桥接创建或接管过的会话，shared 显式允许现有 Desktop 会话。 */
  scope?: 'owned' | 'shared'
  /** 桥接状态目录（令牌、会话归属、endpoint）；缺省 `$DSH_HOME/dsh-acp-server`。 */
  stateDir?: string
  /** 同时活跃的已认证 ACP 连接上限。 */
  maxConnections?: number
  /** 单帧 ACP JSON 或 NDJSON 行的字节上限。 */
  maxFrameBytes?: number
  /** 新建连接等待认证帧的毫秒上限。 */
  handshakeTimeoutMs?: number
  /** 单次 socket 写入等待刷新的毫秒上限。 */
  writeTimeoutMs?: number
  /** `session/list` 单页条数。 */
  sessionListPageSize?: number
}

interface ResolvedConfig {
  scope: 'owned' | 'shared'
  stateDir: string
  maxConnections: number
  maxFrameBytes: number
  handshakeTimeoutMs: number
  writeTimeoutMs: number
  sessionListPageSize: number
}

function positiveInteger(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`dsh-acp-server: ${field} 必须是正的安全整数`)
  }
  return value
}

function resolveConfig(config: Config): ResolvedConfig {
  const scope = config.scope ?? 'owned'
  if (scope !== 'owned' && scope !== 'shared') {
    if (scope === 'idle') {
      throw new Error('dsh-acp-server: scope "idle" 已移除；显式共享现有 Desktop 会话请设置 "shared"')
    }
    throw new Error('dsh-acp-server: scope 只能是 "owned" 或 "shared"')
  }
  if (
    config.stateDir !== undefined &&
    (typeof config.stateDir !== 'string' || config.stateDir.trim().length === 0)
  ) {
    throw new Error('dsh-acp-server: stateDir 必须是非空目录路径')
  }
  return {
    scope,
    stateDir: resolveStateDir(config.stateDir),
    maxConnections: positiveInteger(config.maxConnections, DEFAULT_MAX_CONNECTIONS, 'maxConnections'),
    maxFrameBytes: positiveInteger(config.maxFrameBytes, DEFAULT_MAX_FRAME_BYTES, 'maxFrameBytes'),
    handshakeTimeoutMs: positiveInteger(
      config.handshakeTimeoutMs,
      DEFAULT_HANDSHAKE_TIMEOUT_MS,
      'handshakeTimeoutMs',
    ),
    writeTimeoutMs: positiveInteger(config.writeTimeoutMs, DEFAULT_WRITE_TIMEOUT_MS, 'writeTimeoutMs'),
    sessionListPageSize: positiveInteger(
      config.sessionListPageSize,
      DEFAULT_SESSION_LIST_PAGE_SIZE,
      'sessionListPageSize',
    ),
  }
}

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const resolved = resolveConfig(config)
  const store = new StateStore(resolved.stateDir)
  const bridge = new AcpBridge(
    ctx,
    { scope: resolved.scope, sessionListPageSize: resolved.sessionListPageSize },
    store,
  )
  let server: LocalAcpServer | undefined
  let serverEndpoint: string | undefined
  let stopped = false
  let currentGeneration = 0
  let reconcileTail: Promise<void> = Promise.resolve()
  let unwatch: (() => void) | undefined

  const clearEndpoint = async (endpoint: string): Promise<void> => {
    try {
      await store.update((current) =>
        current.endpoint === endpoint ? { ...current, endpoint: '' } : current,
      )
    } catch (error) {
      if (!stopped) ctx.logger.warn(`dsh-acp-server: 清理 endpoint 失败: ${errorMessage(error)}`)
    }
  }

  const stopListener = async (): Promise<void> => {
    const local = server
    const endpoint = serverEndpoint
    server = undefined
    serverEndpoint = undefined
    if (local !== undefined) await local.close()
    if (endpoint !== undefined) await clearEndpoint(endpoint)
  }

  const startListener = async (): Promise<void> => {
    const endpoint = createEndpoint(resolved.stateDir)
    const local = new LocalAcpServer({
      endpoint,
      maxConnections: resolved.maxConnections,
      maxFrameBytes: resolved.maxFrameBytes,
      handshakeTimeoutMs: resolved.handshakeTimeoutMs,
      writeTimeoutMs: resolved.writeTimeoutMs,
      verifyToken: async (token) => {
        const latest = await store.readState()
        return latest.enabled && tokensEqual(latest.token, token)
      },
      onAuthorized: (streams) => {
        bridge.handleConnection(streams.input, streams.output)
      },
    })
    await local.listen()
    let latest: PersistedState
    try {
      latest = await store.update((current) =>
        current.enabled && current.generation === currentGeneration
          ? { ...current, endpoint, pid: process.pid }
          : current,
      )
    } catch (error) {
      await local.close().catch(() => {})
      throw error
    }
    if (
      stopped ||
      !latest.enabled ||
      latest.generation !== currentGeneration ||
      latest.endpoint !== endpoint
    ) {
      await local.close()
      return
    }
    server = local
    serverEndpoint = endpoint
  }

  const reconcile = async (): Promise<void> => {
    if (stopped) return
    const state = await store.readState()
    const generationChanged = state.generation !== currentGeneration
    if (generationChanged) currentGeneration = state.generation
    if (generationChanged || !state.enabled) {
      server?.dropConnections()
      bridge.dropConnections()
    }
    if (!state.enabled) {
      await stopListener()
      return
    }
    if (server === undefined) await startListener()
  }

  const scheduleReconcile = (): void => {
    reconcileTail = reconcileTail.then(reconcile).catch((error: unknown) => {
      if (!stopped) ctx.logger.warn(`dsh-acp-server: 同步桥接状态失败: ${errorMessage(error)}`)
    })
  }

  try {
    await bridge.init()
    const initial = await store.ensureInitial()
    currentGeneration = initial.generation
    unwatch = store.watch(scheduleReconcile)
    ctx.effect(
      () => async () => {
        stopped = true
        unwatch?.()
        unwatch = undefined
        await reconcileTail.catch(() => {})
        await bridge.dispose()
        const local = server
        const endpoint = serverEndpoint
        server = undefined
        serverEndpoint = undefined
        if (local !== undefined) {
          await local.close().catch((error: unknown) => {
            ctx.logger.warn(`dsh-acp-server: 关闭监听器失败: ${errorMessage(error)}`)
          })
        }
        if (endpoint !== undefined) await clearEndpoint(endpoint)
      },
      'dsh-acp-server.lifecycle',
    )
    const ready = reconcile()
    reconcileTail = ready.catch(() => {})
    await ready
  } catch (error) {
    stopped = true
    unwatch?.()
    await bridge.dispose().catch(() => {})
    throw error
  }
}
