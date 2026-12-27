import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  agent as createAcpAgentApp,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentConnection,
  type AgentContext,
  type CancelNotification,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ContentBlock,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type RequestPermissionRequest,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type StopReason,
  type Stream,
} from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionQueuedItem, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId as HostSessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import { AcpModelControl, ModelConfigError } from './model-control'
import {
  AcpInputError,
  admitPromptContent,
  assistantUpdates,
  decodeSessionListCursor,
  encodeSessionListCursor,
  isAfterSessionListCursor,
  sameDirectory,
  toolCallUpdate,
  toolResultUpdate,
  turnEndToStopReason,
  validateAbsoluteCwd,
} from './protocol'
import { AGENT_NAME, AGENT_VERSION, errorMessage, hostErrorFields, isRecord } from './shared'
import type { StateStore } from './store'
import type { AuthorizedStreams } from './transport'

export interface AcpBridgeConfig {
  scope: 'owned' | 'shared'
  sessionListPageSize: number
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface PendingPrompt {
  requestId: string
  sessionId: HostSessionId
  connectionId: string
  deferred: Deferred<StopReason>
  promise: Promise<StopReason>
  agent?: Agent
  messageId?: string
  turn?: number
  turnEnded: boolean
  cancelRequested: boolean
  done: boolean
}

interface ModelControlCache {
  agent: Agent
  control: AcpModelControl
}

interface ManagedSession {
  sessionId: HostSessionId
  attachments: Map<string, ConnectionState>
  modelControl?: ModelControlCache
  activeTurn?: number
  turnOwners: Map<number, PendingPrompt>
  callTurns: Map<string, number>
}

interface ConnectionState {
  id: string
  conn?: AgentContext
  acp?: AgentConnection
  attached: Set<HostSessionId>
  tails: Map<HostSessionId, Promise<void>>
  closed: boolean
}

interface AgentErrorPayload {
  agent: Agent
  turn: number
  step: number
  error: unknown
}

interface InboxPayload {
  agent: Agent
  message: UserMessage
}

interface ClaimedPayload extends InboxPayload {
  turn: number
}

interface WorkspaceMatch {
  workspace: Workspace
  isMain: boolean
}

function invalidParams(detail: string): RequestError {
  return RequestError.invalidParams(undefined, detail)
}

function internalError(detail: string): RequestError {
  return RequestError.internalError(undefined, detail)
}

const INVALID_PARAM_HOST_CODES = new Set([
  'gateway/bad-request',
  'session/not-found',
  'session/agent-busy',
  'session/attachment-invalid',
  'session/invalid-time-zone',
  'session/model-unavailable',
  'session/writer-held',
  'session/conflict',
  'session/fork-unavailable',
  'session/queue-item-not-found',
  'session/steer-unavailable',
  'workspace/not-found',
])

function toRequestError(error: unknown, context: string): RequestError {
  if (error instanceof RequestError) return error
  if (error instanceof AcpInputError || error instanceof ModelConfigError) {
    return invalidParams(error.message)
  }
  const host = hostErrorFields(error)
  if (host !== undefined) {
    if (INVALID_PARAM_HOST_CODES.has(host.code)) return invalidParams(host.message)
    return internalError(`${context} failed: ${host.message}`)
  }
  return internalError(`${context} failed: ${errorMessage(error)}`)
}

function parseSessionId(value: unknown): HostSessionId {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AcpInputError('sessionId must be a non-empty string')
  }
  return value as HostSessionId
}

function validateOptionalFeatures(params: {
  additionalDirectories?: readonly string[] | null
  mcpServers?: readonly unknown[] | null
}): void {
  if (
    params.additionalDirectories !== undefined &&
    params.additionalDirectories !== null &&
    params.additionalDirectories.length > 0
  ) {
    throw new AcpInputError('additionalDirectories is not supported')
  }
  if (params.mcpServers !== undefined && params.mcpServers !== null && params.mcpServers.length > 0) {
    throw new AcpInputError('mcpServers is not supported by this bridge')
  }
}

