import { mkdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  InitializeResponse,
  ListSessionsResponse,
  NewSessionResponse,
  PermissionOption,
  RequestPermissionOutcome,
  SessionConfigOption,
  SessionNotification,
} from '@agentclientprotocol/sdk'
import { attemptAuth, createTestClient, type TestClient } from '../support/acpClient'
import { FakeDesktop } from '../support/fakeDesktop'
import { waitFor } from '../support/wait'
import { makeTempDir, startBridge, type BridgeHarness } from './harness'

const harnesses: BridgeHarness[] = []
const clients: TestClient[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  for (const harness of harnesses.splice(0)) await harness.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeRepo(): Promise<{ root: string; main: string; secondary: string; other: string }> {
  const root = await makeTempDir('dsh-acp-repo-')
  tempDirs.push(root)
  const main = join(root, 'main')
  const secondary = join(root, 'secondary')
  const other = join(root, 'other')
  await mkdir(main, { recursive: true })
  await mkdir(secondary, { recursive: true })
  await mkdir(other, { recursive: true })
  return {
    root,
    main: await realpath(main),
    secondary: await realpath(secondary),
    other: await realpath(other),
  }
}

async function clientFor(
  harness: BridgeHarness,
  token = harness.token,
  options: {
    permissionAnswer?: Parameters<typeof createTestClient>[0]['permissionAnswer']
    label?: string
  } = {},
): Promise<TestClient> {
  const client = await createTestClient({
    endpoint: harness.endpoint,
    token,
    ...(options.permissionAnswer === undefined ? {} : { permissionAnswer: options.permissionAnswer }),
    ...(options.label === undefined ? {} : { label: options.label }),
  })
  clients.push(client)
  return client
}

async function initialize(client: TestClient): Promise<InitializeResponse> {
  return client.agent.request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'dsh-acp-test', version: '1.0.0' },
    clientCapabilities: {},
  })
}

async function newSession(client: TestClient, cwd: string): Promise<NewSessionResponse> {
  await initialize(client)
  return client.agent.request('session/new', { cwd, mcpServers: [] })
}

function updatesOf(
  client: TestClient,
  sessionId: string,
): Array<SessionNotification['update'] & Record<string, unknown>> {
  return client.updates
    .filter((notification) => notification.sessionId === sessionId)
    .map((notification) => notification.update as SessionNotification['update'] & Record<string, unknown>)
}

function findUpdate(
  client: TestClient,
  sessionId: string,
  sessionUpdate: string,
): Array<Record<string, unknown>> {
  return updatesOf(client, sessionId).filter((update) => update.sessionUpdate === sessionUpdate)
}

function configOption(
  options: SessionConfigOption[] | null | undefined,
  id: string,
): SessionConfigOption | undefined {
  return options?.find((option) => option.id === id)
}

function selectValues(option: SessionConfigOption | undefined): string[] {
  if (option?.type !== 'select') return []
  return option.options.flatMap((item) =>
    'value' in item ? [item.value] : item.options.map((nested) => nested.value),
  )
}

