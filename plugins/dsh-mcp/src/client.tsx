import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only：ctx.remote 的 ClientRemote 声明合并、connectors Remote 方法面、
// plugins.tab / connectors.actions 槽位键、shell.overlay 槽位契约与 locale 服务面。
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-connectors/client'
import type {} from '@deepseek-ai/dsh-client-ui-connectors/remote'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ImportAction } from './client/ImportAction'
import { ImportDialog, type ImportDialogInjected } from './client/ImportDialog'
import { NS, en, zh } from './client/locales'
import { createRequestsBridge } from './client/requests'

export const inject: string[] = ['slots', 'locale', 'remote']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-mcp: copy dictionaries')
  const bridge = createRequestsBridge()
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
