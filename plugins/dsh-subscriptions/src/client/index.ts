import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AccountsPanelIcon } from './AccountsPanelIcon'
import { AccountsPanelPage } from './AccountsPanelPage'
import { AccountsSection } from './AccountsSection'
import type { AccountsSectionInjected } from './contract'
import { AccountsNoticesToast, type AccountsNoticesInjected } from './AccountsNoticesToast'
import { reportUiLanguage } from './language'
import { NS, en, zh } from './locales'
import { createOperations } from './operations'
import { AccountStore } from './store'
import { ProviderUsageChip } from './usage/UsageChip'

export const inject: string[] = [
  'slots',
  'remote',
  // 全部展示文案跟随宿主语言：词典注册进 locale 服务，语言环境取其服务面。
  'locale',
  'modelDirectories',
]

export function apply(ctx: ClientContext) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-subscriptions: copy dictionaries')
  // 导航 label thunk 用 apply 域绑定（调用时读当前语言）；面板的 t 由注册声明
  // locale 命名空间获得框架标准 seat——每个语言切换换新函数引用，memo 组件
  // 靠浅比较自动刷新。
  const t = ctx.locale.bind(NS)
  const operations = createOperations()
  const store = new AccountStore({ ctx, operations })
  /** 全局面板 id：侧栏入口（sidebar.panellist）与中栏页面（main keyed）同 id 关联。 */
  const ACCOUNTS_PANEL_ID = 'dsh-subscriptions'
  ctx.effect(() => store.start(), 'dsh-subscriptions: accounts panel')
  // 模型选择器里的路由名是 Host 在注册那一刻定下的字符串：界面语言一变就上报，Host 换名后再刷目录。
  ctx.effect(
    () =>
      reportUiLanguage({
        active: () => ctx.locale.getLocale().active,
        subscribe: (listener) => ctx.locale.subscribe(listener),
        onReset: (listener) => ctx.on('connection/reset', listener),
        report: operations.reportLanguage,
        onChanged: () => void store.refresh(),
      }),
    'dsh-subscriptions: report UI language',
  )
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'dsh-subscriptions-usage',
        order: 10,
        locale: NS,
        inject: (sessionId: SessionId) => ({
          sessionId,
          directories: ctx.modelDirectories,
          locale: ctx.locale,
          store,
        }),
      },
      ProviderUsageChip,
    ),
  )
  // 全局面板：账号目录是日常打开的工作面；点击侧栏入口由侧栏外壳调 layout.selectPanel
  // 打开，插件不自管导航。设置页里的同一面板保留并存，共用同一个 store 实例。
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: ACCOUNTS_PANEL_ID,
        locale: NS,
        inject: (): AccountsSectionInjected => ({ store }),
      },
      AccountsPanelPage,
    ),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: ACCOUNTS_PANEL_ID,
        order: 20,
        locale: NS,
        label: () => t('section.label'),
      },
      AccountsPanelIcon,
    ),
  )
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'dsh-subscriptions',
        order: 12,
        label: () => t('section.label'),
        locale: NS,
        inject: (): AccountsSectionInjected => ({ store }),
      },
      AccountsSection,
    ),
  )
  // 一次性通知的常驻显示点：面板 / 弹窗内不渲染 Toast，反馈在触发面关闭前后都能播完。
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-subscriptions.notices',
        locale: NS,
        inject: (): AccountsNoticesInjected => ({ relay: store.notices }),
      },
      AccountsNoticesToast,
    ),
  )
}
