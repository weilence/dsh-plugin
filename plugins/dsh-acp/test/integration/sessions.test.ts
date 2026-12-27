import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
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

  it('拒绝空提示与未声明内容类型，但允许同会话排队多条提示；本连接在途时 close 仍 busy', async () => {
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
    const second = client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }],
    })
    await waitFor(() => harness.desktop.promptCalls.length === 2)
    await expect(client.agent.request('session/close', { sessionId })).rejects.toThrow(
      /session is busy: a prompt from this connection is in flight/,
    )
    expect(harness.desktop.cancelCalls).toEqual([])
    harness.desktop.releaseSlow()
    expect((await slow).stopReason).toBe('end_turn')
    expect((await second).stopReason).toBe('end_turn')
    expect(harness.desktop.promptCalls).toHaveLength(2)
    expect(findUpdate(client, sessionId, 'agent_message_chunk').map((update) => update.content)).toEqual([
      { type: 'text', text: 'echo: [slow] work' },
      { type: 'text', text: 'echo: second' },
    ])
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

  it('取消已认领但未开步的提示时，宿主退回 inbox 的消息会被移除而不会重跑', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const client = await clientFor(harness)
    const { sessionId } = await newSession(client, repo.main)
    const returning = client.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[cancel-return] once' }],
    })
    await waitFor(() => harness.desktop.agents.get(sessionId)?.currentRun !== undefined)
    await client.agent.notify('session/cancel', { sessionId })
    expect((await returning).stopReason).toBe('cancelled')
    await harness.desktop.waitForIdle(sessionId)
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
    expect(harness.desktop.cancelCalls).toEqual([sessionId])
    expect(harness.desktop.updateQueueCalls.at(-1)).toMatchObject({
      sessionId,
      action: { kind: 'remove' },
    })
    expect(harness.desktop.turnStarts).toBe(1)
    expect(harness.desktop.agents.get(sessionId)?.pending).toEqual([])
  })
})

