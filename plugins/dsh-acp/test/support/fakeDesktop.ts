import type { Context } from '@deepseek-ai/cordis'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

type Hook = (...args: any[]) => any

interface RegisteredHook {
  fn: Hook
}

export class FakeEvents {
  private readonly hooks = new Map<string, RegisteredHook[]>()

  on(name: string, fn: Hook, options?: { prepend?: boolean }): () => void {
    const list = this.hooks.get(name) ?? []
    const entry: RegisteredHook = { fn }
    if (options?.prepend === true) list.unshift(entry)
    else list.push(entry)
    this.hooks.set(name, list)
    return () => {
      const current = this.hooks.get(name)
      if (current === undefined) return false
      const index = current.indexOf(entry)
      if (index >= 0) current.splice(index, 1)
      return true
    }
  }

  emit(name: string, ...args: unknown[]): void {
    for (const entry of [...(this.hooks.get(name) ?? [])]) entry.fn(...args)
  }

  async waterfall(
    name: string,
    payload: unknown,
    fallback: (payload: unknown) => Promise<unknown>,
  ): Promise<unknown> {
    const list = [...(this.hooks.get(name) ?? [])]
    let index = 0
    const next = async (): Promise<unknown> => {
      const entry = list[index]
      index += 1
      if (entry === undefined) return fallback(payload)
      return await entry.fn(payload, next)
    }
    return await next()
  }
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export interface FakeModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export class FakeModel {
  private selection: FakeModelSelection

  constructor(selection: FakeModelSelection) {
    this.selection = { ...selection }
  }

  current(): FakeModelSelection {
    return { ...this.selection }
  }

  select(selection: FakeModelSelection): void {
    this.selection = { ...selection }
  }
}

export interface FakeSession {
  id: string
  cwd?: string
  createdAt: number
  updatedAt: number
  running: boolean
  origin?: 'subagent' | 'side' | 'rewind'
  parentSessionId?: string
  persisted: boolean
  seq: number
  agent?: FakeAgent
  header: {
    id: string
    cwd?: string
    origin?: 'subagent' | 'side' | 'rewind'
    parentSession?: string
    createdAt: number
  }
}

export interface FakeRun {
  cancelled: boolean
  cancel(): void
}

export interface FakeAgent {
  id: string
  session: FakeSession
  status: 'idle' | 'running'
  model: FakeModel
  cancelCalls: number
  currentRun?: FakeRun
  pending: FakePendingTurn[]
  runningDriver: boolean
  pendingInput: string[]
  queueItems: unknown[]
}

interface FakePromptSource {
  kind: 'user'
  rpcId?: string
}

interface FakePendingTurn {
  id: string
  text: string
  source: FakePromptSource
}

export interface FakeWorkspace {
  id: string
  title: string
  defaultEnvironmentId: string
  sessionIds: string[]
  createdAt: string
  updatedAt: string
  attachSession(sessionId: string): Promise<void>
  setTitle(title: string): Promise<void>
}

interface FakeEnvironment {
  id: string
  resources: Array<{ kind: 'dir'; path: string }>
}

interface PromptContentPart {
  type: string
  text?: string
}

interface PromptRequestLike {
  sessionId: string
  requestId: string
  mode: string
  content: PromptContentPart[]
}

interface RemoteFailure extends Error {
  code: string
}

function remoteFailure(code: string, message: string): RemoteFailure {
  return Object.assign(new Error(message), { code })
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

export const DEEPSEEK_REASONING_MODEL: FakeModelSelection = {
  provider: 'deepseek',
  model: 'deepseek-reasoner',
}

const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'other', name: 'Other' },
]

