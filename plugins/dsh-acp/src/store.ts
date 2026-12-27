import { randomBytes } from 'node:crypto'
import { unwatchFile, watchFile } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  OWNED_VERSION,
  STATE_POLL_INTERVAL_MS,
  STATE_VERSION,
  generateToken,
  ownedPathOf,
  parsePersistedOwned,
  parsePersistedState,
  statePathOf,
  tokensEqual,
  type PersistedOwned,
  type PersistedState,
} from './shared'

async function secureDirectory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch (error) {
    if (process.platform !== 'win32') throw error
  }
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  await secureDirectory(dirname(path))
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(tmp, 'wx', 0o600)
    await handle.writeFile(data, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await chmod(tmp, 0o600)
    await rename(tmp, path)
    await chmod(path, 0o600).catch((error: unknown) => {
      if (process.platform !== 'win32') throw error
    })
  } catch (error) {
    if (handle !== undefined) await handle.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

function sameState(left: PersistedState, right: PersistedState): boolean {
  return (
    left.version === right.version &&
    left.token === right.token &&
    left.generation === right.generation &&
    left.enabled === right.enabled &&
    left.endpoint === right.endpoint &&
    left.pid === right.pid
  )
}

export class StateStore {
  readonly statePath: string
  readonly ownedPath: string
  private writeTail: Promise<unknown> = Promise.resolve()

  constructor(readonly stateDir: string) {
    this.statePath = statePathOf(stateDir)
    this.ownedPath = ownedPathOf(stateDir)
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeTail.then(operation)
    this.writeTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async readStateIfPresent(): Promise<PersistedState | undefined> {
    let raw: string
    try {
      raw = await readFile(this.statePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    return parsePersistedState(raw, this.statePath)
  }

  async readState(): Promise<PersistedState> {
    const state = await this.readStateIfPresent()
    if (state === undefined) throw new Error(`状态文件不存在: ${this.statePath}`)
    return state
  }

  async ensureInitial(): Promise<PersistedState> {
    return this.serialize(async () => {
      await secureDirectory(this.stateDir)
      const existing = await this.readStateIfPresent()
      if (existing !== undefined) return existing
      const created: PersistedState = {
        version: STATE_VERSION,
        token: generateToken(),
        generation: 1,
        enabled: true,
        endpoint: '',
        pid: process.pid,
      }
      await writeFileAtomic(this.statePath, `${JSON.stringify(created, null, 2)}\n`)
      return created
    })
  }

  async update(mutate: (current: PersistedState) => PersistedState): Promise<PersistedState> {
    return this.serialize(async () => {
      const current = await this.readState()
      const next = mutate(current)
      if (sameState(current, next)) return current
      await writeFileAtomic(this.statePath, `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  async rotate(): Promise<PersistedState> {
    return this.update((current) => {
      let token = generateToken()
      while (tokensEqual(token, current.token)) token = generateToken()
      return { ...current, token, generation: current.generation + 1 }
    })
  }

  async setEnabled(enabled: boolean): Promise<PersistedState> {
    return this.update((current) => (current.enabled === enabled ? current : { ...current, enabled }))
  }

  async readOwned(): Promise<string[]> {
    let raw: string
    try {
      raw = await readFile(this.ownedPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    return parsePersistedOwned(raw, this.ownedPath).sessionIds
  }

  async writeOwned(sessionIds: readonly string[]): Promise<void> {
    return this.serialize(async () => {
      const owned: PersistedOwned = { version: OWNED_VERSION, sessionIds: [...new Set(sessionIds)] }
      await writeFileAtomic(this.ownedPath, `${JSON.stringify(owned, null, 2)}\n`)
    })
  }

  watch(callback: () => void, intervalMs = STATE_POLL_INTERVAL_MS): () => void {
    const listener = (): void => {
      callback()
    }
    watchFile(this.statePath, { interval: intervalMs, persistent: false }, listener)
    return () => {
      unwatchFile(this.statePath, listener)
    }
  }
}