describe('会话列表与作用域', () => {
  it('session/list 分页、cwd 过滤、包含已挂载会话与 subagent 排除，owned 不含未归属会话', async () => {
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
    // 已挂载会话仍可列出，其他客户端可发现后接入。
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

  it('默认 owned 仅允许恢复桥接归属会话；现有 Desktop 会话需显式 scope shared', async () => {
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
    const otherClient = await clientFor(ownedHarness, ownedHarness.token, { label: 'second-client' })
    await initialize(otherClient)
    const resumedOwned = await otherClient.agent.request('session/resume', {
      sessionId: created.sessionId,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedOwned.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    // 归属会话可被多个连接同时挂载，同一连接重复 resume 也保持幂等。
    await expect(
      ownedClient.agent.request('session/resume', {
        sessionId: created.sessionId,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).resolves.toHaveProperty('configOptions')
    await otherClient.agent.request('session/close', { sessionId: created.sessionId })
    expect(
      (await otherClient.agent.request('session/list', {})).sessions.map((session) => session.sessionId),
    ).toEqual([created.sessionId])
    const prompt = await ownedClient.agent.request('session/prompt', {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'still attached' }],
    })
    expect(prompt.stopReason).toBe('end_turn')
    expect(findUpdate(ownedClient, created.sessionId, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'echo: still attached' },
    })
  })

  it('scope shared 可列出并接入运行中/排队/空闲 Desktop 会话，子会话与错误 cwd 仍拒绝', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const idle = desktop.addSession({ cwd: repo.main, live: true, updatedAt: 2000 })
    const cold = desktop.addSession({ cwd: repo.main, live: false, persisted: true, updatedAt: 1000 })
    const running = desktop.addSession({ cwd: repo.main, live: true, running: true, updatedAt: 3000 })
    const subagent = desktop.addSession({ cwd: repo.main, live: true, origin: 'subagent', updatedAt: 4000 })
    const queued = desktop.addSession({ cwd: repo.main, live: true, updatedAt: 3500 })
    const queuedAgent = queued.agent
    if (queuedAgent !== undefined) queuedAgent.queueItems.push({ id: 'queued' })
    const harness = await startBridge({ desktop, scope: 'shared' })
    harnesses.push(harness)
    const client = await clientFor(harness)
    await initialize(client)
    const listed = await client.agent.request('session/list', {})
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([
      queued.id,
      running.id,
      idle.id,
      cold.id,
    ])
    const runningAgent = desktop.agents.get(running.id)
    const resumedRunning = await client.agent.request('session/resume', {
      sessionId: running.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedRunning.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    expect(desktop.agents.get(running.id)).toBe(runningAgent)
    const resumedQueued = await client.agent.request('session/resume', {
      sessionId: queued.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumedQueued.configOptions).toBeDefined()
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
    // 已挂载会话继续出现在列表，重复 resume 也不再拒绝。
    expect(
      (await client.agent.request('session/list', {})).sessions.map((session) => session.sessionId).sort(),
    ).toEqual([queued.id, running.id, idle.id, cold.id].sort())
    await expect(
      client.agent.request('session/resume', {
        sessionId: cold.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).resolves.toHaveProperty('configOptions')
    await client.agent.request('session/close', { sessionId: cold.id })
    await client.agent.request('session/close', { sessionId: idle.id })
    await client.agent.request('session/close', { sessionId: queued.id })
    await client.agent.request('session/close', { sessionId: running.id })
  })

  it('已移除的 scope idle 显式报错，而不是静默放宽权限', async () => {
    const desktop = new FakeDesktop()
    const stateDir = await makeTempDir('dsh-acp-state-')
    tempDirs.push(stateDir)
    await expect(startBridge({ desktop, stateDir, scope: 'idle' as never })).rejects.toThrow(
      /scope "idle" 已移除/,
    )
  })
})

describe('断开、关闭与审批隔离', () => {
  it('客户端断开不取消宿主任务或关闭会话；另一连接可接入运行中会话并排队后续提示', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const clientA = await clientFor(harness, harness.token, { label: 'client-a' })
    const clientB = await clientFor(harness, harness.token, { label: 'client-b' })
    const sessionA = (await newSession(clientA, repo.main)).sessionId
    const sessionB = (await newSession(clientB, repo.secondary)).sessionId
    const agentA = harness.desktop.agents.get(sessionA)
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
    // 运行中的归属会话可由新连接直接接入，且仍使用同一个宿主 Agent。
    const clientC = await clientFor(harness, harness.token, { label: 'client-c' })
    await initialize(clientC)
    const resumed = await clientC.agent.request('session/resume', {
      sessionId: sessionA,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumed.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    expect(harness.desktop.agents.get(sessionA)).toBe(agentA)
    const promptC = clientC.agent.request('session/prompt', {
      sessionId: sessionA,
      prompt: [{ type: 'text', text: 'queued while running' }],
    })
    await waitFor(() =>
      harness.desktop.promptCalls.some(
        (call) => call.sessionId === sessionA && call.content[0]?.text === 'queued while running',
      ),
    )

    // B 连接继续受更新与响应约束，不混入 A 的更新。
    expect(clientB.updates.every((notification) => notification.sessionId === sessionB)).toBe(true)
    const secondB = await clientB.agent.request('session/prompt', {
      sessionId: sessionB,
      prompt: [{ type: 'text', text: 'second from b' }],
    })
    expect(secondB.stopReason).toBe('end_turn')
    expect(clientB.updates.some((notification) => notification.sessionId === sessionA)).toBe(false)

    harness.desktop.releaseSlow()
    expect((await promptC).stopReason).toBe('end_turn')
    await harness.desktop.waitForIdle(sessionA)
    expect(harness.desktop.cancelCalls).toEqual([])
    expect(harness.desktop.agents.get(sessionA)).toBe(agentA)
    expect(findUpdate(clientC, sessionA, 'agent_message_chunk').at(-1)).toMatchObject({
      content: { type: 'text', text: 'echo: queued while running' },
    })
    expect(clientB.updates.some((notification) => notification.sessionId === sessionA)).toBe(false)
  })

  it('审批按发起提示的连接归属：其他连接与 Desktop 操作不被代答，归属连接断开后交还 Desktop', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    let answerA: ((outcome: RequestPermissionOutcome) => void) | undefined
    const clientA = await clientFor(harness, harness.token, {
      label: 'client-a',
      permissionAnswer: () =>
        new Promise<RequestPermissionOutcome>((resolve) => {
          answerA = resolve
        }),
    })
    const clientB = await clientFor(harness, harness.token, {
      label: 'client-b',
      permissionAnswer: { outcome: 'selected', optionId: 'allow-once' },
    })
    const { sessionId } = await newSession(clientA, repo.main)
    await clientB.agent.request('session/resume', { sessionId, cwd: repo.main, mcpServers: [] })
    harness.desktop.uiApprovalAnswer = 'allowed-once'

    // 没有 ACP 提示归属的审批（即使会话已挂载多个连接）交还 Desktop 审批链。
    expect(await harness.desktop.runApprovalDirectly(sessionId)).toBe('allowed-once')
    expect(clientA.permissionRequests).toHaveLength(0)
    expect(clientB.permissionRequests).toHaveLength(0)
    expect(harness.desktop.uiApprovalRequests).toHaveLength(1)

    // A 发起的工具回合只向 A 请求权限，B 不会收到或代答。
    const promptA = clientA.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] owned by a' }],
    })
    await waitFor(() => clientA.permissionRequests.length === 1)
    expect(clientB.permissionRequests).toHaveLength(0)
    answerA?.({ outcome: 'selected', optionId: 'allow-once' })
    expect((await promptA).stopReason).toBe('end_turn')
    expect(harness.desktop.approvalOutcomes.at(-1)).toMatchObject({ outcome: 'allowed-once' })
    expect(harness.desktop.uiApprovalRequests).toHaveLength(1)

    // B 发起的工具回合只向 B 请求权限，A 不会收到。
    const promptB = clientB.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] owned by b' }],
    })
    await waitFor(() => clientB.permissionRequests.length === 1)
    expect(clientA.permissionRequests).toHaveLength(1)
    expect((await promptB).stopReason).toBe('end_turn')
    expect(harness.desktop.uiApprovalRequests).toHaveLength(1)

    // 归属连接在等待审批时断开：该请求退回 Desktop 审批链，另一连接不会接管。
    const pendingA = clientA.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[tool] disconnect during approval' }],
    })
    pendingA.catch(() => {})
    await waitFor(() => clientA.permissionRequests.length === 2)
    expect(clientB.permissionRequests).toHaveLength(1)
    clientA.socket.destroy()
    await waitFor(() => harness.desktop.uiApprovalRequests.length === 2)
    expect(harness.desktop.approvalOutcomes.at(-1)).toMatchObject({ outcome: 'allowed-once' })
    expect(clientB.permissionRequests).toHaveLength(1)
    await harness.desktop.waitForIdle(sessionId)
  })
})

