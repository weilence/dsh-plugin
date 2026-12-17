import { useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CardList, ConfirmDialog, ModelTable } from '@dsh-plugins/client-ui'
import type { ExpandableCardProps, ModelTableRowData, PillData } from '@dsh-plugins/client-ui'
import shared from '@dsh-plugins/client-ui/styles'
import type { AccountWire, ListingDegradedCode } from '../accounts/wire'
import { AddAccountDialog } from './AddAccountDialog'
import { messageText } from './locales'
import type { ModelsKey, ModelsT } from './locales'
import { SignInDialog } from './SignInDialog'
import type { AccountStore } from './store'
import local from './AccountsContent.module.css'

const styles = { ...shared }

const DEGRADED_KEY = {
  catalog_unavailable: 'listing.catalogUnavailable',
  catalog_empty: 'listing.catalogEmpty',
} as const satisfies Record<ListingDegradedCode, ModelsKey>

function accountPills(account: AccountWire, t: ModelsT): PillData[] {
  const pills: PillData[] = [
    account.models === undefined
      ? { text: t('account.modelsLoading') }
      : { text: t('account.models', { count: account.models.length }) },
  ]
  if (account.degraded !== undefined) {
    pills.push({
      text: t(DEGRADED_KEY[account.degraded.code]),
      tone: 'warn',
      title: account.degraded.detail,
    })
  }
  if (account.hiddenModels.length > 0) {
    pills.push({ text: t('account.hiddenModels', { count: account.hiddenModels.length }) })
  }
  return pills
}

export interface AccountsContentProps {
  store: AccountStore
  t: ModelsT
  addOpen: boolean
  onAddOpenChange: (open: boolean) => void
}

/** 账号目录主体：状态区、账号卡片与全部弹窗——由全局面板承载，「添加账号」弹窗开关在页头操作组。 */
export function AccountsContent(props: AccountsContentProps) {
  const { store, t, addOpen, onAddOpenChange } = props
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [signOutKey, setSignOutKey] = useState<string | null>(null)
  // 展开状态按账号键记在面板里：目录刷新重建行时保持不动，账号退出后随之失效。
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  // 同一时刻只驱动一个登录尝试：进行中时其余账号的登录类操作禁用。
  const signingIn = state.attempt?.running === true
  const unavailable = state.runtime.ok === false ? state.runtime.reason : undefined
  const rowOf = (account: AccountWire): ExpandableCardProps => {
    const hidden = new Set(account.hiddenModels)
    const hiddenBusy = state.hiddenBusy?.key === account.key
    const modelsDisabled = signingIn || state.busyKey === account.key || hiddenBusy
    const rows: ModelTableRowData[] = (account.models ?? []).map((model) => {
      const isHidden = hidden.has(model.id)
      const label = isHidden ? t('model.unhide') : t('model.hide')
      return {
        name: model.name,
        id: model.id,
        ctx: model.contextWindow,
        out: model.maxTokens,
        input: model.input,
        reasoning: model.levels.join(' / ') || '—',
        ...(isHidden ? { badge: t('model.hidden') } : {}),
        action: (
          <Button
            size="sm"
            variant="ghost"
            disabled={modelsDisabled}
            aria-label={`${label} ${model.name}`}
            onClick={() => void store.setModelHidden(account.key, model.id, !isHidden)}
          >
            {label}
          </Button>
        ),
      }
    })
    return {
      open: expanded.has(account.key),
      onToggle: () => toggle(account.key),
      title: account.displayName,
      pills: accountPills(account, t),
      error: account.error,
      actions: (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={signingIn}
            onClick={() => void store.signIn(account.key)}
          >
            {t('account.relogin')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={signingIn || state.busyKey === account.key}
            onClick={() => void store.refreshModels(account.key)}
          >
            {t('account.refresh')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={styles.dangerGhost}
            disabled={signingIn || state.busyKey === account.key}
            onClick={() => setSignOutKey(account.key)}
          >
            {t('account.signOut')}
          </Button>
        </>
      ),
      children:
        account.models === undefined ? (
          <div className={styles.loading}>{t('account.modelsLoading')}</div>
        ) : (
          <>
            <div className={local.modelTools}>
              <span className={local.modelHint}>{t('model.hideHint')}</span>
              {account.hiddenModels.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={modelsDisabled}
                  onClick={() => void store.clearHiddenModels(account.key)}
                >
                  {t('model.showAll')}
                </Button>
              ) : null}
            </div>
            <div className={local.modelScroll}>
              <ModelTable rows={rows} />
            </div>
          </>
        ),
    }
  }
  return (
    <>
      {unavailable !== undefined ? (
        <div className={styles.error}>
          {t('runtime.unavailable')}
          {unavailable.length > 0 ? `：${unavailable}` : ''}
        </div>
      ) : null}
      {state.status === 'error' ? <div className={styles.error}>{t('runtime.unreachable')}</div> : null}
      {state.status === 'idle' || state.status === 'loading' ? (
        <div className={styles.loading}>{t('runtime.loading')}</div>
      ) : null}
      <CardList
        items={state.accounts}
        getKey={(account) => account.key}
        renderCard={rowOf}
        empty={
          state.status === 'ready' && state.accounts.length === 0 ? (
            <div className={styles.empty}>{t('account.empty')}</div>
          ) : undefined
        }
      />
      {state.error !== null ? <div className={styles.error}>{messageText(state.error, t)}</div> : null}
      {addOpen ? (
        <AddAccountDialog
          providers={state.providers}
          t={t}
          onAdd={(provider) => store.addAccount(provider)}
          onClose={() => onAddOpenChange(false)}
        />
      ) : null}
      {signOutKey !== null ? (
        <ConfirmDialog
          title={`${t('account.signOut')} · ${store.displayNameOf(signOutKey) ?? signOutKey}`}
          body={t('account.signOutConfirm')}
          confirmLabel={t('account.signOut')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          busy={state.busyKey === signOutKey}
          onCancel={() => setSignOutKey(null)}
          onConfirm={() => {
            const key = signOutKey
            setSignOutKey(null)
            void store.signOut(key)
          }}
        />
      ) : null}
      {state.attempt !== null ? (
        <SignInDialog
          attempt={state.attempt}
          provider={state.providers.find((entry) => entry.id === state.attempt?.provider)}
          name={state.attempt.name}
          t={t}
          onAnswer={(value) => void store.answer(value)}
          onDecline={() => void store.decline()}
          onCancel={() => void store.cancelSignIn()}
        />
      ) : null}
    </>
  )
}
