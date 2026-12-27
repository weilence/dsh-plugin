import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only：ctx.remote 的 ClientRemote 声明合并、connectors / mcpManager Remote 方法面、
// conversation.session.header.utilities 槽位键、pluginSections 注册面、
// shell.overlay 槽位契约与 locale 服务面。
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-connectors/remote'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ImportDialog, type ImportDialogInjected } from './client/ImportDialog'
import { McpStatusAction } from './client/McpStatusAction'
import { McpStatusDialog, type McpStatusDialogInjected } from './client/McpStatusDialog'
import { createImportSectionSource } from './client/import-section'
import { NS, en, zh } from './client/locales'
import { createMcpManagerSource } from './client/manager-source'
import { createPluginNavigationSource } from './client/navigation-source'
import { createRequestsBridge } from './client/requests'

export const inject: string[] = ['slots', 'locale', 'remote']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-mcp: copy dictionaries')
  const t = ctx.locale.bind(NS)
  const bridge = createRequestsBridge()
  const statusBridge = createRequestsBridge()
  const importSection = createImportSectionSource(ctx.locale, t, bridge.open)
  const managerSource = createMcpManagerSource()
  const navigationSource = createPluginNavigationSource()
  // 入口常驻：管理器 Remote 缺席时按钮仍在，弹窗说明当前不可用。
  ctx.inject(['remote:mcpManager'], (scope) => {
    managerSource.set(scope.remote.mcpManager)
    scope.effect(
      () => () => {
        managerSource.set(undefined)
      },
      'dsh-mcp: mcp manager availability',
    )
  })
  ctx.inject(['pluginNavigation'], (scope) => {
    navigationSource.set(scope.pluginNavigation)
    scope.effect(
      () => () => {
        navigationSource.set(undefined)
      },
      'dsh-mcp: plugin navigation availability',
    )
  })
  // 会话头部右侧工具区：官方 session-panel (-10)、liveshare (-7)、schedule (-5)
  // 之后、溢出菜单 (0) 之前，排在最右。
  ctx.slots.inject('conversation.session.header.utilities', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.header.utilities',
        id: 'dsh-mcp.status',
        order: -4,
        locale: NS,
        inject: () => ({ bridge: statusBridge }),
      },
      McpStatusAction,
    ),
  )
  // 弹窗挂在工具区单元之外的常驻槽位：切换会话、工具区卸载或重挂时状态不丢。
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-mcp.status-dialog',
        locale: NS,
        inject: (): McpStatusDialogInjected => ({
          bridge: statusBridge,
          manager: managerSource,
        }),
      },
      McpStatusDialog,
    ),
  )
  // Connectors 捆绑包未启用（connectors Remote 缺席）时不注册分区入口；
  // 0.4 的官方 Connectors 分区没有可追加动作的扩展槽，导入入口作为独立分区
  // 出现在 Installed 侧栏，`+` 菜单项直接打开常驻导入弹窗。
  ctx.inject(['pluginSections', 'remote:connectors'], (scope) => {
    scope.effect(
      () =>
        scope.pluginSections.register({
          id: 'dsh-mcp',
          order: 1,
          source: importSection,
        }),
      'dsh-mcp: JSON import section',
    )
  })
  // 弹窗挂在分区外的常驻槽位；官方无法中止写入，结果只在此展示。
  ctx.inject(['remote:connectors'], (scope) => {
    scope.slots.inject('shell.overlay', () =>
      scope.slots.register(
        {
          name: 'shell.overlay',
          id: 'dsh-mcp.import-dialog',
          locale: NS,
          inject: (): ImportDialogInjected => ({
            bridge,
            connectors: scope.remote.connectors,
            navigation: navigationSource,
          }),
        },
        ImportDialog,
      ),
    )
  })
}