describe('共享会话与多客户端并发', () => {
  it('scope shared 可接入运行中的 Desktop 会话并排队 ACP 提示；Desktop 回合审批仍归 Desktop', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const session = desktop.addSession({ cwd: repo.main, live: true })
    const harness = await startBridge({ desktop, scope: 'shared' })
    harnesses.push(harness)
    const client = await clientFor(harness)
    await initialize(client)
    const agent = desktop.agents.get(session.id)
    expect(agent).toBeDefined()
    desktop.uiApprovalAnswer = 'allowed-once'

    await desktop.desktopPrompt(session.id, '[slow] desktop work')
    await waitFor(() => desktop.agents.get(session.id)?.currentRun !== undefined)
    const listed = await client.agent.request('session/list', {})
    expect(listed.sessions.map((item) => item.sessionId)).toContain(session.id)
    const resumed = await client.agent.request('session/resume', {
      sessionId: session.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumed.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
    expect(desktop.agents.get(session.id)).toBe(agent)

    const acpPrompt = client.agent.request('session/prompt', {
      sessionId: session.id,
      prompt: [{ type: 'text', text: '[tool] acp queued' }],
    })
    await waitFor(() => desktop.promptCalls.length === 2)
    expect(desktop.agents.get(session.id)?.currentRun?.cancelled).toBe(false)
    expect(desktop.agents.get(session.id)?.pending.some((item) => item.source.rpcId !== undefined)).toBe(true)
    desktop.releaseSlow()
    await waitFor(() => client.permissionRequests.length === 1)
    expect(desktop.uiApprovalRequests).toHaveLength(0)
    expect((await acpPrompt).stopReason).toBe('end_turn')
    expect(desktop.agents.get(session.id)).toBe(agent)
    const contents = findUpdate(client, session.id, 'agent_message_chunk').map((update) => update.content)
    expect(contents).toContainEqual({ type: 'text', text: 'echo: [slow] desktop work' })
    expect(contents).toContainEqual({ type: 'text', text: 'tool outcome: allowed-once' })

    await desktop.desktopPrompt(session.id, '[tool] desktop approval')
    await waitFor(() => desktop.uiApprovalRequests.length === 1)
    await desktop.waitForIdle(session.id)
    expect(desktop.approvalOutcomes.at(-1)).toMatchObject({ outcome: 'allowed-once' })
    expect(client.permissionRequests).toHaveLength(1)
    expect(desktop.agents.get(session.id)).toBe(agent)
  })

  it('多个 ACP 客户端共享会话：队列各自结算，取消与关闭只影响自己的提示和挂载', async () => {
    const repo = await makeRepo()
    const harness = await startBridge()
    harnesses.push(harness)
    const clientA = await clientFor(harness, harness.token, { label: 'client-a' })
    const clientB = await clientFor(harness, harness.token, { label: 'client-b' })
    const { sessionId } = await newSession(clientA, repo.main)
    await clientB.agent.request('session/resume', { sessionId, cwd: repo.main, mcpServers: [] })
    const agent = harness.desktop.agents.get(sessionId)
    expect(agent).toBeDefined()

    const aSlow = clientA.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[slow] a active' }],
    })
    await waitFor(() => harness.desktop.agents.get(sessionId)?.currentRun !== undefined)
    const bQueued = clientB.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[slow] b queued' }],
    })
    await waitFor(() => harness.desktop.promptCalls.length === 2)
    const queuedB = harness.desktop.agents
      .get(sessionId)
      ?.pending.find((item) => item.text === '[slow] b queued')
    expect(queuedB).toBeDefined()
    await clientB.agent.notify('session/cancel', { sessionId })
    expect((await bQueued).stopReason).toBe('cancelled')
    expect(harness.desktop.cancelCalls).toEqual([])
    expect(harness.desktop.updateQueueCalls.at(-1)).toMatchObject({
      sessionId,
      itemId: queuedB?.id,
      action: { kind: 'remove' },
    })
    expect(harness.desktop.agents.get(sessionId)?.status).toBe('running')

    // B 已没有自己的在途提示：再次 cancel 不得停掉 A 正在运行的回合。
    await clientB.agent.notify('session/cancel', { sessionId })
    await new Promise((resolve) => {
      setTimeout(resolve, 30)
    })
    expect(harness.desktop.cancelCalls).toEqual([])
    expect(harness.desktop.agents.get(sessionId)?.currentRun?.cancelled).toBe(false)
    harness.desktop.releaseSlow()
    expect((await aSlow).stopReason).toBe('end_turn')
    await harness.desktop.waitForIdle(sessionId)
    expect(
      findUpdate(clientB, sessionId, 'agent_message_chunk').map((update) => update.content),
    ).toContainEqual({ type: 'text', text: 'echo: [slow] a active' })

    const aCancel = clientA.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[cancel] a again' }],
    })
    await waitFor(() => harness.desktop.agents.get(sessionId)?.currentRun !== undefined)
    const bSurvives = clientB.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '[slow] b survives' }],
    })
    await waitFor(() =>
      harness.desktop.promptCalls.some((call) => call.content[0]?.text === '[slow] b survives'),
    )
    await clientA.agent.notify('session/cancel', { sessionId })
    expect((await aCancel).stopReason).toBe('cancelled')
    expect(harness.desktop.cancelCalls).toEqual([sessionId])
    await waitFor(() => harness.desktop.slowGates.length === 1)
    harness.desktop.releaseSlow()
    expect((await bSurvives).stopReason).toBe('end_turn')
    await harness.desktop.waitForIdle(sessionId)
    expect(harness.desktop.cancelCalls).toEqual([sessionId])
    expect(
      findUpdate(clientA, sessionId, 'agent_message_chunk').map((update) => update.content),
    ).toContainEqual({ type: 'text', text: 'echo: [slow] b survives' })

    const updatesBeforeClose = clientB.updates.filter(
      (notification) => notification.sessionId === sessionId,
    ).length
    await clientB.agent.request('session/close', { sessionId })
    await expect(
      clientB.agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'after close' }],
      }),
    ).rejects.toThrow(/not attached to this connection/)
    const finalA = await clientA.agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'a after b close' }],
    })
    expect(finalA.stopReason).toBe('end_turn')
    expect(clientB.updates.filter((notification) => notification.sessionId === sessionId).length).toBe(
      updatesBeforeClose,
    )
    await clientA.agent.request('session/close', { sessionId })
  })
})

