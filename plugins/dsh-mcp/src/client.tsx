import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only：ctx.remote 的 ClientRemote 声明合并、connectors / mcpManager Remote 方法面、
// plugins.tab / connectors.actions / conversation.session.header.utilities 槽位键、
// shell.overlay 槽位契约与 locale 服务面。
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-connectors/client'
import type {} from '@deepseek-ai/dsh-client-ui-connectors/remote'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ImportAction } from './client/ImportAction'
import { ImportDialog, type ImportDialogInjected } from './client/ImportDialog'
import { McpStatusAction } from './client/McpStatusAction'
import { McpStatusDialog, type McpStatusDialogInjected } from './client/McpStatusDialog'
import { NS, en, zh } from './client/locales'
import { createMcpManagerSource } from './client/manager-source'
import { createRequestsBridge } from './client/requests'

export const inject: string[] = ['slots', 'locale', 'remote']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-mcp: copy dictionaries')
  const bridge = createRequestsBridge()
  const statusBridge = createRequestsBridge()
  const managerSource = createMcpManagerSource()
  // 入口常驻：管理器 Remote 缺席时按钮仍在，弹窗说明当前不可用。
  ctx.inject(['remote.mcpManager'], (scope) => {
    managerSource.set(scope.remote.mcpManager)
    scope.effect(
      () => () => {
        managerSource.set(undefined)
      },
      'dsh-mcp: mcp manager availability',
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
  // Connectors 捆绑包未启用（remote.connectors 缺席）时不注册任何入口；
  // 组合里出现该 Remote 时本作用域自动进入（与官方 Connectors 页同款装配）。
  ctx.inject(['remote.connectors'], (scope) => {
    // Connectors 页首标题行的动作区：官方「导入」「Add an MCP server」在
    // order -1 / 0，本插件按钮排在其前。
    scope.slots.inject('connectors.actions', () =>
      scope.slots.register(
        {
          name: 'connectors.actions',
          id: 'dsh-mcp.import-json',
          order: -2,
          locale: NS,
          inject: () => ({ bridge }),
        },
        ImportAction,
      ),
    )
    // 弹窗挂在动作行外的常驻槽位：动作行随 Connectors 标签页视图切换卸载，
    // 弹窗与进行中的导入不能随之卸载（官方无法中止写入，结果只在此展示）。
    scope.slots.inject('shell.overlay', () =>
      scope.slots.register(
        {
          name: 'shell.overlay',
          id: 'dsh-mcp.import-dialog',
          locale: NS,
          inject: (): ImportDialogInjected => ({
            bridge,
            connectors: scope.remote.connectors,
          }),
        },
        ImportDialog,
      ),
    )
  })
}
