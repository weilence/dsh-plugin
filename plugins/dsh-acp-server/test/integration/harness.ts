import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, type Config } from '../../src/index'
import { StateStore } from '../../src/store'
import { FakeDesktop } from '../support/fakeDesktop'
import { waitFor } from '../support/wait'

export interface BridgeHarness {
  desktop: FakeDesktop
  stateDir: string
  store: StateStore
  endpoint: string
  token: string
  dispose(): Promise<void>
}

export async function makeTempDir(prefix = 'dsh-acp-it-'): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)))
}

export async function startBridge(
  options: {
    scope?: 'owned' | 'shared'
    maxFrameBytes?: number
    maxConnections?: number
    handshakeTimeoutMs?: number
    desktop?: FakeDesktop
    stateDir?: string
    config?: Omit<Config, 'scope' | 'maxFrameBytes' | 'maxConnections' | 'handshakeTimeoutMs' | 'stateDir'>
  } = {},
): Promise<BridgeHarness> {
  const stateDir = options.stateDir ?? (await makeTempDir('dsh-acp-state-'))
  const desktop = options.desktop ?? new FakeDesktop()
  const store = new StateStore(stateDir)
  const config: Config = {
    stateDir,
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.maxFrameBytes === undefined ? {} : { maxFrameBytes: options.maxFrameBytes }),
    ...(options.maxConnections === undefined ? {} : { maxConnections: options.maxConnections }),
    ...(options.handshakeTimeoutMs === undefined ? {} : { handshakeTimeoutMs: options.handshakeTimeoutMs }),
    ...options.config,
  }
  await apply(desktop.ctx, config)
  const state = await waitFor(async () => {
    const current = await store.readState()
    return current.endpoint.length > 0 ? current : undefined
  })
  return {
    desktop,
    stateDir,
    store,
    endpoint: state.endpoint,
    token: state.token,
    dispose: async () => {
      await desktop.dispose()
      await rm(stateDir, { recursive: true, force: true })
    },
  }
}
