import { useId, useState } from 'react'
import {
  Button,
  IconCheckOutlineRegular,
  IconCopyOutlineRegular,
  IconGlobeOutlineRegular,
  IconLinkOutlineRegular,
  IconRightUpOutlineRegular,
  IconShieldOutlineRegular,
  Input,
  StateDot,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Dialog, MenuSelect, fieldInputCls } from '@dsh-plugins/client-ui'
import type { AccountProviderWire, AuthPromptWire, AuthSequencedEvent } from '../accounts/wire'
import { activePromptOf, selectValueOf } from './contract'
import type { ModelsT } from './locales'
import type { AccountAttemptState } from './store'
import local from './SignInDialog.module.css'

type NoticeEvent = Extract<AuthSequencedEvent, { kind: 'notice' }>
type PromptCopy = { variant: 'raw' | 'callback' | 'code'; title: string; hint?: string }

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function latestActionIndex(events: readonly AuthSequencedEvent[]): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.kind === 'notice' && (event.url !== undefined || event.code !== undefined)) return index
  }
  return -1
}

/** 回调地址与授权码的输入提示跟随宿主语言，其余 Provider 问题原样呈现。 */
function promptCopyOf(prompt: AuthPromptWire | undefined, t: ModelsT): PromptCopy | undefined {
  if (prompt === undefined) return undefined
  if (prompt.kind === 'text') {
    const placeholder = prompt.placeholder ?? ''
    if (/^https?:\/\//i.test(placeholder)) {
      return { variant: 'callback', title: t('signin.callbackTitle'), hint: t('signin.callbackHint') }
    }
    if (placeholder.includes('#') || /(?:^|[^a-z])code(?:[^a-z]|$)/i.test(placeholder)) {
      return { variant: 'code', title: t('signin.codeTitle'), hint: t('signin.codeHint') }
    }
  }
  return { variant: 'raw', title: prompt.message }
}

function CopyButton(props: { value: string; label: string; copiedLabel: string; className?: string }) {
  const { copied, onCopy } = useClipboardCopy(props.value)
  return (
    <Button
      variant="outline"
      icon={copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />}
      className={props.className}
      onClick={onCopy}
    >
      {copied ? props.copiedLabel : props.label}
    </Button>
  )
}

function OpenLink(props: { href: string; label: string }) {
  return (
    <a className={local.openLink} href={props.href} target="_blank" rel="noreferrer">
      <span>{props.label}</span>
      <IconRightUpOutlineRegular size={15} aria-hidden="true" />
    </a>
  )
}

function NoticeCard(props: { notice: NoticeEvent; description: string; t: ModelsT }) {
  const { notice, t } = props
  const deviceCode = notice.code !== undefined
  const title = deviceCode ? t('signin.deviceTitle') : t('signin.browserTitle')
  return (
    <section className={local.card} aria-label={title}>
      <div className={local.cardHead}>
        <span className={local.cardIcon} aria-hidden="true">
          {deviceCode ? <IconShieldOutlineRegular size={18} /> : <IconGlobeOutlineRegular size={18} />}
        </span>
        <div className={local.cardText}>
          <h3 className={local.cardTitle}>{title}</h3>
          <p className={local.cardDesc}>{props.description}</p>
        </div>
      </div>
      {deviceCode ? (
        <div className={local.codeRow}>
          <code className={local.deviceCode}>{notice.code}</code>
          <CopyButton
            value={notice.code ?? ''}
            label={t('signin.copyCode')}
            copiedLabel={t('signin.copied')}
            className={local.copyButton}
          />
        </div>
      ) : null}
      {notice.url === undefined ? null : (
        <>
          <div className={local.linkMeta}>
            <IconLinkOutlineRegular size={14} aria-hidden="true" />
            <span className={local.linkHost}>{hostOf(notice.url)}</span>
          </div>
          <div className={local.actionRow}>
            <OpenLink href={notice.url} label={deviceCode ? t('signin.openVerify') : t('signin.openPage')} />
            <CopyButton
              value={notice.url}
              label={t('signin.copyLink')}
              copiedLabel={t('signin.copied')}
              className={local.copyButton}
            />
          </div>
        </>
      )}
    </section>
  )
}