const MODELS: Record<string, Array<{ id: string; name: string; description?: string }>> = {
  deepseek: [
    { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning model' },
  ],
  other: [{ id: 'other-model', name: 'Other Model' }],
}

export class FakeDesktop {
  readonly events = new FakeEvents()
  readonly sessions = new Map<string, FakeSession>()
  readonly agents = new Map<string, FakeAgent>()
  readonly workspaces: FakeWorkspace[] = []
  readonly environments = new Map<string, FakeEnvironment>()
  readonly warnings: string[] = []
  readonly uiApprovalRequests: Array<{ agentId: string; toolName: string; callId?: string }> = []
  readonly approvalOutcomes: Array<{ callId: string; outcome: string }> = []
  readonly slowGates: Array<Deferred<void>> = []
  readonly disposers: Array<() => Promise<void> | void> = []
  readonly defaultSelection: FakeModelSelection
  uiApprovalAnswer: ApprovalOutcome | undefined = 'rejected'
  defaultCwd = process.cwd()
  createCalls: Array<Record<string, unknown>> = []
  resolveCalls: string[] = []
  promptCalls: PromptRequestLike[] = []
  cancelCalls: string[] = []
  updateQueueCalls: Array<{ sessionId: string; itemId: string; action: { kind: string } }> = []
  private idCounter = 0
  private turnCounter = 0
  turnStarts = 0
  private workspaceCounter = 0
  private messageCounter = 0
  private desktopCounter = 0
  readonly ctx: Context
  readonly llm: Record<string, unknown>

  constructor(options?: { defaultSelection?: FakeModelSelection }) {
    this.defaultSelection = options?.defaultSelection ?? DEEPSEEK_REASONING_MODEL
    this.events.on(
      'approval/request',
      (request: { agent: FakeAgent; toolName: string; callId?: string }, next: () => Promise<unknown>) => {
        this.uiApprovalRequests.push({
          agentId: request.agent.id,
          toolName: request.toolName,
          ...(request.callId === undefined ? {} : { callId: request.callId }),
        })
        if (this.uiApprovalAnswer === undefined) return next()
        return Promise.resolve(this.uiApprovalAnswer)
      },
    )
    this.llm = this.createLlm()
    const sessionController = {
      create: async (request: { workspaceId?: string; cwd?: string; agentPreset?: string }) => {
        this.createCalls.push({ ...request })
        if (request.workspaceId !== undefined && request.cwd !== undefined) {
          throw remoteFailure('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both')
        }
        let cwd: string
        let workspace: FakeWorkspace | undefined
        if (request.workspaceId !== undefined) {
          workspace = this.workspaces.find((item) => item.id === request.workspaceId)
          if (workspace === undefined) throw remoteFailure('workspace/not-found', 'workspace not found')
          cwd = this.environments.get(workspace.defaultEnvironmentId)?.resources[0]?.path ?? this.defaultCwd
        } else {
          cwd = request.cwd ?? this.defaultCwd
        }
        const session = this.addSession({ cwd, live: true })
        if (workspace !== undefined) await workspace.attachSession(session.id)
        return { sessionId: session.id }
      },
      resolveAgent: async (sessionId: string) => {
        this.resolveCalls.push(sessionId)
        const session = this.sessions.get(sessionId)
        if (session === undefined) {
          return { error: remoteFailure('session/not-found', `session "${sessionId}" not found`) }
        }
        if (session.origin === 'subagent') {
          return {
            error: remoteFailure('session/agent-busy', `session "${sessionId}" is owned by subagent routing`),
          }
        }
        if (session.agent === undefined) {
          const agent = this.addAgent(session)
          return { agent }
        }
        return { agent: session.agent }
      },
      list: async () => ({
        items: [...this.sessions.values()].map((session) => ({
          sessionId: session.id,
          updatedAt: session.updatedAt,
          running: session.running || session.agent?.status === 'running',
          blank: false,
          ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
          ...(session.origin === undefined ? {} : { origin: session.origin }),
          ...(session.parentSessionId === undefined ? {} : { parentSessionId: session.parentSessionId }),
          agentAvailable: session.agent !== undefined,
        })),
      }),
      state: async (request: { sessionId: string }) => {
        const session = this.sessions.get(request.sessionId)
        if (session === undefined)
          throw remoteFailure('session/not-found', `session "${request.sessionId}" not found`)
        const agent = session.agent
        const pendingQueue =
          agent?.pending.map((item) => ({
            id: item.id,
            placement: 'queued' as const,
            ...(item.source.rpcId === undefined ? {} : { rpcId: item.source.rpcId }),
            content: [{ type: 'text', text: item.text }],
          })) ?? []
        return {
          cursor: session.seq,
          active: agent !== undefined,
          running: agent?.status === 'running' || session.running,
          queue: agent === undefined ? null : [...pendingQueue, ...agent.queueItems],
          pendingInput: agent?.pendingInput ?? [],
        }
      },
      prompt: async (request: PromptRequestLike, signal: AbortSignal) => {
        this.promptCalls.push(request)
        if (signal.aborted) throw signal.reason ?? new Error('aborted')
        const found = await sessionController.resolveAgent(request.sessionId)
        if ('error' in found) throw found.error
        const agent = found.agent as FakeAgent
        const text = request.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text ?? '')
          .join('')
        this.enqueuePrompt(agent, text, request.requestId)
        return { accepted: true }
      },
      updateQueue: async (request: { sessionId: string; itemId: string; action: { kind: string } }) => {
        this.updateQueueCalls.push(request)
        const agent = this.agents.get(request.sessionId)
        if (agent === undefined)
          throw remoteFailure('session/queue-item-not-found', 'queued item is no longer pending')
        if (request.action.kind !== 'remove') {
          throw remoteFailure('session/steer-unavailable', 'fake updateQueue supports only remove')
        }
        const index = agent.pending.findIndex((item) => item.id === request.itemId)
        if (index === -1)
          throw remoteFailure('session/queue-item-not-found', 'queued item is no longer pending')
        const removed = agent.pending.splice(index, 1)[0]
        if (removed !== undefined) {
          this.events.emit('agent/inbox/discarded', {
            agent,
            message: {
              id: removed.id,
              source: removed.source,
              content: [{ type: 'text', text: removed.text }],
            },
          })
        }
        return { accepted: true }
      },
      cancel: (request: { sessionId: string }) => {
        this.cancelCalls.push(request.sessionId)
        const agent = this.agents.get(request.sessionId)
        if (agent === undefined)
          throw remoteFailure('session/not-found', `session "${request.sessionId}" not found`)
        agent.cancelCalls += 1
        agent.currentRun?.cancel()
        return { accepted: true }
      },
    }
    const workspaceRegistry = {
      list: () => this.workspaces,
      get: (id: string) => this.workspaces.find((workspace) => workspace.id === id),
      environments: {
        get: (id: string) => this.environments.get(id),
        require: (id: string) => {
          const environment = this.environments.get(id)
          if (environment === undefined) throw new Error(`unknown environment: ${id}`)
          return environment
        },
        mainDirectory: (id: string) => {
          const environment = this.environments.get(id)
          const main = environment?.resources[0]?.path
          if (main === undefined) throw new Error(`unknown environment: ${id}`)
          return main
        },
      },
      resolveByPath: async (path: string) =>
        this.workspaces.find((workspace) => {
          const env = this.environments.get(workspace.defaultEnvironmentId)
          return env?.resources[0]?.path === path
        }),
      archivedSessionIds: [] as string[],
    }
    const sessionPersistence = {
      stat: async (sessionId: string) => {
        const session = this.sessions.get(sessionId)
        if (session === undefined || !session.persisted) return undefined
        return { header: session.header, revision: 'rev', formatStatus: 'current' }
      },
    }
    const sessions = {
      get: (sessionId: string) => {
        const session = this.sessions.get(sessionId)
        return session?.agent === undefined ? undefined : session
      },
    }
    const agents = {
      get: (sessionId: string) => this.agents.get(sessionId),
    }
    this.ctx = {
      logger: {
        warn: (message: string) => {
          this.warnings.push(message)
        },
        info: (message: string) => {
          this.warnings.push(message)
        },
        error: (message: string) => {
          this.warnings.push(message)
        },
      },
      effect: (execute: () => unknown) => {
        const disposer = execute()
        if (typeof disposer === 'function') this.disposers.push(disposer as () => Promise<void> | void)
        return { dispose: async () => {} }
      },
      on: (name: string, fn: Hook, options?: { prepend?: boolean }) => this.events.on(name, fn, options),
      sessionController,
      sessionPersistence,
      sessions,
      agents,
      workspaceRegistry,
      llm: this.llm,
    } as unknown as Context
  }

  addWorkspace(mainDir: string, extraResources: string[] = [], title = 'Test Workspace'): FakeWorkspace {
    this.workspaceCounter += 1
    const environmentId = `env-${this.workspaceCounter}`
    this.environments.set(environmentId, {
      id: environmentId,
      resources: [mainDir, ...extraResources].map((path) => ({ kind: 'dir', path })),
    })
    const now = new Date().toISOString()
    const workspace: FakeWorkspace = {
      id: `workspace-${this.workspaceCounter}`,
      title,
      defaultEnvironmentId: environmentId,
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
      attachSession: async (sessionId: string) => {
        if (this.sessions.get(sessionId) === undefined) throw new Error(`session "${sessionId}" not found`)
        if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds.unshift(sessionId)
        workspace.updatedAt = new Date().toISOString()
      },
      setTitle: async (nextTitle: string) => {
        workspace.title = nextTitle
      },
    }
    this.workspaces.push(workspace)
    return workspace
  }

  addSession(
    options: {
      cwd?: string
      origin?: 'subagent' | 'side' | 'rewind'
      parentSessionId?: string
      persisted?: boolean
      running?: boolean
      live?: boolean
      updatedAt?: number
    } = {},
  ): FakeSession {
    this.idCounter += 1
    const id = `session-${this.idCounter}`
    const now = options.updatedAt ?? Date.now()
    const session: FakeSession = {
      id,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      createdAt: now,
      updatedAt: now,
      running: options.running === true,
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.parentSessionId === undefined ? {} : { parentSessionId: options.parentSessionId }),
      persisted: options.persisted !== false,
      seq: 0,
      header: {
        id,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.origin === undefined ? {} : { origin: options.origin }),
        ...(options.parentSessionId === undefined ? {} : { parentSession: options.parentSessionId }),
        createdAt: now,
      },
    }
    this.sessions.set(id, session)
    if (options.live === true) {
      const agent = this.addAgent(session)
      if (options.running === true) agent.status = 'running'
    }
    return session
  }

  addAgent(session: FakeSession): FakeAgent {
    const agent: FakeAgent = {
      id: session.id,
      session,
      status: 'idle',
      model: new FakeModel(this.defaultSelection),
      cancelCalls: 0,
      pending: [],
      runningDriver: false,
      pendingInput: [],
      queueItems: [],
    }
    session.agent = agent
    this.agents.set(session.id, agent)
    return agent
  }

  async desktopPrompt(sessionId: string, text: string): Promise<string> {
    const requestId = `desktop-${++this.desktopCounter}`
    const controller = this.ctx.sessionController as unknown as {
      prompt(
        request: {
          sessionId: string
          requestId: string
          mode: string
          content: Array<{ type: 'text'; text: string }>
        },
        signal: AbortSignal,
      ): Promise<unknown>
    }
    await controller.prompt(
      { sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] },
      new AbortController().signal,
    )
    return requestId
  }

  async dispose(): Promise<void> {
    for (const disposer of this.disposers.splice(0).reverse()) await disposer()
  }

  releaseSlow(): void {
    for (const gate of this.slowGates.splice(0)) gate.resolve()
  }

  async requestApproval(payload: {
    agent: FakeAgent
    toolName: string
    callId: string
    reason?: string
  }): Promise<string> {
    const outcome = await this.events.waterfall(
      'approval/request',
      {
        agent: payload.agent,
        toolName: payload.toolName,
        callId: payload.callId,
        ...(payload.reason === undefined ? {} : { reason: payload.reason }),
      },
      async () => 'unavailable',
    )
    const result = typeof outcome === 'string' ? outcome : 'unavailable'
    this.approvalOutcomes.push({ callId: payload.callId, outcome: result })
    return result
  }

  async runApprovalDirectly(sessionId: string): Promise<string> {
    const agent = this.agents.get(sessionId)
    if (agent === undefined) throw new Error(`no live agent for ${sessionId}`)
    return this.requestApproval({ agent, toolName: 'test_tool', callId: `direct-${this.turnCounter + 1}` })
  }

  waitForIdle(sessionId: string): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => {
        const agent = this.agents.get(sessionId)
        if (agent === undefined || agent.status === 'idle') resolve()
        else setTimeout(check, 5)
      }
      check()
    })
  }

  private emitSessionEvent(session: FakeSession, type: string, data: unknown): void {
    session.seq += 1
    this.events.emit('session/event', session, {
      type,
      seq: session.seq,
      time: Date.now(),
      data,
    })
  }

  private emitStatus(agent: FakeAgent, status: 'idle' | 'running'): void {
    agent.status = status
    agent.session.running = status === 'running'
    this.events.emit('agent/status', { agent, status })
  }

  private enqueuePrompt(agent: FakeAgent, text: string, rpcId?: string): void {
    const item: FakePendingTurn = {
      id: `message-${++this.messageCounter}`,
      text,
      source: { kind: 'user', ...(rpcId === undefined ? {} : { rpcId }) },
    }
    agent.pending.push(item)
    this.events.emit('agent/inbox/inserted', {
      agent,
      message: {
        id: item.id,
        source: item.source,
        content: [{ type: 'text', text }],
      },
    })
    this.pump(agent)
  }

  private pump(agent: FakeAgent): void {
    if (agent.runningDriver) return
    agent.runningDriver = true
    void (async () => {
      this.emitStatus(agent, 'running')
      while (agent.pending.length > 0) {
        await nextTick()
        if (agent.pending.length === 0) break
        const item = agent.pending.shift()
        if (item === undefined) break
        await this.executeTurn(agent, item)
      }
      agent.runningDriver = false
      this.emitStatus(agent, 'idle')
      if (agent.pending.length > 0) this.pump(agent)
    })()
  }

  private async executeTurn(agent: FakeAgent, item: FakePendingTurn): Promise<void> {
    const text = item.text
    const turn = ++this.turnCounter
    this.turnStarts += 1
    this.emitSessionEvent(agent.session, 'turn/start', { turn })
    const message = {
      id: item.id,
      source: item.source,
      content: [{ type: 'text', text }],
    }
    this.events.emit('agent/inbox/claimed', { agent, message, turn })
    this.emitSessionEvent(agent.session, 'user/message', message)
    let cancelled = false
    const cancelGate = createDeferred<void>()
    const run: FakeRun = {
      cancelled: false,
      cancel: () => {
        if (run.cancelled) return
        run.cancelled = true
        cancelled = true
        cancelGate.resolve()
      },
    }
    agent.currentRun = run
    try {
      if (text.includes('[slow]')) {
        const gate = createDeferred<void>()
        this.slowGates.push(gate)
        await gate.promise
        if (run.cancelled) cancelled = true
      } else if (text.includes('[cancel]') || text.includes('[cancel-return]')) {
        await cancelGate.promise
        cancelled = true
      }
      if (cancelled) {
        if (text.includes('[cancel-return]')) {
          // 模拟宿主 cancel({ keepInbox: true }) 在未开步时把已认领消息退回 inbox。
          agent.pending.unshift({ ...item })
          this.events.emit('agent/inbox/inserted', { agent, message })
        }
        this.emitSessionEvent(agent.session, 'turn/end', {
          turn,
          reason: { kind: 'aborted', reason: 'user' },
        })
        return
      }
      if (text.includes('[error]')) {
        const error = new Error('scripted failure')
        this.events.emit('agent/error', { agent, turn, step: 1, error })
        this.emitSessionEvent(agent.session, 'turn/end', {
          turn,
          reason: { kind: 'error', error: { message: error.message, code: 'UNKNOWN' } },
        })
        return
      }
      let assistantText = `echo: ${text}`
      if (text.includes('[tool]')) {
        const callId = `call-${turn}`
        this.emitSessionEvent(agent.session, 'tool/call', {
          turn,
          step: 1,
          callId,
          name: 'test_tool',
          arguments: JSON.stringify({ target: 'demo' }),
        })
        const outcome = await this.requestApproval({
          agent,
          toolName: 'test_tool',
          callId,
          reason: 'test approval',
        })
        this.emitSessionEvent(agent.session, 'tool/result', {
          turn,
          step: 1,
          message: {
            toolCallId: callId,
            isError: false,
            content: [{ type: 'text', text: `approval:${outcome}` }],
          },
        })
        assistantText = `tool outcome: ${outcome}`
      }
      this.emitSessionEvent(agent.session, 'assistant/message', {
        turn,
        step: 1,
        message: {
          id: `assistant-${turn}`,
          content: [
            { type: 'reasoning', text: `thinking about ${text}` },
            { type: 'text', text: assistantText },
          ],
        },
      })
      this.emitSessionEvent(agent.session, 'turn/end', {
        turn,
        reason: { kind: 'completed' },
      })
      agent.session.updatedAt = Date.now()
    } catch (error) {
      this.events.emit('agent/error', { agent, turn, step: 1, error })
      this.emitSessionEvent(agent.session, 'turn/end', {
        turn,
        reason: {
          kind: 'error',
          error: { message: error instanceof Error ? error.message : String(error), code: 'UNKNOWN' },
        },
      })
    } finally {
      if (agent.currentRun === run) agent.currentRun = undefined
    }
  }

  private createLlm(): Record<string, unknown> {
    const resolveInfo = (
      provider: string,
      model: string,
    ): {
      provider: string
      model: string
      inputModalities: string[]
      reasoning?: {
        efforts: Array<{ id: string; name: string; description?: string }>
        defaultEffort?: string
      }
    } => {
      const entry = MODELS[provider]?.find((item) => item.id === model)
      if (entry === undefined) throw new Error(`unknown model: ${provider}/${model}`)
      if (model === 'deepseek-reasoner') {
        return {
          provider,
          model,
          inputModalities: ['text'],
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High', description: 'Deep reasoning' },
            ],
          },
        }
      }
      if (model === 'other-model') {
        return {
          provider,
          model,
          inputModalities: ['text'],
          reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] },
        }
      }
      return { provider, model, inputModalities: ['text'] }
    }
    return {
      listProviders: () => PROVIDERS.map((item) => ({ ...item })),
      listModels: async (provider: string) => (MODELS[provider] ?? []).map((item) => ({ ...item })),
      resolveModelInfo: async (provider: string, model: string) => resolveInfo(provider, model),
      resolveCallConfig: async (selection: FakeModelSelection) => {
        const info = resolveInfo(selection.provider, selection.model)
        if (selection.reasoningEffort !== undefined) {
          if (
            info.reasoning === undefined ||
            !info.reasoning.efforts.some((effort) => effort.id === selection.reasoningEffort)
          ) {
            throw new Error(`unsupported reasoning effort: ${selection.reasoningEffort}`)
          }
        }
        return {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        }
      },
    }
  }
}
