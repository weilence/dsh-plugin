import { useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { CardList, ConfirmDialog, ModelTable, Panel } from '@dsh-plugins/client-ui'
import type { ExpandableCardProps, ModelTableRowData, PillData } from '@dsh-plugins/client-ui'
import shared from '@dsh-plugins/client-ui/styles'
import type { AccountWire, ListingDegradedCode } from '../accounts/wire'
import { AddAccountDialog } from './AddAccountDialog'
import type { AccountsSectionProps } from './contract'
import { messageText, providerName } from './locales'
import type { ModelsKey, ModelsT } from './locales'
import { SignInDialog } from './SignInDialog'
import local from './AccountsSection.module.css'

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
  return pills
}

function tableRowsOf(account: AccountWire): ModelTableRowData[] {
  return (account.models ?? []).map((model) => ({
    name: model.name,
    id: model.id,
    ctx: model.contextWindow,
    out: model.maxTokens,
    input: model.input,
    reasoning: model.levels.join(' / ') || '—',
  }))
}

export function AccountsSection(props: AccountsSectionProps) {
  const { t, store, locale } = props
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [addOpen, setAddOpen] = useState(false)
  const [signOutKey, setSignOutKey] = useState<string | null>(null)
  // 展开状态按账号键记在面板里：目录刷新重建行时保持不动，账号退出后随之失效。
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const active = locale.getLocale().active
  // 同一时刻只驱动一个登录尝试：进行中时其余账号的登录类操作禁用。
  const signingIn = state.attempt?.running === true
  const unavailable = state.runtime.ok === false ? state.runtime.reason : undefined
  const rowOf = (account: AccountWire): ExpandableCardProps => ({
    open: expanded.has(account.key),
    onToggle: () => toggle(account.key),
    title: store.displayNameOf(account.key, active) ?? account.key,
    meta: account.profile === undefined ? undefined : t('account.signedInAs', { name: account.profile.name }),
    pills: accountPills(account, t),
    error: account.error,
    actions: (
      <>
        <Button size="sm" variant="ghost" disabled={signingIn} onClick={() => void store.signIn(account.key)}>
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
        <div className={local.modelScroll}>
          <ModelTable rows={tableRowsOf(account)} />
        </div>
      ),
  })
  return (
    <Panel
      title={t('section.label')}
      subtitle={t('section.subtitle')}
      headerExtra={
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
          active={active}
          t={t}
          onAdd={(provider, label) => store.addAccount(provider, label)}
          onClose={() => setAddOpen(false)}
        />
      ) : null}
      {signOutKey !== null ? (
        <ConfirmDialog
          title={`${t('account.signOut')} · ${store.displayNameOf(signOutKey, active) ?? signOutKey}`}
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
          name={
            store.displayNameOf(state.attempt.key, active) ??
            providerName(
              state.attempt.provider,
              state.providers.find((entry) => entry.id === state.attempt?.provider)?.loginLabel ??
                state.attempt.provider,
              active,
            )
          }
          t={t}
          onAnswer={(value) => void store.answer(value)}
          onDecline={() => void store.decline()}
          onCancel={() => void store.cancelSignIn()}
        />
      ) : null}
    </Panel>
  )
}
