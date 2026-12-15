/** 用户消息操作行的 ↶ 回退按钮：`conversation.chat.user-actions` 槽位条目。 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { NS, type SessionsT } from './locales'
import type { RewindDialogRequest } from './requests'

/** 槽位注入面：框架解析的会话 id 与弹窗请求通道。 */
export interface RewindButtonInjected {
  sessionId: SessionId
  open(request: RewindDialogRequest): void
}

type RewindButtonProps = PropsLocale<typeof NS> & InjectFace<RewindButtonInjected>

export function RewindButton(
  props: RewindButtonProps & { readonly messageId: MessageId } & { readonly t: SessionsT },
): React.JSX.Element {
  const { messageId, sessionId, open, t } = props
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="outline"
      disabled={busy}
      title={t('rewind.actionTitle')}
      aria-label={t('rewind.actionTitle')}
      onClick={() => {
        setBusy(true)
        try {
          open({ kind: 'rewind', sessionId, messageId })
        } finally {
          setBusy(false)
        }
      }}
    >
      ↶
    </Button>
  )
}
