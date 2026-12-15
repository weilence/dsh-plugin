import type { McpManagerFace } from '../mcpStatus'

export interface McpManagerSource {
  getSnapshot(): McpManagerFace | undefined
  subscribe(listener: () => void): () => void
}

export interface WritableMcpManagerSource extends McpManagerSource {
  set(manager: McpManagerFace | undefined): void
}

/** 浏览器侧记录当前可用的 MCP 管理器 Remote，供入口常驻的前提下读取实时可用性。 */
export function createMcpManagerSource(): WritableMcpManagerSource {
  let manager: McpManagerFace | undefined
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => manager,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next) {
      if (next === manager) return
      manager = next
      listeners.forEach((listener) => listener())
    },
  }
}
