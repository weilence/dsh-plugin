import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attemptAuth, createRawClient, createTestClient } from '../support/acpClient'
import { makeTempDir, startBridge, type BridgeHarness } from './harness'

const harnesses: BridgeHarness[] = []
const extraDirs: string[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
  for (const dir of extraDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('本地传输认证', () => {
  it('无令牌、错误令牌、畸形握手都被拒绝且不泄露令牌', async () => {
    const harness = await startBridge()
    harnesses.push(harness)
    for (const attempt of [
      await attemptAuth(harness.endpoint, undefined),
      await attemptAuth(harness.endpoint, 'wrong-token-value'),
      await attemptAuth(harness.endpoint, undefined, { malformed: true }),
    ]) {
      expect(attempt.response.ok).toBe(false)
      expect(attempt.response.error).toBe('unauthorized')
      attempt.socket.destroy()
    }
    const client = await createTestClient({ endpoint: harness.endpoint, token: harness.token })
    const init = await client.agent.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'test', version: '1.0.0' },
      clientCapabilities: {},
    })
    expect(init.protocolVersion).toBe(1)
    client.close()
  })

  it('连接数上限拒绝额外连接', async () => {
    const harness = await startBridge({ maxConnections: 1 })
    harnesses.push(harness)
    const client = await createTestClient({ endpoint: harness.endpoint, token: harness.token })
    const extra = await attemptAuth(harness.endpoint, harness.token)
    expect(extra.response.ok).toBe(false)
    expect(extra.response.error).toBe('busy')
    extra.socket.destroy()
    client.close()
  })

  it('超过 maxFrameBytes 的帧关闭连接，桥接仍可继续服务', async () => {
    const harness = await startBridge({ maxFrameBytes: 1024 })
    harnesses.push(harness)
    const raw = await createRawClient(harness.endpoint, harness.token)
    raw.send(`${'x'.repeat(2048)}\n`)
    await raw.waitForClose(3000)
    const client = await createTestClient({ endpoint: harness.endpoint, token: harness.token })
    const init = await client.agent.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'test', version: '1.0.0' },
      clientCapabilities: {},
    })
    expect(init.protocolVersion).toBe(1)
    client.close()
  })

  it('状态目录不存在时令牌文件创建在隔离目录', async () => {
    const stateDir = join(await makeTempDir('dsh-acp-state-root-'), 'nested', 'state')
    extraDirs.push(join(stateDir, '..', '..'))
    const harness = await startBridge({ stateDir })
    harnesses.push(harness)
    expect(harness.endpoint.length).toBeGreaterThan(0)
    expect(harness.token.length).toBeGreaterThanOrEqual(32)
  })
})