describe('ACP 初始化与会话创建', () => {
  it('如实声明能力，拒绝未实现方法与非空 MCP/additionalDirectories', async () => {
    const harness = await startBridge()
    harnesses.push(harness)
    const repo = await makeRepo()
    const client = await clientFor(harness)
    const init = await initialize(client)
    expect(init.protocolVersion).toBe(1)
    expect(init.authMethods).toEqual([])
    expect(init.agentInfo?.name).toBe('deepseek-harness-desktop-acp')
    const capabilities = init.agentCapabilities as Record<string, unknown>
    expect(capabilities.loadSession).toBeUndefined()
    expect(capabilities.promptCapabilities).toEqual({ image: false, audio: false, embeddedContext: false })
    expect(capabilities.mcpCapabilities).toEqual({ http: false, sse: false })
    expect(capabilities.sessionCapabilities).toEqual({ list: {}, resume: {}, close: {} })

    await expect(
      client.agent.request('session/load', {
        sessionId: 'session-1',
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow()
    await expect(client.agent.request('session/delete', { sessionId: 'session-1' })).rejects.toThrow()
    await expect(
      client.agent.request('session/new', {
        cwd: repo.main,
        mcpServers: [{ name: 'demo', command: 'node', args: [], env: [] }],
      }),
    ).rejects.toThrow(/mcpServers is not supported/)
    await expect(
      client.agent.request('session/new', {
        cwd: repo.main,
        mcpServers: [],
        additionalDirectories: [repo.other],
      }),
    ).rejects.toThrow(/additionalDirectories is not supported/)
    await expect(
      client.agent.request('session/new', { cwd: 'relative/path', mcpServers: [] }),
    ).rejects.toThrow(/cwd must be an absolute path/)
    expect(harness.desktop.sessions.size).toBe(0)
  })

  it('按可识别 cwd 归组到已存在工作区（主目录与附加资源），未知目录不新建工作区', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const workspace = desktop.addWorkspace(repo.main, [repo.secondary])
    const harness = await startBridge({ desktop })
    harnesses.push(harness)
    const client = await clientFor(harness)
    await initialize(client)

    const mainSession = await client.agent.request('session/new', { cwd: repo.main, mcpServers: [] })
    expect(desktop.createCalls.at(-1)).toEqual({ workspaceId: workspace.id })
    expect(workspace.sessionIds).toEqual([mainSession.sessionId])
    expect(desktop.sessions.get(mainSession.sessionId)?.cwd).toBe(repo.main)
    expect(desktop.sessions.get(mainSession.sessionId)?.header.cwd).toBe(repo.main)

    const secondarySession = await client.agent.request('session/new', {
      cwd: repo.secondary,
      mcpServers: [],
    })
    expect(desktop.createCalls.at(-1)).toEqual({ cwd: repo.secondary })
    expect(desktop.sessions.get(secondarySession.sessionId)?.cwd).toBe(repo.secondary)
    expect(workspace.sessionIds).toContain(secondarySession.sessionId)

    const otherSession = await client.agent.request('session/new', { cwd: repo.other, mcpServers: [] })
    expect(desktop.createCalls.at(-1)).toEqual({ cwd: repo.other })
    expect(workspace.sessionIds).not.toContain(otherSession.sessionId)
    expect(desktop.workspaces).toHaveLength(1)

    for (const response of [mainSession, secondarySession, otherSession]) {
      expect(response.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
      expect(configOption(response.configOptions, 'model')?.category).toBe('model')
      const reasoning = configOption(response.configOptions, 'reasoning_effort')
      expect(reasoning?.category).toBe('thought_level')
      expect(selectValues(reasoning)).toEqual(['', 'low', 'high'])
      expect(selectValues(configOption(response.configOptions, 'model'))).toEqual([
        JSON.stringify(['deepseek', 'deepseek-chat']),
        JSON.stringify(['deepseek', 'deepseek-reasoner']),
        JSON.stringify(['other', 'other-model']),
      ])
    }
    expect(desktop.sessions.size).toBe(3)
  })
})

describe('模型与推理配置', () => {
  it('session/set_config_option 更新模型与推理档位并拒绝非法选项', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const client = await clientFor(harness)
    const created = await newSession(client, repo.main)
    const sessionId = created.sessionId
    const agent = harness.desktop.agents.get(sessionId)
    expect(agent?.model.current()).toEqual({ provider: 'deepseek', model: 'deepseek-reasoner' })

    const switched = await client.agent.request('session/set_config_option', {
      sessionId,
      configId: 'model',
      value: JSON.stringify(['other', 'other-model']),
    })
    expect(agent?.model.current()).toEqual({ provider: 'other', model: 'other-model' })
    expect(configOption(switched.configOptions, 'model')?.currentValue).toBe(
      JSON.stringify(['other', 'other-model']),
    )
    expect(configOption(switched.configOptions, 'reasoning_effort')?.type).toBe('select')

    const reasoning = await client.agent.request('session/set_config_option', {
      sessionId,
      configId: 'reasoning_effort',
      value: 'medium',
    })
    expect(agent?.model.current()).toEqual({
      provider: 'other',
      model: 'other-model',
      reasoningEffort: 'medium',
    })
    expect(configOption(reasoning.configOptions, 'reasoning_effort')?.currentValue).toBe('medium')

    await expect(
      client.agent.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: JSON.stringify(['deepseek', 'missing']),
      }),
    ).rejects.toThrow(/unknown model option/)
    await expect(
      client.agent.request('session/set_config_option', {
        sessionId,
        configId: 'reasoning_effort',
        value: 'extreme',
      }),
    ).rejects.toThrow(/unknown reasoning effort/)
    await expect(
      client.agent.request('session/set_config_option', {
        sessionId,
        configId: 'temperature',
        value: '1',
      }),
    ).rejects.toThrow(/unknown session config option/)
    expect(agent?.model.current()).toEqual({
      provider: 'other',
      model: 'other-model',
      reasoningEffort: 'medium',
    })
    await expect(
      client.agent.request('session/set_config_option', {
        sessionId: 'no-such-session',
        configId: 'model',
        value: 'x',
      }),
    ).rejects.toThrow(/not attached to this connection/)
  })
})

