/** 就地回退确认弹窗：说明语义与打断后果，确认后执行并回填 composer。 */
import { useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { errMsg } from '@dsh-plugins/shared'
import sharedStyles from '@dsh-plugins/client-ui/styles'
import { rewindSessionToMessage } from './api'
import { composerText, fillComposer } from './composer'
import { messageText, type Message, type SessionsT } from './locales'
import type { RewindDialogRequest } from './requests'
import localStyles from '../client.module.css'

const styles = { ...sharedStyles, ...localStyles }

export interface RewindDialogProps {
  t: SessionsT
  target: RewindDialogRequest
  /** 成功反馈交给常驻条目的横幅（弹窗随即关闭）。 */
  onSuccess(message: Message): void
  onClose(): void
}

export function RewindDialog({ t, target, onSuccess, onClose }: RewindDialogProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Message | null>(null)
  const working = useRef(false)

  const submit = async (): Promise<void> => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setNotice(null)
    try {
      const result = await rewindSessionToMessage(target.sessionId, target.messageId)
      // 回填守卫（对齐 Claude Code）：输入框非空时不覆盖用户正在编辑的草稿。
      const filled =
        composerText(target.sessionId).trim() === '' && result.text !== ''
          ? fillComposer(result.text, target.sessionId)
          : false
      onSuccess({ key: filled ? 'rewind.done' : 'rewind.doneNoRefill' })
    } catch (error) {
      // 失败行内常驻（不随时间消失），弹窗保持打开供直接重试；重试时清空。
      setNotice({ text: errMsg(error) })
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={t('rewind.title')}
      closeLabel={t('close')}
      onClose={() => {
        if (!working.current) onClose()
      }}
      className={styles.dialog}
      footer={
        <div className={styles.footer}>
          <div className={styles.feedback} aria-live="polite">
            {notice !== null ? <p role="alert">{messageText(notice, t)}</p> : null}
            {busy ? <p role="status">{t('rewind.working')}</p> : null}
          </div>
          <div className={styles.actions}>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {t('close')}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>
              {t('rewind.confirm')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.fields}>
        <p className={styles.warning}>{t('rewind.description')}</p>
      </div>
    </Modal>
  )
}
