/**
 * 弹窗请求桥：Installed 分区只在 Plugins 页挂载，弹窗必须挂在 shell.overlay
 * 常驻单元——分区菜单经此桥发起打开请求，常驻单元订阅后渲染弹窗
 *（模式与 dsh-sessions 的弹窗桥一致）。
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