async function existingDirectory(path: string): Promise<string> {
  try {
    const info = await stat(path)
    if (!info.isDirectory()) throw new Error('not a directory')
    return await realpath(path)
  } catch (error) {
    throw new AcpInputError(`cwd is not an existing directory: ${path} (${errorMessage(error)})`)
  }
}

function failureText(value: unknown): string {
  if (isRecord(value) && typeof value.message === 'string') return value.message
  return errorMessage(value)
}

export class AcpBridge {
  private readonly sessions = new Map<HostSessionId, ManagedSession>()
  private readonly pendingByRequest = new Map<string, PendingPrompt>()
  private readonly pendingBySession = new Map<HostSessionId, Set<PendingPrompt>>()
  private readonly ownership = new Set<string>()
  private readonly connections = new Map<string, ConnectionState>()
  private readonly disposers: Array<() => void> = []
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly config: AcpBridgeConfig,
    private readonly store: StateStore,
  ) {}

  async init(): Promise<void> {
    for (const sessionId of await this.store.readOwned()) this.ownership.add(sessionId)
    const onSessionEvent = this.ctx.on('session/event', (session, event) => {
      this.onSessionEvent(session, event)
    })
    const onInboxInserted = this.ctx.on('agent/inbox/inserted', (payload) => {
      this.onInboxInserted(payload)
    })
    const onInboxClaimed = this.ctx.on('agent/inbox/claimed', (payload) => {
      this.onInboxClaimed(payload)
    })
    const onInboxDiscarded = this.ctx.on('agent/inbox/discarded', (payload) => {
      this.onInboxDiscarded(payload)
    })
    const onAgentError = this.ctx.on('agent/error', (payload) => {
      this.onAgentError(payload)
    })
    const onAgentDisposed = this.ctx.on('agent/disposed', (payload) => {
      this.onAgentDisposed(payload)
    })
    const onApproval = this.ctx.on('approval/request', (request, next) => this.onApproval(request, next), {
      prepend: true,
    })
    this.disposers.push(
      () => {
        onSessionEvent()
      },
      () => {
        onInboxInserted()
      },
      () => {
        onInboxClaimed()
      },
      () => {
        onInboxDiscarded()
      },
      () => {
        onAgentError()
      },
      () => {
        onAgentDisposed()
      },
      () => {
        onApproval()
      },
    )
  }

  handleConnection(input: ReadableStream<Uint8Array>, output: WritableStream<Uint8Array>): void {
    this.assertOpen()
    const connection: ConnectionState = {
      id: randomUUID(),
      attached: new Set(),
      tails: new Map(),
      closed: false,
    }
    const app = createAcpAgentApp({ name: AGENT_NAME })
      .onRequest(methods.agent.initialize, () => this.handleInitialize())
      .onRequest(methods.agent.authenticate, () => ({}))
      .onRequest(methods.agent.session.new, ({ params, signal }) =>
        this.handleNew(connection, params, signal),
      )
      .onRequest(methods.agent.session.list, ({ params, signal }) => this.handleList(params, signal))
      .onRequest(methods.agent.session.resume, ({ params, signal }) =>
        this.handleResume(connection, params, signal),
      )
      .onRequest(methods.agent.session.close, ({ params }) => this.handleClose(connection, params))
      .onRequest(methods.agent.session.setConfigOption, ({ params, signal }) =>
        this.handleSetConfig(connection, params, signal),
      )
      .onRequest(methods.agent.session.prompt, ({ params, signal }) =>
        this.handlePrompt(connection, params, signal),
      )
      .onNotification(methods.agent.session.cancel, ({ params }) => {
        this.handleCancel(connection, params)
      })
    const stream: Stream = ndJsonStream(output, input)
    const acp = app.connect(stream)
    connection.conn = acp.client
    connection.acp = acp
    this.connections.set(connection.id, connection)
    const cleanup = (): void => {
      this.cleanupConnection(connection)
    }
    acp.closed.then(cleanup, cleanup)
  }

  dropConnections(): void {
    for (const connection of [...this.connections.values()]) {
      this.cleanupConnection(connection)
      try {
        connection.acp?.close(new Error('ACP 桥接连接已停用'))
      } catch {
        // 连接已由对端或传输层关闭。
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.dropConnections()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 宿主释放顺序不影响其余监听器清理。
      }
    }
    this.sessions.clear()
    this.pendingByRequest.clear()
    this.pendingBySession.clear()
  }

  private assertOpen(): void {
    if (this.disposed) throw internalError('this ACP bridge has been disposed')
  }

  private warn(message: string): void {
    try {
      this.ctx.logger.warn(message)
    } catch {
      // 日志服务不可用时仍保证会话流程继续。
    }
  }

  private recordOf(sessionId: HostSessionId): ManagedSession {
    let record = this.sessions.get(sessionId)
    if (record === undefined) {
      record = {
        sessionId,
        attachments: new Map(),
        turnOwners: new Map(),
        callTurns: new Map(),
      }
      this.sessions.set(sessionId, record)
    }
    return record
  }

  private async markOwned(sessionId: HostSessionId): Promise<void> {
    if (this.ownership.has(sessionId)) return
    this.ownership.add(sessionId)
    try {
      await this.store.writeOwned([...this.ownership])
    } catch (error) {
      this.ownership.delete(sessionId)
      throw error
    }
  }

  private modelControlFor(record: ManagedSession, agent: Agent): AcpModelControl {
    if (record.modelControl?.agent !== agent) {
      record.modelControl = {
        agent,
        control: new AcpModelControl(this.ctx.llm, agent.model),
      }
    }
    return record.modelControl.control
  }

  private async resolveLiveAgent(sessionId: HostSessionId): Promise<Agent> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId)
    if ('error' in result) throw result.error
    return result.agent
  }

  private attach(record: ManagedSession, connection: ConnectionState): void {
    if (connection.closed) return
    record.attachments.set(connection.id, connection)
    connection.attached.add(record.sessionId)
  }

  private tailOf(connection: ConnectionState, sessionId: HostSessionId): Promise<void> {
    return connection.tails.get(sessionId) ?? Promise.resolve()
  }

  private findWorkspaceForDirectory(cwd: string): WorkspaceMatch | undefined {
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      const environment = this.ctx.workspaceRegistry.environments.get(workspace.defaultEnvironmentId)
      if (environment === undefined) continue
      if (!environment.resources.some((resource) => resource.kind === 'dir' && resource.path === cwd))
        continue
      return { workspace, isMain: environment.resources[0]?.path === cwd }
    }
    return undefined
  }

  private handleInitialize(): InitializeResponse {
    this.assertOpen()
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: AGENT_NAME, version: AGENT_VERSION },
      agentCapabilities: {
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { list: {}, resume: {}, close: {} },
      },
      authMethods: [],
    }
  }

  private async handleNew(
    connection: ConnectionState,
    params: NewSessionRequest,
    signal: AbortSignal,
  ): Promise<NewSessionResponse> {
    this.assertOpen()
    try {
      validateAbsoluteCwd(params.cwd)
      validateOptionalFeatures(params)
    } catch (error) {
      throw toRequestError(error, 'create session')
    }
    let cwd: string
    try {
      cwd = await existingDirectory(params.cwd)
    } catch (error) {
      throw toRequestError(error, 'create session')
    }
    const workspaceMatch = this.findWorkspaceForDirectory(cwd)
    let sessionId: HostSessionId
    try {
      if (workspaceMatch?.isMain === true) {
        sessionId = (await this.ctx.sessionController.create({ workspaceId: workspaceMatch.workspace.id }))
          .sessionId
      } else {
        sessionId = (await this.ctx.sessionController.create({ cwd })).sessionId
        if (workspaceMatch !== undefined) {
          try {
            await workspaceMatch.workspace.attachSession(sessionId)
          } catch (error) {
            throw internalError(
              `session "${sessionId}" was created but could not attach to workspace "${workspaceMatch.workspace.id}": ${errorMessage(error)}`,
            )
          }
        }
      }
    } catch (error) {
      throw toRequestError(error, 'create session')
    }
    try {
      await this.markOwned(sessionId)
    } catch (error) {
      throw toRequestError(error, 'persist session ownership')
    }
    const record = this.recordOf(sessionId)
    let configOptions: SessionConfigOption[]
    try {
      const agent = await this.resolveLiveAgent(sessionId)
      configOptions = await this.modelControlFor(record, agent).options(signal)
    } catch (error) {
      throw toRequestError(error, 'prepare session')
    }
    if (!connection.closed) {
      this.attach(record, connection)
    }
    return { sessionId, configOptions }
  }

  private async handleResume(
    connection: ConnectionState,
    params: ResumeSessionRequest,
    signal: AbortSignal,
  ): Promise<ResumeSessionResponse> {
    this.assertOpen()
    try {
      validateAbsoluteCwd(params.cwd)
      validateOptionalFeatures(params)
      const sessionId = parseSessionId(params.sessionId)
      if (!this.ownership.has(sessionId) && this.config.scope === 'owned') {
        throw invalidParams(
          `session is not bridge-owned: ${sessionId}; set scope to "shared" to attach existing Desktop sessions`,
        )
      }
      const snapshot = await this.ctx.sessionPersistence.stat(sessionId, { signal })
      const header = snapshot?.header ?? this.ctx.sessions.get(sessionId)?.header
      if (header === undefined) throw invalidParams(`session is not resumable: ${sessionId}`)
      if (header.origin === 'subagent') {
        throw invalidParams(`session is not resumable (subagent session): ${sessionId}`)
      }
      if (!(await sameDirectory(header.cwd, params.cwd))) {
        throw invalidParams(`session cwd does not match: ${params.cwd}`)
      }
      const agent = await this.resolveLiveAgent(sessionId)
      const record = this.recordOf(sessionId)
      const configOptions = await this.modelControlFor(record, agent).options(signal)
      await this.markOwned(sessionId)
      this.attach(record, connection)
      return { configOptions }
    } catch (error) {
      throw toRequestError(error, 'resume session')
    }
  }

  private async handleList(params: ListSessionsRequest, signal: AbortSignal): Promise<ListSessionsResponse> {
    this.assertOpen()
    try {
      if (params.cwd !== undefined && params.cwd !== null) validateAbsoluteCwd(params.cwd)
      const cursor = decodeSessionListCursor(params.cursor)
      const { items } = await this.ctx.sessionController.list({}, signal)
      const entries: Array<{ sessionId: HostSessionId; cwd: string; updatedAt: number }> = []
      for (const row of items) {
        if (row.origin === 'subagent') continue
        if (row.cwd === undefined || !isAbsolute(row.cwd)) continue
        if (!this.ownership.has(row.sessionId)) {
          if (this.config.scope !== 'shared') continue
        }
        if (params.cwd !== undefined && params.cwd !== null && !(await sameDirectory(row.cwd, params.cwd)))
          continue
        entries.push({ sessionId: row.sessionId, cwd: row.cwd, updatedAt: row.updatedAt })
      }
      entries.sort(
        (left, right) =>
          right.updatedAt - left.updatedAt ||
          Buffer.compare(Buffer.from(left.sessionId), Buffer.from(right.sessionId)),
      )
      const remaining =
        cursor === undefined ? entries : entries.filter((entry) => isAfterSessionListCursor(entry, cursor))
      const page = remaining.slice(0, this.config.sessionListPageSize)
      const next = remaining.length > page.length ? page.at(-1) : undefined
      return {
        sessions: page.map(({ sessionId, cwd }) => ({ sessionId, cwd })),
        ...(next === undefined ? {} : { nextCursor: encodeSessionListCursor(next) }),
      }
    } catch (error) {
      throw toRequestError(error, 'list sessions')
    }
  }

  private handleClose(connection: ConnectionState, params: CloseSessionRequest): CloseSessionResponse {
    this.assertOpen()
    try {
      const sessionId = parseSessionId(params.sessionId)
      const record = this.sessions.get(sessionId)
      if (record?.attachments.get(connection.id) !== connection) {
        throw invalidParams(`session is not attached to this connection: ${sessionId}`)
      }
      for (const pending of this.pendingBySession.get(sessionId) ?? []) {
        if (pending.connectionId === connection.id && !pending.done) {
          throw invalidParams(`session is busy: a prompt from this connection is in flight for ${sessionId}`)
        }
      }
      record.attachments.delete(connection.id)
      connection.attached.delete(sessionId)
      return {}
    } catch (error) {
      throw toRequestError(error, 'close session')
    }
  }

  private async handleSetConfig(
    connection: ConnectionState,
    params: SetSessionConfigOptionRequest,
    signal: AbortSignal,
  ): Promise<SetSessionConfigOptionResponse> {
    this.assertOpen()
    try {
      const sessionId = parseSessionId(params.sessionId)
      const record = this.sessions.get(sessionId)
      if (record?.attachments.get(connection.id) !== connection) {
        throw invalidParams(`session is not attached to this connection: ${sessionId}`)
      }
      const agent = await this.resolveLiveAgent(sessionId)
      const configOptions = await this.modelControlFor(record, agent).set(
        params.configId,
        params.value,
        signal,
      )
      return { configOptions }
    } catch (error) {
      throw toRequestError(error, 'set session config option')
    }
  }

  private async handlePrompt(
    connection: ConnectionState,
    params: PromptRequest,
    signal: AbortSignal,
  ): Promise<PromptResponse> {
    this.assertOpen()
    let sessionId: HostSessionId
    let text: string
    try {
      sessionId = parseSessionId(params.sessionId)
      const record = this.sessions.get(sessionId)
      if (record?.attachments.get(connection.id) !== connection) {
        throw invalidParams(`session is not attached to this connection: ${sessionId}`)
      }
      if (!Array.isArray(params.prompt)) throw new AcpInputError('prompt must be an array')
      text = admitPromptContent(params.prompt as readonly ContentBlock[])
    } catch (error) {
      throw toRequestError(error, 'prompt')
    }
    const requestId = randomUUID()
    const deferred = createDeferred<StopReason>()
    const pending: PendingPrompt = {
      requestId,
      sessionId,
      connectionId: connection.id,
      deferred,
      promise: deferred.promise,
      turnEnded: false,
      cancelRequested: false,
      done: false,
    }
    // 处理函数 await 之前可能就有 agent/error 或断线结算，先挂空 catch 防未处理拒绝。
    void pending.promise.catch(() => {})
    this.pendingByRequest.set(requestId, pending)
    let sessionPending = this.pendingBySession.get(sessionId)
    if (sessionPending === undefined) {
      sessionPending = new Set()
      this.pendingBySession.set(sessionId, sessionPending)
    }
    sessionPending.add(pending)
    try {
      await this.ctx.sessionController.prompt(
        {
          sessionId,
          requestId: requestId as SessionRequestId,
          mode: 'queue',
          content: [{ type: 'text', text }],
        },
        signal,
      )
    } catch (error) {
      pending.done = true
      this.releasePending(pending)
      throw toRequestError(error, 'prompt')
    }
    try {
      return { stopReason: await pending.promise }
    } catch (error) {
      throw toRequestError(error, 'prompt')
    }
  }

  private handleCancel(connection: ConnectionState, params: CancelNotification): void {
    const sessionId = params.sessionId as HostSessionId
    const record = this.sessions.get(sessionId)
    if (record?.attachments.get(connection.id) !== connection) return
    for (const pending of [...(this.pendingBySession.get(sessionId) ?? [])]) {
      if (pending.done || pending.connectionId !== connection.id) continue
      pending.cancelRequested = true
      if (pending.turn !== undefined) {
        if (!pending.turnEnded) this.cancelHostTurnIfOurs(pending)
      } else {
        void this.cancelQueuedPending(pending)
      }
    }
  }

  private cancelHostTurnIfOurs(pending: PendingPrompt): void {
    if (pending.done || pending.turnEnded) return
    const record = this.sessions.get(pending.sessionId)
    if (record === undefined || record.activeTurn !== pending.turn) return
    const connection = this.connections.get(pending.connectionId)
    if (connection === undefined || connection.closed || record.attachments.get(connection.id) !== connection)
      return
    if (pending.agent === undefined || this.ctx.agents.get(pending.sessionId) !== pending.agent) return
    this.cancelHostTurn(pending.sessionId, pending)
  }

  private async cancelQueuedPending(pending: PendingPrompt): Promise<void> {
    let itemId = pending.messageId
    if (itemId === undefined) {
      try {
        const state = await this.ctx.sessionController.state(
          { sessionId: pending.sessionId },
          new AbortController().signal,
        )
        const item = state.queue?.find((entry) => entry.rpcId === pending.requestId)
        if (item !== undefined) {
          itemId = item.id
          pending.messageId = item.id
        }
      } catch (error) {
        this.warn(`读取 ACP 会话队列失败: ${errorMessage(error)}`)
      }
    }
    if (itemId === undefined) return
    try {
      await this.ctx.sessionController.updateQueue({
        sessionId: pending.sessionId,
        itemId: itemId as SessionQueuedItem['id'],
        action: { kind: 'remove' },
      })
      if (!pending.done && pending.turn === undefined) this.resolvePending(pending, 'cancelled')
    } catch (error) {
      const host = hostErrorFields(error)
      if (host?.code !== 'session/queue-item-not-found') {
        this.warn(`取消 ACP 队列提示失败: ${errorMessage(error)}`)
      }
    }
  }

  private removeQueuedItem(pending: PendingPrompt, itemId: string): void {
    let result: Promise<unknown>
    try {
      result = Promise.resolve(
        this.ctx.sessionController.updateQueue({
          sessionId: pending.sessionId,
          itemId: itemId as SessionQueuedItem['id'],
          action: { kind: 'remove' },
        }),
      )
    } catch (error) {
      this.warn(`移除已取消的 ACP 队列项失败: ${errorMessage(error)}`)
      return
    }
    void result.catch((error: unknown) => {
      const host = hostErrorFields(error)
      if (host?.code === 'session/queue-item-not-found') return
      this.warn(`移除已取消的 ACP 队列项失败: ${errorMessage(error)}`)
    })
  }

  private cancelHostTurn(sessionId: HostSessionId, pending: PendingPrompt): void {
    if (pending.done) return
    try {
      void Promise.resolve(this.ctx.sessionController.cancel({ sessionId })).catch((error: unknown) => {
        this.warn(`取消 ACP 会话回合失败: ${errorMessage(error)}`)
      })
    } catch (error) {
      this.warn(`取消 ACP 会话回合失败: ${errorMessage(error)}`)
    }
  }

  private releasePending(pending: PendingPrompt): void {
    this.pendingByRequest.delete(pending.requestId)
    const sessionPending = this.pendingBySession.get(pending.sessionId)
    if (sessionPending !== undefined) {
      sessionPending.delete(pending)
      if (sessionPending.size === 0) this.pendingBySession.delete(pending.sessionId)
    }
    const record = this.sessions.get(pending.sessionId)
    if (
      record !== undefined &&
      pending.turn !== undefined &&
      record.turnOwners.get(pending.turn) === pending
    ) {
      record.turnOwners.delete(pending.turn)
    }
  }

  private resolvePending(pending: PendingPrompt, stopReason: StopReason): void {
    if (pending.done) return
    pending.done = true
    this.releasePending(pending)
    pending.deferred.resolve(stopReason)
  }

  private rejectPending(pending: PendingPrompt, error: unknown): void {
    if (pending.done) return
    pending.done = true
    this.releasePending(pending)
    pending.deferred.reject(error)
  }

  private enqueueUpdate(sessionId: HostSessionId, connection: ConnectionState, update: SessionUpdate): void {
    const run = this.tailOf(connection, sessionId)
      .catch(() => {})
      .then(async () => {
        if (connection.closed) return
        const record = this.sessions.get(sessionId)
        if (record?.attachments.get(connection.id) !== connection) return
        const conn = connection.conn
        if (conn === undefined) return
        try {
          const notification: SessionNotification = { sessionId, update }
          await conn.notify(methods.client.session.update, notification)
        } catch (error) {
          this.warn(`发送 ACP 会话更新失败: ${errorMessage(error)}`)
        }
      })
    connection.tails.set(sessionId, run)
  }

  private broadcastUpdate(record: ManagedSession, update: SessionUpdate): void {
    for (const connection of [...record.attachments.values()]) {
      this.enqueueUpdate(record.sessionId, connection, update)
    }
  }

  private onSessionEvent(session: Session, event: SessionEvent): void {
    const record = this.sessions.get(session.id)
    if (record === undefined) return
    if (event.type === 'turn/start') {
      record.activeTurn = event.data.turn
      return
    }
    if (event.type === 'assistant/message') {
      if (record.attachments.size === 0) return
      let updates: SessionUpdate[]
      try {
        updates = assistantUpdates(event)
      } catch (error) {
        this.warn(`转换 ACP assistant 更新失败: ${errorMessage(error)}`)
        return
      }
      for (const update of updates) this.broadcastUpdate(record, update)
      return
    }
    if (event.type === 'tool/call') {
      record.callTurns.set(event.data.callId, event.data.turn)
      this.broadcastUpdate(record, toolCallUpdate(event))
      return
    }
    if (event.type === 'tool/result') {
      this.broadcastUpdate(record, toolResultUpdate(event))
      return
    }
    if (event.type !== 'turn/end') return
    const turn = event.data.turn
    if (record.activeTurn === turn) record.activeTurn = undefined
    for (const [callId, callTurn] of record.callTurns) {
      if (callTurn === turn) record.callTurns.delete(callId)
    }
    const pending = record.turnOwners.get(turn)
    record.turnOwners.delete(turn)
    if (pending === undefined || pending.done || pending.turn !== turn) return
    pending.turnEnded = true
    const connection = this.connections.get(pending.connectionId)
    if (connection === undefined || connection.closed) {
      this.resolvePending(pending, 'cancelled')
      return
    }
    const reason = event.data.reason
    void this.tailOf(connection, session.id)
      .catch(() => {})
      .then(() => {
        if (pending.done) return
        if (pending.cancelRequested) {
          this.resolvePending(pending, 'cancelled')
          return
        }
        if (reason.kind === 'error') {
          this.rejectPending(pending, internalError(`turn failed: ${failureText(reason.error)}`))
          return
        }
        this.resolvePending(pending, turnEndToStopReason(reason))
      })
  }

  private pendingForMessage(payload: InboxPayload): PendingPrompt | undefined {
    const source = payload.message.source as { rpcId?: unknown }
    if (typeof source.rpcId !== 'string') return undefined
    const pending = this.pendingByRequest.get(source.rpcId)
    if (pending === undefined || pending.done) return undefined
    if (pending.sessionId !== payload.agent.session.id) return undefined
    if (pending.agent !== undefined && pending.agent !== payload.agent) return undefined
    return pending
  }

  private onInboxInserted(payload: InboxPayload): void {
    const pending = this.pendingForMessage(payload)
    if (pending === undefined) return
    pending.agent = payload.agent
    pending.messageId = payload.message.id
    // 宿主 cancel 保留 inbox：未开步就被中止的已认领消息会退回队列，必须同步移除，避免取消后重新运行。
    if (pending.cancelRequested && pending.turn !== undefined && !pending.turnEnded) {
      this.removeQueuedItem(pending, payload.message.id)
    }
  }

  private onInboxClaimed(payload: ClaimedPayload): void {
    const pending = this.pendingForMessage(payload)
    if (pending === undefined) return
    const record = this.sessions.get(pending.sessionId)
    if (record === undefined) return
    pending.agent = payload.agent
    pending.messageId = payload.message.id
    pending.turn = payload.turn
    record.turnOwners.set(payload.turn, pending)
    if (pending.cancelRequested) {
      // inbox/claimed 在 Agent 事件派发中同步触发，推迟到当前派发栈外再请求取消。
      queueMicrotask(() => {
        if (pending.done || pending.turnEnded) return
        this.cancelHostTurnIfOurs(pending)
      })
    }
  }

  private onInboxDiscarded(payload: InboxPayload): void {
    const pending = this.pendingForMessage(payload)
    if (pending === undefined || pending.turn !== undefined) return
    setImmediate(() => {
      if (pending.done || pending.turn !== undefined) return
      const agent = pending.agent ?? payload.agent
      const stillQueued = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some((message) => {
        const source = message.source as { rpcId?: unknown }
        return source.rpcId === pending.requestId
      })
      if (stillQueued) return
      if (pending.cancelRequested) {
        this.resolvePending(pending, 'cancelled')
        return
      }
      this.rejectPending(pending, internalError('prompt was removed from the inbox before it ran'))
    })
  }

  private onAgentDisposed(payload: { agent: Agent }): void {
    const sessionId = payload.agent.session.id
    for (const pending of [...(this.pendingBySession.get(sessionId) ?? [])]) {
      if (pending.done || pending.agent !== payload.agent) continue
      setImmediate(() => {
        if (pending.done) return
        if (pending.turn !== undefined && pending.turnEnded) return
        this.rejectPending(
          pending,
          internalError(
            pending.turn === undefined
              ? 'prompt was not admitted: the session Agent was disposed'
              : 'prompt was not completed: the session Agent was disposed',
          ),
        )
      })
    }
  }

  private onAgentError(payload: AgentErrorPayload): void {
    const record = this.sessions.get(payload.agent.session.id)
    if (record === undefined) return
    const pending = record.turnOwners.get(payload.turn)
    if (
      pending === undefined ||
      pending.done ||
      pending.turnEnded ||
      pending.turn !== payload.turn ||
      pending.agent !== payload.agent
    )
      return
    const message = errorMessage(payload.error)
    setImmediate(() => {
      if (pending.done || pending.turnEnded) return
      this.rejectPending(pending, internalError(`turn failed: ${message}`))
    })
  }

  private async onApproval(
    request: ApprovalRequest,
    next: () => Promise<ApprovalOutcome>,
  ): Promise<ApprovalOutcome> {
    const sessionId = request.agent.session.id
    const record = this.sessions.get(sessionId)
    if (
      record === undefined ||
      request.callId === undefined ||
      this.ctx.agents.get(request.agent.id) !== request.agent
    )
      return next()
    const turn = record.callTurns.get(request.callId)
    if (turn === undefined) return next()
    const pending = record.turnOwners.get(turn)
    if (
      pending === undefined ||
      pending.done ||
      pending.turnEnded ||
      pending.turn !== turn ||
      pending.agent !== request.agent
    )
      return next()
    const connection = this.connections.get(pending.connectionId)
    if (connection === undefined || connection.closed || record.attachments.get(connection.id) !== connection)
      return next()
    const conn = connection.conn
    if (conn === undefined) return next()
    const permissionRequest: RequestPermissionRequest = {
      sessionId,
      toolCall: { toolCallId: request.callId },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }
    try {
      await this.tailOf(connection, sessionId).catch(() => {})
      if (
        connection.closed ||
        record.attachments.get(connection.id) !== connection ||
        pending.done ||
        pending.turnEnded
      )
        return await next()
      if (request.signal?.aborted === true) return 'cancelled'
      const { outcome } = await conn.request(
        methods.client.session.requestPermission,
        permissionRequest,
        request.signal === undefined ? undefined : { cancellationSignal: request.signal },
      )
      if (outcome.outcome === 'cancelled') return 'cancelled'
      return outcome.optionId === 'allow-once' ? 'allowed-once' : 'rejected'
    } catch (error) {
      if (request.signal?.aborted === true) return 'cancelled'
      this.warn(`处理 ACP 权限请求失败: ${errorMessage(error)}`)
      return await next()
    }
  }

  private cleanupConnection(connection: ConnectionState): void {
    connection.closed = true
    for (const pending of [...this.pendingByRequest.values()]) {
      if (pending.connectionId !== connection.id) continue
      this.resolvePending(pending, 'cancelled')
    }
    for (const sessionId of connection.attached) {
      const record = this.sessions.get(sessionId)
      if (record?.attachments.get(connection.id) === connection) record.attachments.delete(connection.id)
    }
    connection.attached.clear()
    connection.tails.clear()
    this.connections.delete(connection.id)
  }
}
