import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { PluginSectionSnapshot } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { McpT } from './locales'

/**
 * 0.4 起 Connectors 动作区由官方分区独占；第三方导入入口作为独立 Installed 分区
 * 注册，分区标题的 `+` 菜单直接打开常驻导入弹窗。
 */
export function createImportSectionSource(
  locale: Pick<ClientContext['locale'], 'subscribe'>,
  t: McpT,
  open: () => void,
): HostObservable<PluginSectionSnapshot> {
  let cached: PluginSectionSnapshot | undefined
  let unsubscribeLocale: (() => void) | undefined
  const listeners = new Set<() => void>()
  const invalidate = (): void => {
    cached = undefined
    for (const listener of [...listeners]) listener()
  }
  const build = (): PluginSectionSnapshot => ({
    label: t('mcp.action'),
    entries: [],
    action: {
      id: 'mcp-import',
      label: t('action.importJson'),
      items: [{ id: 'import-json', label: t('action.importJson'), onSelect: open }],
    },
  })
  return {
    getSnapshot: () => (cached ??= build()),
    subscribe: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1) {
        cached = undefined
        unsubscribeLocale = locale.subscribe(invalidate)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          unsubscribeLocale?.()
          unsubscribeLocale = undefined
        }
      }
    },
  }
}
