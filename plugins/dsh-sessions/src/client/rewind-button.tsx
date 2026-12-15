/** 用户消息操作行的 ↶ 回退按钮：`conversation.chat.user-actions` 槽位条目。 */
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { NS } from './locales'
import type { RewindDialogRequest } from './requests'
import styles from './rewind.module.css'

/** 槽位注入面：框架解析的会话 id 与弹窗请求通道。 */
export interface RewindButtonInjected {
  sessionId: SessionId
  open(request: RewindDialogRequest): void
}

type RewindButtonProps = PropsRuntime<'conversation.chat.user-actions'> &
  PropsLocale<typeof NS> &
  InjectFace<RewindButtonInjected>

/** 逆时针钩箭头字形：16×16 stroke 体系，对齐官方 productIcon 的 outline 几何。 */
function RewindGlyph(): React.JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      width="16"
      height="16"
      aria-hidden
    >
      <path d="M2 8a6 6 0 1 0 6-6 6.5 6.5 0 0 0-4.49 1.83L2 5.33" vectorEffect="non-scaling-stroke" />
      <path d="M2 2v3.33h3.33" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function RewindButton(props: RewindButtonProps): React.JSX.Element {
  const { messageId, sessionId, open, t } = props
  const label = t('rewind.actionTitle')
  return (
    <Tooltip label={label} side="bottom">
      <button
        type="button"
        className={styles.action}
        aria-label={label}
        onClick={() => {
          open({ kind: 'rewind', sessionId, messageId })
        }}
      >
        <RewindGlyph />
      </button>
    </Tooltip>
  )
}