describe('包名更名兼容性', () => {
  it('复用旧状态目录中的令牌、generation 与 owned 会话归属', async () => {
    const repo = await makeRepo()
    const desktop = new FakeDesktop()
    const legacyOwned = desktop.addSession({ cwd: repo.main, live: true, updatedAt: 2000 })
    const unowned = desktop.addSession({ cwd: repo.main, live: true, updatedAt: 1000 })
    const stateDir = await makeTempDir('dsh-acp-legacy-state-')
    tempDirs.push(stateDir)
    const legacyToken = `legacy-token-${'a'.repeat(32)}`
    await writeFile(
      join(stateDir, 'state.json'),
      `${JSON.stringify(
        {
          version: 1,
          token: legacyToken,
          generation: 3,
          enabled: true,
          endpoint: '',
          pid: 12345,
        },
        null,
        2,
      )}\n`,
    )
    await writeFile(
      join(stateDir, 'owned.json'),
      `${JSON.stringify({ version: 1, sessionIds: [legacyOwned.id] }, null, 2)}\n`,
    )
    const harness = await startBridge({ desktop, stateDir })
    harnesses.push(harness)
    expect(harness.token).toBe(legacyToken)
    expect(await harness.store.readOwned()).toEqual([legacyOwned.id])
    const state = await harness.store.readState()
    expect(state.generation).toBe(3)
    expect(state.enabled).toBe(true)
    const client = await clientFor(harness, legacyToken)
    await initialize(client)
    const listed = await client.agent.request('session/list', {})
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([legacyOwned.id])
    await expect(
      client.agent.request('session/resume', {
        sessionId: unowned.id,
        cwd: repo.main,
        mcpServers: [],
      }),
    ).rejects.toThrow(/not bridge-owned/)
    const resumed = await client.agent.request('session/resume', {
      sessionId: legacyOwned.id,
      cwd: repo.main,
      mcpServers: [],
    })
    expect(resumed.configOptions?.map((option) => option.id)).toEqual(['model', 'reasoning_effort'])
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
