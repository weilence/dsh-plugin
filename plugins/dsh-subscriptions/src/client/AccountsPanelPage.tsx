import { useState, useSyncExternalStore } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Panel, PanelPage } from '@dsh-plugins/client-ui'
import { AccountsContent } from './AccountsSection'
import type { AccountsSectionInjected } from './contract'
import { NS } from './locales'

/** 注册方注入面：与设置面板共用同一个 AccountStore 实例（client/index.ts 装配）。 */
export type AccountsPanelInjected = AccountsSectionInjected

/** 完整组件 props：运行时份额 + locale 标准 seat + 注入面。 */
export type AccountsPanelPageProps = PropsRuntime<'main'> &
  PropsLocale<typeof NS> &
  InjectFace<AccountsPanelInjected>

/** 全局面板页：账号目录是日常打开的工作面——页壳承载标题与说明，「添加账号」在页头操作组，
 *  主体与设置面板共用 AccountsContent。 */
export function AccountsPanelPage(props: AccountsPanelPageProps) {
  const { t, store } = props
  const [addOpen, setAddOpen] = useState(false)
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const unavailable = state.runtime.ok === false ? state.runtime.reason : undefined
  return (
    <PanelPage
      title={t('section.label')}
      subtitle={t('section.subtitle')}
      actions={
        <Button
          variant="primary"
          size="sm"
          disabled={unavailable !== undefined || state.providers.length === 0}
          onClick={() => setAddOpen(true)}
        >
          {t('account.add')}
        </Button>
      }
    >
      <Panel>
        <AccountsContent store={store} t={t} addOpen={addOpen} onAddOpenChange={setAddOpen} />
      </Panel>
    </PanelPage>
  )
}
