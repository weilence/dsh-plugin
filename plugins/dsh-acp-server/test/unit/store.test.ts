import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { StateStore } from '../../src/store'
import { STATE_FILE, isValidToken, tokensEqual } from '../../src/shared'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-acp-store-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('StateStore', () => {
  it('首次创建持久随机令牌，重复读取保持同一令牌', async () => {
    const dir = await tempDir()
    const store = new StateStore(dir)
    const first = await store.ensureInitial()
    expect(first.version).toBe(1)
    expect(isValidToken(first.token)).toBe(true)
    expect(first.generation).toBe(1)
    expect(first.enabled).toBe(true)
    expect(first.endpoint).toBe('')
    const second = await store.ensureInitial()
    expect(second.token).toBe(first.token)
    expect(await store.readState()).toEqual(first)
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, STATE_FILE))).mode & 0o077).toBe(0)
      expect((await stat(dir)).mode & 0o077).toBe(0)
    }
  })

  it('轮换令牌递增 generation 并使旧令牌失效；启停可往返', async () => {
    const dir = await tempDir()
    const store = new StateStore(dir)
    const initial = await store.ensureInitial()
    const rotated = await store.rotate()
    expect(rotated.generation).toBe(initial.generation + 1)
    expect(rotated.token).not.toBe(initial.token)
    expect(tokensEqual(rotated.token, initial.token)).toBe(false)
    const disabled = await store.setEnabled(false)
    expect(disabled.enabled).toBe(false)
    expect((await store.readState()).enabled).toBe(false)
    const enabled = await store.setEnabled(true)
    expect(enabled.enabled).toBe(true)
    // 内容未变时 update 不产生额外写入。
    expect(await store.update((current) => current)).toEqual({ ...enabled, token: rotated.token })
  })

  it('endpoint 更新保留令牌并写权限 0600', async () => {
    const dir = await tempDir()
    const store = new StateStore(dir)
    const initial = await store.ensureInitial()
    const updated = await store.update((current) => ({ ...current, endpoint: '/tmp/acp.sock', pid: 42 }))
    expect(updated.token).toBe(initial.token)
    expect(updated.endpoint).toBe('/tmp/acp.sock')
    expect(updated.pid).toBe(42)
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, STATE_FILE))).mode & 0o077).toBe(0)
    }
  })

  it('损坏状态文件显式失败且不被静默覆盖', async () => {
    const dir = await tempDir()
    const store = new StateStore(dir)
    const path = join(dir, STATE_FILE)
    await writeFile(path, '{"version":1,"token":"secret-value"', { mode: 0o600 })
    await expect(store.ensureInitial()).rejects.toThrow('状态文件损坏')
    expect(await readFile(path, 'utf8')).toContain('secret-value')
  })

  it('归属列表缺失视为空，写入后可读且去重', async () => {
    const dir = await tempDir()
    const store = new StateStore(dir)
    expect(await store.readOwned()).toEqual([])
    await store.writeOwned(['session-a', 'session-b', 'session-a'])
    expect(await store.readOwned()).toEqual(['session-a', 'session-b'])
    await writeFile(store.ownedPath, 'not-json', { mode: 0o600 })
    await expect(store.readOwned()).rejects.toThrow('会话归属文件损坏')
  })

  it('chmod 已存在目录不可读时拒绝（POSIX）', async () => {
    if (process.platform === 'win32') return
    const dir = await tempDir()
    await chmod(dir, 0o755)
    const store = new StateStore(dir)
    await store.ensureInitial()
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
  })
})
