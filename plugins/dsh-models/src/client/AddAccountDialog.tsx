import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Dialog, SelectField, TextField } from '@dsh-plugins/client-ui'
import shared from '@dsh-plugins/client-ui/styles'
import { isAccountLabel } from '../accounts/keys'
import type { AccountProviderWire } from '../accounts/wire'
import { providerName } from './locales'
import type { ModelsT } from './locales'

const styles = { ...shared }

/** 添加账号：选 Provider、可选账号标识，提交即由 Host 选定路由键并开始登录。 */
export function AddAccountDialog(props: {
  providers: readonly AccountProviderWire[]
  active: string
  t: ModelsT
  onAdd(provider: string, label: string | undefined): Promise<boolean>
  onClose(): void
}) {
  const { t } = props
  const [provider, setProvider] = useState(props.providers[0]?.id ?? '')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const trimmed = label.trim()
  const invalid = trimmed.length > 0 && !isAccountLabel(trimmed)
  const close = () => {
    if (!busy) props.onClose()
  }
  const submit = async () => {
    if (provider.length === 0 || invalid) return
    setBusy(true)
    try {
      if (await props.onAdd(provider, trimmed.length === 0 ? undefined : trimmed)) props.onClose()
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
          <Button
            variant="primary"
            disabled={busy || provider.length === 0 || invalid}
            onClick={() => void submit()}
          >
            {t('add.submit')}
          </Button>
        </>
      }
    >
      <SelectField
        label={t('add.provider')}
        value={provider}
        options={props.providers.map((entry) => ({
          value: entry.id,
          label: providerName(entry.id, entry.loginLabel, props.active),
        }))}
        disabled={busy}
        onChange={setProvider}
      />
      <TextField
        label={t('add.label')}
        value={label}
        onChange={setLabel}
        placeholder="work"
        autoComplete="off"
        disabled={busy}
        hint={t('add.labelHint')}
        error={invalid ? t('add.labelInvalid') : undefined}
      />
      <div className={styles.notice}>
        {props.providers.find((entry) => entry.id === provider)?.kind === 'zcode'
          ? t('add.note.zcode')
          : t('add.note.oauth')}
      </div>
    </Dialog>
  )
}
