import type { SessionId } from '@deepseek-ai/dsh-session'

/** 迁移请求：会话行「…」菜单发起。 */
export interface MigrateDialogRequest {
  kind: 'migrate'
  sessionId: SessionId
  title: string
}
/** 预设迁移请求：会话行「…」菜单发起。 */
export interface PresetDialogRequest {
  kind: 'preset'
  sessionId: SessionId
  title: string
}
/** 就地回退请求：用户消息操作行的 ↶ 按钮发起。 */
export interface RewindDialogRequest {
  kind: 'rewind'
  sessionId: SessionId
  messageId: string
}

export type SessionDialogRequest = MigrateDialogRequest | PresetDialogRequest | RewindDialogRequest
/** 菜单条目能发起的请求子集（回退由用户消息操作行发起，不经菜单）。 */
export type MenuDialogRequest = MigrateDialogRequest | PresetDialogRequest

export function createRequestsBridge() {
  let request: SessionDialogRequest | null = null
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    get: () => request,
    open: (next: SessionDialogRequest) => {
      request = next
      listeners.forEach((listener) => listener())
    },
    close: () => {
      request = null
      listeners.forEach((listener) => listener())
    },
  }
}

export type RequestsBridge = ReturnType<typeof createRequestsBridge>