/** 一次登录尝试的过程面：按等待 / 授权 / 输入三段组织，长链接只显示主机名并提供打开与复制。 */
export function SignInDialog(props: {
  attempt: AccountAttemptState
  provider: AccountProviderWire | undefined
  name: string
  t: ModelsT
  onAnswer(value: string): void
  onDecline(): void
  onCancel(): void
}) {
  const { t, attempt } = props
  const promptId = useId()
  const [manualValue, setManualValue] = useState('')
  const [selectDraft, setSelectDraft] = useState('')
  const zcode = props.provider?.kind === 'zcode'
  const activePrompt = activePromptOf(attempt.events)
  const promptCopy = promptCopyOf(activePrompt?.prompt, t)
  const actionIndex = latestActionIndex(attempt.events)
  const actionNotice = actionIndex >= 0 ? (attempt.events[actionIndex] as NoticeEvent) : undefined
  const finishing =
    activePrompt === undefined &&
    actionNotice !== undefined &&
    attempt.events
      .slice(actionIndex + 1)
      .some(
        (event) =>
          event.kind === 'answered' ||
          (event.kind === 'notice' && event.url === undefined && event.code === undefined),
      )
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
  const status = finishing
    ? { title: t('signin.finishing'), hint: t('signin.finishingHint') }
    : activePrompt !== undefined
      ? {
          title: activePrompt.prompt.kind === 'select' ? t('signin.choosing') : t('signin.waitingInput'),
          hint: t('signin.promptHint'),
        }
      : { title: t('signin.waiting'), hint: t('signin.waitingHint') }
  const noticeDescription =
    actionNotice?.code !== undefined
      ? t('signin.deviceDesc')
      : zcode
        ? t('signin.zcode')
        : promptCopy?.variant === 'callback'
          ? t('signin.browserDescCallback')
          : promptCopy?.variant === 'code'
            ? t('signin.browserDescCode')
            : t('signin.browserDesc')
  return (
    <Dialog
      size="md"
      title={t('signin.title', { name: props.name })}
      closeLabel={t('close')}
      onClose={props.onCancel}
      actions={
        <Button variant="outline" onClick={props.onCancel}>
          {t('signin.cancel')}
        </Button>
      }
    >
      <div className={local.layout}>
        <div className={local.status} role="status" aria-live="polite">
          <StateDot className={local.statusDot} state="warning" />
          <div className={local.statusText}>
            <p className={local.statusTitle}>{status.title}</p>
            <p className={local.statusHint}>{status.hint}</p>
          </div>
        </div>
        {finishing || actionNotice === undefined ? null : (
          <NoticeCard notice={actionNotice} description={noticeDescription} t={t} />
        )}
        {activePrompt === undefined || promptCopy === undefined ? null : (
          <section className={local.card} aria-label={promptCopy.title}>
            <div className={local.promptText}>
              {activePrompt.prompt.kind === 'select' ? (
                <h3 className={local.cardTitle}>{promptCopy.title}</h3>
              ) : (
                <label className={local.cardTitle} htmlFor={promptId}>
                  {promptCopy.title}
                </label>
              )}
              {promptCopy.hint === undefined ? null : <p className={local.cardDesc}>{promptCopy.hint}</p>}
            </div>
            {activePrompt.prompt.kind === 'select' ? (
              <MenuSelect
                rootClassName={local.promptControl}
                className={local.selectButton}
                label={promptCopy.title}
                value={selectValueOf(activePrompt.prompt, selectDraft)}
                options={(activePrompt.prompt.options ?? []).map((option) => ({
                  value: option.id,
                  label: option.label,
                }))}
                onChange={setSelectDraft}
              />
            ) : (
              <div className={local.promptControl}>
                <Input
                  id={promptId}
                  className={fieldInputCls()}
                  type={activePrompt.prompt.kind === 'secret' ? 'password' : 'text'}
                  value={manualValue}
                  autoComplete="off"
                  placeholder={activePrompt.prompt.placeholder}
                  icon={
                    promptCopy.variant === 'callback' ? (
                      <IconLinkOutlineRegular size={16} aria-hidden="true" />
                    ) : undefined
                  }
                  onChange={(event) => setManualValue(event.target.value)}
                />
              </div>
            )}
            <div className={local.promptActions}>
              <Button variant="outline" onClick={props.onDecline}>
                {t('signin.decline')}
              </Button>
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
            </div>
          </section>
        )}
      </div>
    </Dialog>
  )
}
