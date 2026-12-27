import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'

/** 官方 Plugins 页导航服务（由 plugin-manager client 提供）。 */
export type PluginNavigationFace = ClientContext['pluginNavigation']

export interface PluginNavigationSource {
  getSnapshot(): PluginNavigationFace | undefined
  subscribe(listener: () => void): () => void
}

export interface WritablePluginNavigationSource extends PluginNavigationSource {
  set(navigation: PluginNavigationFace | undefined): void
}

/** 浏览器侧记录当前可用的 Plugins 页导航服务，导入结果据此决定是否提供跳转入口。 */
export function createPluginNavigationSource(): WritablePluginNavigationSource {
  let navigation: PluginNavigationFace | undefined
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => navigation,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next) {
      if (next === navigation) return
      navigation = next
      listeners.forEach((listener) => listener())
    },
  }
}
