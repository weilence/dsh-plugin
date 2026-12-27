import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const AGENT_NAME = 'deepseek-harness-desktop-acp'
export const AGENT_VERSION = '0.1.0'

export const HANDSHAKE_TAG = 'dshAcpServer'
export const HANDSHAKE_VERSION = 1

export const STATE_VERSION = 1
export const OWNED_VERSION = 1
export const STATE_FILE = 'state.json'
export const OWNED_FILE = 'owned.json'
// 包名更名后保持原状态目录名，继续复用既有令牌、开关状态与 owned 会话归属。
export const STATE_DIR_NAME = 'dsh-acp-server'

export const DEFAULT_MAX_CONNECTIONS = 8
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000
export const DEFAULT_WRITE_TIMEOUT_MS = 30000
export const DEFAULT_SESSION_LIST_PAGE_SIZE = 100
export const STATE_POLL_INTERVAL_MS = 200

export const AUTH_LINE_LIMIT_BYTES = 16 * 1024

export interface PersistedState {
  version: typeof STATE_VERSION
  token: string
  generation: number
  enabled: boolean
  endpoint: string
  pid: number
}

export interface PersistedOwned {
  version: typeof OWNED_VERSION
  sessionIds: string[]
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveStateDir(
  configured: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  if (configured !== undefined) return resolve(configured)
  const configuredHome = env.DSH_HOME?.trim()
  const home =
    configuredHome !== undefined && configuredHome.length > 0 ? configuredHome : join(homedir(), '.dsh')
  return resolve(home, STATE_DIR_NAME)
}

export function statePathOf(stateDir: string): string {
  return join(stateDir, STATE_FILE)
}

export function ownedPathOf(stateDir: string): string {
  return join(stateDir, OWNED_FILE)
}

export function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

export function isValidToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(value)
}

export function tokensEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest()
  const rightDigest = createHash('sha256').update(right, 'utf8').digest()
  return timingSafeEqual(leftDigest, rightDigest)
}

export function parsePersistedState(raw: string, file: string): PersistedState {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch {
    throw new Error(`状态文件损坏（JSON 无法解析）: ${file}`)
  }
  if (!isRecord(value)) throw new Error(`状态文件损坏（不是对象）: ${file}`)
  const { version, token, generation, enabled, endpoint, pid } = value
  if (version !== STATE_VERSION) throw new Error(`状态文件损坏（version 无效）: ${file}`)
  if (!isValidToken(token)) throw new Error(`状态文件损坏（token 无效）: ${file}`)
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new Error(`状态文件损坏（generation 无效）: ${file}`)
  }
  if (typeof enabled !== 'boolean') throw new Error(`状态文件损坏（enabled 无效）: ${file}`)
  if (typeof endpoint !== 'string') throw new Error(`状态文件损坏（endpoint 无效）: ${file}`)
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 0) {
    throw new Error(`状态文件损坏（pid 无效）: ${file}`)
  }
  return { version: STATE_VERSION, token, generation, enabled, endpoint, pid }
}

export function parsePersistedOwned(raw: string, file: string): PersistedOwned {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch {
    throw new Error(`会话归属文件损坏（JSON 无法解析）: ${file}`)
  }
  if (!isRecord(value)) throw new Error(`会话归属文件损坏（不是对象）: ${file}`)
  if (value.version !== OWNED_VERSION) throw new Error(`会话归属文件损坏（version 无效）: ${file}`)
  if (
    !Array.isArray(value.sessionIds) ||
    value.sessionIds.some((id) => typeof id !== 'string' || id.length === 0)
  ) {
    throw new Error(`会话归属文件损坏（sessionIds 无效）: ${file}`)
  }
  const unique = new Set(value.sessionIds as string[])
  return { version: OWNED_VERSION, sessionIds: [...unique] }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return String(error)
}

export function hostErrorFields(error: unknown): { code: string; message: string } | undefined {
  if (!isRecord(error)) return undefined
  if (typeof error.code !== 'string' || typeof error.message !== 'string') return undefined
  return { code: error.code, message: error.message }
}
