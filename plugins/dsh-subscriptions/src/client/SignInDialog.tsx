import { useState } from 'react'
import { Button, Input, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Dialog, fieldInputCls } from '@dsh-plugins/client-ui'
import shared from '@dsh-plugins/client-ui/styles'
import type { AccountProviderWire, AuthSequencedEvent } from '../accounts/wire'
import { activePromptOf, selectValueOf } from './contract'
import type { ModelsT } from './locales'
import type { AccountAttemptState } from './store'
import local from './SignInDialog.module.css'

const styles = { ...shared }

const HINT_KEY = { openLink: 'signin.openLink', enterCode: 'signin.enterCode' } as const

function NoticeLine(props: {
  event: Extract<AuthSequencedEvent, { kind: 'notice' }>
  hideMessage: boolean
  t: ModelsT
}) {
  // Host 补的默认提示只有宿主语言：有 hint 时按词典渲染，Provider 自带的说明原样展示。
  const text = props.event.hint === undefined ? props.event.message : props.t(HINT_KEY[props.event.hint])
  return (
    <div className={styles.notice}>
      {/* 浏览器由用户点开：授权在系统浏览器完成。 */}
      {props.hideMessage ? null : <span>{text}</span>}
      {props.event.url !== undefined ? (
        <>
          {' '}
          <a href={props.event.url} target="_blank" rel="noreferrer">
            {props.event.url}
          </a>
        </>
      ) : null}
      {props.event.code !== undefined ? (
        <>
          {' '}
          <code className={styles.code}>{props.event.code}</code>
        </>
      ) : null}
    </div>
  )
}

/** 一次登录尝试的过程面：Host 下发的通知（链接 / 设备码）、待应答的问题与取消入口。 */
export function SignInDialog(props: {
  attempt: AccountAttemptState
  provider: AccountProviderWire | undefined
  name: string
  t: ModelsT
  onAnswer(value: string): void
  onDecline(): void
  onCancel(): void
}) {
  const { t } = props
  const zcode = props.provider?.kind === 'zcode'
  const [manualValue, setManualValue] = useState('')
  const [selectDraft, setSelectDraft] = useState('')
  const activePrompt = activePromptOf(props.attempt.events)
  const submit = () => {
    if (activePrompt === undefined) return
    // 空答案是合法应答：流程的问题没有「必填」标记，copilot 的「企业地址，空 = github.com」靠空提交推进。
    props.onAnswer(
      activePrompt.prompt.kind === 'select'
        ? selectValueOf(activePrompt.prompt, selectDraft)
        : manualValue.trim(),
    )
    if (activePrompt.prompt.kind !== 'select') setManualValue('')
  }
  const declineButton = (
    <Button variant="outline" onClick={props.onDecline}>
      {t('signin.decline')}
    </Button>
  )
  return (
    <Dialog
      title={t('signin.title', { name: props.name })}
      closeLabel={t('close')}
      onClose={props.onCancel}
      actions={
        <Button variant="outline" onClick={props.onCancel}>
          {t('signin.cancel')}
        </Button>
      }
    >
      <div className={styles.notice}>
        <StateDot className={styles.inlineDot} state="warning" />
        {zcode ? t('signin.zcode') : t('signin.waiting')}
      </div>
      {props.attempt.events.flatMap((event, index) =>
        event.kind === 'notice' ? [<NoticeLine key={index} event={event} hideMessage={zcode} t={t} />] : [],
      )}
      {activePrompt !== undefined ? (
        <div className={styles.section}>
          <div className={styles.sectionTitle}>{activePrompt.prompt.message}</div>
          <div className={local.promptRow}>
            {activePrompt.prompt.kind === 'select' ? (
              <select
                className={styles.select}
                value={selectValueOf(activePrompt.prompt, selectDraft)}
                onChange={(event) => setSelectDraft(event.target.value)}
              >
                {(activePrompt.prompt.options ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <div className={local.promptControl}>
                <Input
                  className={fieldInputCls()}
                  type={activePrompt.prompt.kind === 'secret' ? 'password' : 'text'}
                  value={manualValue}
                  autoComplete="off"
                  placeholder={activePrompt.prompt.placeholder}
                  onChange={(event) => setManualValue(event.target.value)}
                />
              </div>
            )}
            <Button
              variant="primary"
              disabled={
                activePrompt.prompt.kind === 'select' &&
                selectValueOf(activePrompt.prompt, selectDraft).length === 0
              }
              onClick={submit}
            >
              {t('submit')}
            </Button>
            {declineButton}
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}
