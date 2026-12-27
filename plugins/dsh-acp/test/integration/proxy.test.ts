import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestClient } from '../support/acpClient'
import { waitFor } from '../support/wait'
import { makeTempDir, startBridge, type BridgeHarness } from './harness'

const proxyPath = resolve(fileURLToPath(new URL('../../lib/proxy.js', import.meta.url)))
const harnesses: BridgeHarness[] = []
const children: ChildProcessWithoutNullStreams[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill()
  }
  for (const harness of harnesses.splice(0)) await harness.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function requireProxyBuild(): void {
  if (!existsSync(proxyPath)) {
    throw new Error(`缺少构建产物 ${proxyPath}；请先运行 pnpm --filter @weilence/dsh-acp build`)
  }
}

interface CliResult {
  code: number | null
  stdout: string
  stderr: string
}

function runProcess(args: string[]): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [proxyPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      resolvePromise({ code, stdout, stderr })
    })
  })
}

async function repoDir(): Promise<{ cwd: string; root: string }> {
  const root = await makeTempDir('dsh-acp-proxy-repo-')
  tempDirs.push(root)
  const cwd = join(root, 'repo')
  await mkdir(cwd, { recursive: true })
  return { cwd: await realpath(cwd), root }
}

describe('stdio proxy CLI', () => {
  it('CLI 帮助使用 dsh-acp 并提示旧命令别名', async () => {
    requireProxyBuild()
    const help = await runProcess(['--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('dsh-acp [proxy]')
    expect(help.stdout).toContain('旧命令别名 dsh-acp-server 仍可用')
  })

  it('只把 ACP NDJSON 写到 stdout 并端到端完成 initialize/new/prompt', async () => {
    requireProxyBuild()
    const harness = await startBridge()
    harnesses.push(harness)
    const repo = await repoDir()
    const child = spawn(process.execPath, [proxyPath, '--state-dir', harness.stateDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.push(child)
    let rawStdout = ''
    let rawStderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      rawStdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      rawStderr += chunk.toString('utf8')
    })
    interface JsonRpcMessage {
      jsonrpc?: string
      id?: number | string
      method?: string
      result?: Record<string, unknown>
      params?: Record<string, unknown>
    }
    const pending = new Map<
      number,
      { resolve: (value: JsonRpcMessage) => void; reject: (error: Error) => void }
    >()
    const notifications: JsonRpcMessage[] = []
    const lines: JsonRpcMessage[] = []
    let nextId = 1
    const lineReader = createInterface({ input: child.stdout })
    lineReader.on('line', (line) => {
      if (line.trim().length === 0) return
      let message: JsonRpcMessage
      try {
        message = JSON.parse(line) as JsonRpcMessage
      } catch {
        for (const waiter of pending.values())
          waiter.reject(new Error(`non-JSON line on proxy stdout: ${line}`))
        return
      }
      lines.push(message)
      if (message.jsonrpc !== '2.0') {
        for (const waiter of pending.values()) waiter.reject(new Error(`line is not JSON-RPC 2.0: ${line}`))
        return
      }
      if (typeof message.id === 'number') {
        const waiter = pending.get(message.id)
        if (waiter !== undefined) {
          pending.delete(message.id)
          waiter.resolve(message)
        }
      } else {
        notifications.push(message)
      }
    })
    const request = (method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> => {
      const id = nextId
      nextId += 1
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`timed out waiting for ${method} response; stderr=${rawStderr}`))
        }, 4000)
        pending.set(id, {
          resolve: (message) => {
            clearTimeout(timer)
            resolvePromise(message)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    }
    const init = await request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'proxy-test-client', version: '1.0.0' },
      clientCapabilities: {},
    })
    const initResult = init.result as {
      protocolVersion: number
      agentCapabilities?: Record<string, unknown>
    }
    expect(initResult.protocolVersion).toBe(1)
    expect(initResult.agentCapabilities?.sessionCapabilities).toEqual({ list: {}, resume: {}, close: {} })

    const created = await request('session/new', { cwd: repo.cwd, mcpServers: [] })
    const sessionId = created.result?.sessionId as string
    expect(sessionId).toMatch(/^session-/)
    const prompt = await request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hello via proxy' }],
    })
    expect(prompt.result?.stopReason).toBe('end_turn')
    expect(
      notifications.some(
        (message) =>
          message.method === 'session/update' &&
          (message.params as { update?: { sessionUpdate?: string } } | undefined)?.update?.sessionUpdate ===
            'agent_message_chunk',
      ),
    ).toBe(true)
    expect(rawStdout).not.toContain(harness.token)
    expect(rawStderr).not.toContain(harness.token)
    expect(rawStderr).toBe('')
    expect(lines.every((message) => message.jsonrpc === '2.0')).toBe(true)

    child.stdin.end()
    const exitCode = await new Promise<number | null>((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error('proxy did not exit after stdin end')), 3000)
      child.once('close', (code) => {
        clearTimeout(timer)
        resolvePromise(code)
      })
    })
    expect(exitCode).toBe(0)
  })

  it('CLI status/rotate/disable/enable 不输出令牌；停用后 proxy 拒绝且 stdout 为空', async () => {
    requireProxyBuild()
    const harness = await startBridge()
    harnesses.push(harness)
    const status = await runProcess(['status', '--state-dir', harness.stateDir])
    expect(status.code).toBe(0)
    expect(status.stdout).not.toContain(harness.token)
    expect(status.stdout).not.toContain('"token"')
    const parsedStatus = JSON.parse(status.stdout) as Record<string, unknown>
    expect(parsedStatus.enabled).toBe(true)
    expect(parsedStatus.generation).toBe(1)
    expect(parsedStatus.endpoint).toBe(harness.endpoint)

    const rotated = await runProcess(['rotate', '--state-dir', harness.stateDir])
    expect(rotated.code).toBe(0)
    expect(rotated.stdout).not.toContain(harness.token)
    const rotatedState = await harness.store.readState()
    expect(rotatedState.generation).toBe(2)
    expect(rotatedState.token).not.toBe(harness.token)
    expect(rotated.stdout).not.toContain(rotatedState.token)

    const client = await createTestClient({
      endpoint: harness.endpoint,
      token: rotatedState.token,
    })
    await client.agent.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'cli-test', version: '1.0.0' },
      clientCapabilities: {},
    })
    client.close()

    const disabled = await runProcess(['disable', '--state-dir', harness.stateDir])
    expect(disabled.code).toBe(0)
    expect(disabled.stdout).not.toContain(rotatedState.token)
    await waitFor(
      async () => {
        const state = await harness.store.readState()
        return !state.enabled && state.endpoint === '' ? state : undefined
      },
      { timeoutMs: 3000 },
    )
    const disabledStatus = await runProcess(['status', '--state-dir', harness.stateDir])
    expect(JSON.parse(disabledStatus.stdout).enabled).toBe(false)
    expect(disabledStatus.stdout).not.toContain(rotatedState.token)
    const proxyWhileDisabled = await runProcess(['--state-dir', harness.stateDir])
    expect(proxyWhileDisabled.code).toBe(1)
    expect(proxyWhileDisabled.stdout).toBe('')
    expect(proxyWhileDisabled.stderr).not.toContain(rotatedState.token)
    expect(proxyWhileDisabled.stderr).toContain('已停用')

    const enabled = await runProcess(['enable', '--state-dir', harness.stateDir])
    expect(enabled.code).toBe(0)
    expect(enabled.stdout).not.toContain(rotatedState.token)
    const ready = await waitFor(
      async () => {
        const state = await harness.store.readState()
        return state.enabled && state.endpoint.length > 0 ? state : undefined
      },
      { timeoutMs: 3000 },
    )
    const fresh = await createTestClient({ endpoint: ready.endpoint, token: ready.token })
    await fresh.agent.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'cli-test-2', version: '1.0.0' },
      clientCapabilities: {},
    })
    fresh.close()
  })

  it('缺少状态文件时显式失败且不写 stdout', async () => {
    requireProxyBuild()
    const stateDir = await makeTempDir('dsh-acp-missing-')
    tempDirs.push(stateDir)
    const result = await runProcess(['proxy', '--state-dir', stateDir])
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('状态文件不存在')
  })
})
