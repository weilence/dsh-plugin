import { ResidentNoticeToast } from '@dsh-plugins/client-ui'
import type { NoticeRelay } from '@dsh-plugins/client-ui/notice-relay'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { messageText, type NS, type PanelMessage } from './locales'

/** 注册方注入面（client/index.ts 装配，slot inject 回调提供）。 */
export interface AccountsNoticesInjected {
  relay: NoticeRelay<PanelMessage>
}

/** 完整组件 props：运行时份额 + locale 标准 seat + 注入面。 */
export type AccountsNoticesToastProps = PropsRuntime<'shell.overlay'> &
  PropsLocale<typeof NS> &
  InjectFace<AccountsNoticesInjected>

export function AccountsNoticesToast(props: AccountsNoticesToastProps) {
  return <ResidentNoticeToast relay={props.relay} text={(message) => messageText(message, props.t)} />
}
