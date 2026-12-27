/** 「Git 仓库」入口：按配置挂在右侧栏标签与会话视图两处，注册插件详情页配置面板。 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only：shell.overlay 槽位契约（PropsRuntime 的 SlotMap 声明合并）。
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { ResidentNoticeSlotEntry } from '@dsh-plugins/client-ui'
import { ConfigSection } from './client/ConfigSection'
import { DiffTab } from './client/DiffTab'
import { diffFileName, parseGitDiffAddress } from './client/diffAddress'
import { GuideArtworkGit } from './client/GuideArtworkGit'
import { notices } from './client/notices'
import { getPlacement, subscribePlacement } from './client/placement'
import { ReposBody, type ReposBodyInjected } from './client/ReposBody'
import { en, NS, zh } from './client/locales'

/** 页类型 kind：右侧栏 openTab 按它打开页面，也是会话视图条目的 id。 */
const GIT_KIND = 'git-repos'
/** 实现标识，是标签类型在 tab 系统里的身份，同时是正文在 keyed 槽位上的注册键。 */
const GIT_ID = '@weilence/dsh-git'
const DIFF_KIND = 'git-diff'
const DIFF_ID = '@weilence/dsh-git/diff'

export const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'workspaces']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-git: locale')
  const t = ctx.locale.bind(NS)

  const injectBody = (): ReposBodyInjected => ({
    // 时间取词走事件时间求值，跟随宿主当前语言
    formatTime: (timestampMs) =>
      new Date(timestampMs).toLocaleString(ctx.locale.getSnapshot().active, {
        dateStyle: 'short',
        timeStyle: 'short',
      }),
    formatRelative: (timestampMs) => {
      const diff = timestampMs - Date.now()
      const units: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
        ['year', 365 * 86_400_000],
        ['month', 30 * 86_400_000],
        ['week', 7 * 86_400_000],
        ['day', 86_400_000],
        ['hour', 3_600_000],
        ['minute', 60_000],
        ['second', 1_000],
      ]
      const formatter = new Intl.RelativeTimeFormat(ctx.locale.getSnapshot().active, {
        numeric: 'auto',
      })
      for (const [unit, span] of units) {
        if (Math.abs(diff) >= span) return formatter.format(Math.round(diff / span), unit)
      }
      return formatter.format(0, 'second')
    },
    openResource: (address) => ctx.sidebarRight.openResource(address),
    workspaces: ctx.workspaces,
  })

  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: DIFF_ID,
        kind: DIFF_KIND,
        patterns: ['dsh-resource://git-diff/**'],
        title: (address) => {
          const request = parseGitDiffAddress(address)
          return request === undefined ? t('diff.title') : t('diff.tabTitle', { name: diffFileName(request) })
        },
      }),
    'dsh-git: diff tab type',
  )
  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register(
      {
        name: 'sidebar.right.pane.tab',
        key: DIFF_ID,
        locale: NS,
      },
      DiffTab,
    ),
  )

  // 入口随配置增删：placement 变化即按当前值重建——标签类型决定 openTab 认不认这个 kind，
  // 会话视图条目决定标签行有没有这一格，两处都不是正文渲染空壳能替代的
  ctx.effect(() => {
    let sidebarDisposers: readonly (() => void)[] = []
    let disposeView: (() => void) | undefined
    const sync = (): void => {
      const { sidebar, viewTab } = getPlacement()
      // 只重建变化的一处：未变的一处若也释放重注，宿主名单会先去掉再加回该条目，已激活的视图随之卸载重挂
      if (sidebar !== sidebarDisposers.length > 0) {
        for (const dispose of sidebarDisposers) dispose()
        sidebarDisposers = sidebar
          ? [
              ctx.sidebarRightTabs.register({
                id: GIT_ID,
                kind: GIT_KIND,
                title: () => t('type.label'),
                guide: [
                  {
                    id: 'repos',
                    order: 40,
                    title: () => t('guide.title'),
                    description: () => t('guide.description'),
                    icon: GuideArtworkGit,
                  },
                ],
              }),
              ctx.slots.inject('sidebar.right.pane.tab', () =>
                ctx.slots.register(
                  {
                    name: 'sidebar.right.pane.tab',
                    key: GIT_ID,
                    locale: NS,
                    inject: injectBody,
                  },
                  ReposBody,
                ),
              ),
            ]
          : []
      }
      if (viewTab !== (disposeView !== undefined)) {
        disposeView?.()
        disposeView = viewTab
          ? ctx.slots.inject('conversation.view', () =>
              ctx.slots.register(
                {
                  name: 'conversation.view',
                  id: GIT_KIND,
                  order: 10,
                  label: () => t('type.label'),
                  locale: NS,
                  inject: injectBody,
                },
                ReposBody,
              ),
            )
          : undefined
      }
    }
    sync()
    const unsubscribe = subscribePlacement(sync)
    return () => {
      unsubscribe()
      for (const dispose of sidebarDisposers) dispose()
      disposeView?.()
    }
  }, 'dsh-git: 入口注册')
  // 插件详情页配置面板（keyed 包名）：设置 → 插件 → 点开「Git 仓库」即见，
  // 显示位置与悬停弹出延时的编辑入口收敛在此，不再占提交图头部
  ctx.slots.inject('plugins.bundle.config', () =>
    ctx.slots.register(
      {
        name: 'plugins.bundle.config',
        key: GIT_ID,
        locale: NS,
      },
      ConfigSection,
    ),
  )
  // 写操作（检出 / 建分支 / 建标签 / 摘取 / 删除）的一次性反馈：面板内不渲染 Toast，
  // 由 shell.overlay 常驻显示点订阅播放，标签卸载后横幅仍能播完
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-git.notices',
        inject: () => ({ relay: notices }),
      },
      ResidentNoticeSlotEntry,
    ),
  )
}
