/**
 * 弹窗请求桥：connectors.actions 动作单元随 Connectors 标签页视图切换卸载，
 * 弹窗必须挂在 shell.overlay 常驻单元——动作单元经此桥发起打开请求，
 * 常驻单元订阅后渲染弹窗（模式与 dsh-sessions 的弹窗桥一致）。
 */
export function createRequestsBridge() {
  let open = false
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getOpen: (): boolean => open,
    open: (): void => {
      open = true
      listeners.forEach((listener) => listener())
    },
    close: (): void => {
      open = false
      listeners.forEach((listener) => listener())
    },
  }
}

export type RequestsBridge = ReturnType<typeof createRequestsBridge>
