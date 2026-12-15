import { useState, useSyncExternalStore } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Panel, PanelPage } from '@dsh-plugins/client-ui'
import { AccountsContent } from './AccountsContent'
import type { AccountsPanelInjected } from './contract'
import { NS } from './locales'

/** 完整组件 props：运行时份额 + locale 标准 seat + 注入面。 */
export type AccountsPanelPageProps = PropsRuntime<'main'> &
  PropsLocale<typeof NS> &
  InjectFace<AccountsPanelInjected>

/** 全局面板页：页壳承载标题与说明，「添加账号」在页头操作组，主体是 AccountsContent。 */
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
