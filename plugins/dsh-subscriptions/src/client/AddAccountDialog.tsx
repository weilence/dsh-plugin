import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Dialog, SelectField } from '@dsh-plugins/client-ui'
import shared from '@dsh-plugins/client-ui/styles'
import type { AccountProviderWire } from '../accounts/wire'
import type { ModelsT } from './locales'

const styles = { ...shared }

/** 添加账号：只选 Provider，提交即由 Host 选定路由键并开始登录；账号靠登录身份区分，不需要起名。 */
export function AddAccountDialog(props: {
  providers: readonly AccountProviderWire[]
  t: ModelsT
  onAdd(provider: string): Promise<boolean>
  onClose(): void
}) {
  const { t } = props
  const [provider, setProvider] = useState(props.providers[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const close = () => {
    if (!busy) props.onClose()
  }
  const submit = async () => {
    if (provider.length === 0) return
    setBusy(true)
    try {
      if (await props.onAdd(provider)) props.onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={t('add.title')}
      closeLabel={t('close')}
      onClose={close}
      actions={
        <>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={busy || provider.length === 0} onClick={() => void submit()}>
            {t('add.submit')}
          </Button>
        </>
      }
    >
      <SelectField
        label={t('add.provider')}
        value={provider}
        options={props.providers.map((entry) => ({ value: entry.id, label: entry.name }))}
        disabled={busy}
        onChange={setProvider}
      />
      <div className={styles.notice}>
        {props.providers.find((entry) => entry.id === provider)?.kind === 'zcode'
          ? t('add.note.zcode')
          : t('add.note.oauth')}
      </div>
    </Dialog>
  )
}