describe('prompt、更新、工具调用与审批', () => {
  it('投影思考/文本更新，工具调用先发 tool_call 再走一次性权限并完成', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    let answer: RequestPermissionOutcome = { outcome: 'selected', optionId: 'allow-once' }
    const client = await clientFor(harness, harness.token, { permissionAnswer: () => answer })
    const created = await newSession(client, repo.main)
    const sessionId = created.sessionId

    const first = await client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hello' }],
    })
    expect(first.stopReason).toBe('end_turn')
    expect(harness.desktop.promptCalls.at(-1)).toMatchObject({
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    })
    const thoughts = findUpdate(client, sessionId, 'agent_thought_chunk')
    expect(thoughts).toHaveLength(1)
    expect(thoughts[0]).toMatchObject({
      messageId: 'assistant-1',
      content: { type: 'text', text: 'thinking about hello' },
    })
    expect(findUpdate(client, sessionId, 'agent_message_chunk')).toEqual([
      expect.objectContaining({
        messageId: 'assistant-1',
        content: { type: 'text', text: 'echo: hello' },
      }),
    ])

    await client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] run' }],
    })
    expect(client.permissionRequests).toHaveLength(1)
    const permission = client.permissionRequests[0]
    expect(permission?.sessionId).toBe(sessionId)
    expect(permission?.toolCall).toEqual({ toolCallId: 'call-2' })
    const options = permission?.options.map((option: PermissionOption) => [option.optionId, option.kind])
    expect(options).toEqual([
      ['allow-once', 'allow_once'],
      ['reject-once', 'reject_once'],
    ])
    expect(harness.desktop.approvalOutcomes.at(-1)).toEqual({ callId: 'call-2', outcome: 'allowed-once' })
    expect(harness.desktop.uiApprovalRequests).toEqual([])
    const toolCalls = findUpdate(client, sessionId, 'tool_call')
    expect(toolCalls.at(-1)).toMatchObject({
      toolCallId: 'call-2',
      title: 'test_tool',
      kind: 'other',
      status: 'in_progress',
      rawInput: { target: 'demo' },
    })
    const toolResults = findUpdate(client, sessionId, 'tool_call_update')
    expect(toolResults.at(-1)).toMatchObject({
      toolCallId: 'call-2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'approval:allowed-once' } }],
    })
    expect(findUpdate(client, sessionId, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'tool outcome: allowed-once' },
    })

    answer = { outcome: 'selected', optionId: 'reject-once' }
    await client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] again' }],
    })
    expect(harness.desktop.approvalOutcomes.at(-1)).toEqual({ callId: 'call-3', outcome: 'rejected' })
    expect(findUpdate(client, sessionId, 'tool_call_update').at(-1)).toMatchObject({
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'approval:rejected' } }],
    })

    answer = { outcome: 'selected', optionId: 'allow-always' }
    await client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] unknown option' }],
    })
    expect(harness.desktop.approvalOutcomes.at(-1)).toEqual({ callId: 'call-4', outcome: 'rejected' })
    expect(harness.desktop.uiApprovalRequests).toEqual([])
  })

  it('拒绝空提示、未声明内容类型、并发 prompt 和进行中的 close', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const client = await clientFor(harness)
    const { sessionId } = await newSession(client, repo.main)
    await expect(
      client.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '   ' }],
      }),
    ).rejects.toThrow(/empty prompt/)
    await expect(
      client.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }],
      }),
    ).rejects.toThrow(/inline image prompts/)
    await expect(
      client.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'audio', data: 'AA==', mimeType: 'audio/wav' }],
      }),
    ).rejects.toThrow(/audio prompt content/)

    const slow = client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[slow] work' }],
    })
    await waitFor(() => harness.desktop.agents.get(sessionId)?.currentRun !== undefined)
    await expect(
      client.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'second' }],
      }),
    ).rejects.toThrow(/already in flight/)
    await expect(client.agent.request('session/close', { sessionId })).rejects.toThrow(
      /session is busy: a prompt is in flight/,
    )
    harness.desktop.releaseSlow()
    expect((await slow).stopReason).toBe('end_turn')
    const promptCount = harness.desktop.promptCalls.length
    expect(promptCount).toBe(1)
    await expect(client.agent.request('session/close', { sessionId })).resolves.toEqual({})
    expect(harness.desktop.cancelCalls).toEqual([])
    expect(harness.desktop.agents.get(sessionId)).toBeDefined()
  })

  it('session/cancel 只取消本桥接在途 prompt，不取消无 ACP prompt 时的宿主任务', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const client = await clientFor(harness)
    const { sessionId } = await newSession(client, repo.main)
    const cancelable = client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[cancel] please' }],
    })
    await waitFor(() => harness.desktop.agents.get(sessionId)?.currentRun !== undefined)
    await client.agent.notify('session/cancel', { sessionId })
    expect((await cancelable).stopReason).toBe('cancelled')
    expect(harness.desktop.cancelCalls).toEqual([sessionId])
    expect(harness.desktop.agents.get(sessionId)?.cancelCalls).toBe(1)
    await harness.desktop.waitForIdle(sessionId)
    await client.agent.notify('session/cancel', { sessionId })
    await new Promise((resolve) => {
      setTimeout(resolve, 30)
    })
    expect(harness.desktop.cancelCalls).toEqual([sessionId])
    await expect(client.agent.request('session/close', { sessionId })).resolves.toEqual({})
  })
})

describe('会话列表与作用域', () => {
  it('session/list 分页、cwd 过滤、排除已挂载与 subagent，owned 不含未归属会话', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const unowned = desktop.addSession({ cwd: repo.other, live: false, updatedAt: 5000 })
    const harness = await startBridge({
      desktop,
      config: { sessionListPageSize: 2 },
    })
    harnesses.push(harness)
    const client = await clientFor(harness)
    await initialize(client)
    const created: string[] = []
    for (const cwd of [repo.main, repo.secondary, repo.other]) {
      const response = await client.agent.request('session/new', { cwd, mcpServers: [] })
      created.push(response.sessionId)
    }
    // 已挂载的会话不出现在列表里。
    expect((await client.agent.request('session/list', {})).sessions).toEqual([])
    for (const sessionId of created) {
      await client.agent.request('session/close', { sessionId })
    }
    const firstPage = (await client.agent.request('session/list', {})) as ListSessionsResponse
    expect(firstPage.sessions).toHaveLength(2)
    expect(firstPage.nextCursor).toBeDefined()
    const secondPage = await client.agent.request('session/list', { cursor: firstPage.nextCursor })
    expect(secondPage.sessions).toHaveLength(1)
    expect(secondPage.nextCursor).toBeUndefined()
    const all = [...firstPage.sessions, ...secondPage.sessions]
    expect(all.map((session) => session.sessionId).sort()).toEqual([...created].sort())
    expect(all.some((session) => session.sessionId === unowned.id)).toBe(false)
    expect(all.every((session) => session.cwd.startsWith(repo.root))).toBe(true)
    const filtered = await client.agent.request('session/list', { cwd: repo.secondary })
    expect(filtered.sessions.map((session) => session.sessionId)).toEqual([created[1]])
    await expect(client.agent.request('session/list', { cwd: 'relative' })).rejects.toThrow(/absolute path/)
    await expect(client.agent.request('session/list', { cursor: 'bad cursor!' })).rejects.toThrow(
      /cursor is invalid/,
    )
  })

  it('默认 owned 仅允许恢复桥接归属会话；空闲 Desktop 会话需显式 scope idle', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const idle = desktop.addSession({ cwd: repo.main, live: true })
    const running = desktop.addSession({ cwd: repo.main, live: true, running: true })
    const subagent = desktop.addSession({ cwd: repo.main, live: true, origin: 'subagent' })
    const cold = desktop.addSession({ cwd: repo.main, live: false, persisted: true })
    const ownedHarness = await startBridge({ desktop })
    harnesses.push(ownedHarness)
    const ownedClient = await clientFor(ownedHarness)
    await initialize(ownedClient)
    expect((await ownedClient.agent.request('session/list', {})).sessions).toEqual([])
    for (const sessionId of [idle.id, cold.id, running.id]) {
      await expect(
        ownedClient.agent.request('session/resume', {
          sessionId,
          cwd: repo.main,
          mcpServers: [],
        }),
      ).rejects.toThrow(/not bridge-owned/)
    }
    const created = await ownedClient.agent.request('session/new', { cwd: repo.main, mcpServers: [] })
    await ownedClient.agent.request('session/close', { sessionId: created.sessionId })
    const otherClient = await clientFor(ownedHarness, ownedHarness.token, { label: 'second-client' })
    await initialize(otherClient)
    const resumedOwned = await otherClient.agent.request('session/resume', {
      sessionId: created.sessionId,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedOwned.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    await expect(
      ownedClient.agent.request('session/resume', {
        sessionId: created.sessionId,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/session is busy: already attached/)
    await otherClient.agent.request('session/close', { sessionId: created.sessionId })
    expect(
      (await otherClient.agent.request('session/list', {})).sessions.map((session) => session.sessionId),
    ).toEqual([created.sessionId])
  })

  it('scope idle 可列出并恢复空闲 Desktop 会话，但忙碌/运行中/子会话/错误 cwd 明确拒绝', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const idle = desktop.addSession({ cwd: repo.main, live: true, updatedAt: 2000 })
    const cold = desktop.addSession({ cwd: repo.main, live: false, persisted: true, updatedAt: 1000 })
    const running = desktop.addSession({ cwd: repo.main, live: true, running: true, updatedAt: 3000 })
    const subagent = desktop.addSession({ cwd: repo.main, live: true, origin: 'subagent', updatedAt: 4000 })
    const queued = desktop.addSession({ cwd: repo.main, live: true })
    const queuedAgent = queued.agent
    if (queuedAgent !== undefined) queuedAgent.queueItems.push({ id: 'queued' })
    const harness = await startBridge({ desktop, scope: 'idle' })
    harnesses.push(harness)
    const client = await clientFor(harness)
    await initialize(client)
    const listed = await client.agent.request('session/list', {})
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([queued.id, idle.id, cold.id])
    await expect(
      client.agent.request('session/resume', {
        sessionId: running.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/session is busy/)
    await expect(
      client.agent.request('session/resume', {
        sessionId: queued.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/session is busy/)
    await expect(
      client.agent.request('session/resume', {
        sessionId: subagent.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/subagent session/)
    await expect(
      client.agent.request('session/resume', {
        sessionId: idle.id,
        cwd: repo.other,
        mcpServers: [],
      }),
    ).rejects.toThrow(/cwd does not match/)
    const resumedIdle = await client.agent.request('session/resume', {
      sessionId: idle.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedIdle.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    const resumedCold = await client.agent.request('session/resume', {
      sessionId: cold.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedCold.configOptions).toBeDefined()
    const coldAgent = desktop.agents.get(cold.id)
    expect(coldAgent).toBeDefined()
    await client.agent.request('session/prompt', {
      sessionId: cold.id,
      prompt: [{ type: 'text', text: 'continue' }],
    })
    expect(desktop.agents.get(cold.id)).toBe(coldAgent)
    expect(findUpdate(client, cold.id, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'echo: continue' },
    })
    await expect(
      client.agent.request('session/resume', {
        sessionId: cold.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/session is busy: already attached/)
    await client.agent.request('session/close', { sessionId: cold.id })
    await client.agent.request('session/close', { sessionId: idle.id })
  })
})

describe('断开、关闭与审批隔离', () => {
  it('客户端断开不影响其它连接与 Desktop 会话，不取消在途任务，之后可恢复归属会话', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const clientA = await clientFor(harness, harness.token, { label: 'client-a' })
    const clientB = await clientFor(harness, harness.token, { label: 'client-b' })
    const sessionA = (await newSession(clientA, repo.main)).sessionId
    const sessionB = (await newSession(clientB, repo.secondary)).sessionId
    const slowA = clientA.agent.request('session/prompt', {
      sessionId: sessionA,
      prompt: [{ type: 'text', text: '[slow] long work' }],
    })
    slowA.catch(() => {})
    await waitFor(() => harness.desktop.agents.get(sessionA)?.currentRun !== undefined)
    const promptB = await clientB.agent.request('session/prompt', {
      sessionId: sessionB,
      prompt: [{ type: 'text', text: 'hello from b' }],
    })
    expect(promptB.stopReason).toBe('end_turn')
    expect(findUpdate(clientB, sessionB, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'echo: hello from b' },
    })

    clientA.socket.destroy()
    await waitFor(() => clientA.socket.destroyed)
    await new Promise((resolve) => {
      setTimeout(resolve, 30)
    })
    expect(harness.desktop.cancelCalls).toEqual([])
    expect(harness.desktop.agents.get(sessionA)?.status).toBe('running')
    expect(harness.desktop.sessions.has(sessionA)).toBe(true)
    // 断开后的 A 会话仍可恢复识别为归属会话，但忙碌期间必须拒绝。
    const clientC = await clientFor(harness, harness.token, { label: 'client-c' })
    await initialize(clientC)
    await expect(
      clientC.agent.request('session/resume', {
        sessionId: sessionA,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/session is busy/)

    // B 连接继续受更新与响应约束，不混入 A 的更新。
    expect(clientB.updates.every((notification) => notification.sessionId === sessionB)).toBe(true)
    const secondB = await clientB.agent.request('session/prompt', {
      sessionId: sessionB,
      prompt: [{ type: 'text', text: 'second from b' }],
    })
    expect(secondB.stopReason).toBe('end_turn')
    expect(clientB.updates.some((notification) => notification.sessionId === sessionA)).toBe(false)

    harness.desktop.releaseSlow()
    await harness.desktop.waitForIdle(sessionA)
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
    expect(harness.desktop.cancelCalls).toEqual([])
    const resumed = await clientC.agent.request('session/resume', {
      sessionId: sessionA,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumed.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    const promptC = await clientC.agent.request('session/prompt', {
      sessionId: sessionA,
      prompt: [{ type: 'text', text: 'after reconnect' }],
    })
    expect(promptC.stopReason).toBe('end_turn')
    expect(findUpdate(clientC, sessionA, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'echo: after reconnect' },
    })
  })

  it('审批只发给已挂载会话所属连接；未挂载时交还 Desktop 审批链，未知选项不会放行', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    let answer: RequestPermissionOutcome = { outcome: 'selected', optionId: 'allow-once' }
    const client = await clientFor(harness, harness.token, { permissionAnswer: () => answer })
    const { sessionId } = await newSession(client, repo.main)
    harness.desktop.uiApprovalAnswer = 'allowed-once'

    // 已挂载：即使没有 ACP prompt 在途，审批也路由到该连接的 request_permission。
    const attachedOutcome = await harness.desktop.runApprovalDirectly(sessionId)
    expect(attachedOutcome).toBe('allowed-once')
    expect(client.permissionRequests).toHaveLength(1)
    expect(harness.desktop.uiApprovalRequests).toEqual([])

    answer = { outcome: 'selected', optionId: 'allow-always' }
    const unknownOutcome = await harness.desktop.runApprovalDirectly(sessionId)
    expect(unknownOutcome).toBe('rejected')
    expect(harness.desktop.uiApprovalRequests).toEqual([])

    answer = { outcome: 'cancelled' }
    expect(await harness.desktop.runApprovalDirectly(sessionId)).toBe('cancelled')

    // 未挂载：插件不截获，交还 Desktop UI 审批链（此处模拟允许一次）。
    await client.agent.request('session/close', { sessionId })
    harness.desktop.uiApprovalAnswer = 'allowed-once'
    const detachedOutcome = await harness.desktop.runApprovalDirectly(sessionId)
    expect(detachedOutcome).toBe('allowed-once')
    expect(harness.desktop.uiApprovalRequests).toHaveLength(1)
    expect(client.permissionRequests).toHaveLength(3)
  })
})

describe('状态同步：轮换与停用', () => {
  it('轮换令牌断开已有连接并拒绝旧令牌；停用关闭监听与连接，重新启用可恢复', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const client = await clientFor(harness)
    const { sessionId } = await newSession(client, repo.main)
    const oldToken = harness.token
    const rotated = await harness.store.rotate()
    expect(rotated.generation).toBe(2)
    await waitFor(() => client.socket.destroyed, { timeoutMs: 3000 })
    const oldAttempt = await attemptAuthVia(harness.endpoint, oldToken)
    expect(oldAttempt.ok).toBe(false)
    const fresh = await clientFor(harness, rotated.token, { label: 'after-rotate' })
    await initialize(fresh)
    await expect(
      fresh.agent.request('session/resume', {
        sessionId,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).resolves.toHaveProperty('configOptions')

    await harness.store.setEnabled(false)
    await waitFor(
      async () => {
        const state = await harness.store.readState()
        return !state.enabled && state.endpoint === '' ? state : undefined
      },
      { timeoutMs: 3000 },
    )
    await waitFor(() => fresh.socket.destroyed, { timeoutMs: 3000 })
    await expect(attemptAuthVia(harness.endpoint, rotated.token)).rejects.toThrow()

    await harness.store.setEnabled(true)
    const reenabled = await waitFor(
      async () => {
        const state = await harness.store.readState()
        return state.enabled && state.endpoint.length > 0 ? state : undefined
      },
      { timeoutMs: 3000 },
    )
    expect(reenabled.endpoint).not.toBe(harness.endpoint)
    const restored = await createTestClient({
      endpoint: reenabled.endpoint,
      token: reenabled.token,
      label: 'after-enable',
    })
    clients.push(restored)
    await initialize(restored)
  })
})

async function attemptAuthVia(endpoint: string, token: string): Promise<{ ok: boolean; error?: string }> {
  const attempt = await attemptAuth(endpoint, token)
  attempt.socket.destroy()
  return attempt.response
}
