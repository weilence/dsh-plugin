import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { AuthPromptWire, AuthSequencedEvent } from '../accounts/wire'
import type { AccountStore } from './store'
import type { NS } from './locales'

/** 未应答的问题 = 最后一条 prompt 之后没有同 id 的 answered / withdrawn。 */
export function activePromptOf(events: readonly AuthSequencedEvent[]) {
  let active: (AuthSequencedEvent & { kind: 'prompt' }) | undefined
  const retired = new Set<number>()
  for (const event of events) {
    if (event.kind === 'prompt') active = event
    else if (event.kind === 'answered' || event.kind === 'withdrawn') retired.add(event.promptId)
  }
  return active !== undefined && !retired.has(active.promptId) ? active : undefined
}

/** 选择题草稿回退到首项：授权流程的问题总有推荐项，避免空选阻塞提交。 */
export function selectValueOf(prompt: AuthPromptWire, draft: string): string {
  const options = prompt.options ?? []
  if (options.some((option) => option.id === draft)) return draft
  return options[0]?.id ?? ''
}

/** 注册方注入面（client/index.ts 装配，slot inject 回调提供）。 */
export interface AccountsSectionInjected {
  store: AccountStore
  /** 展示语言在渲染期读取：账号名按宿主语言取。 */
  locale: LocaleRuntime
}

/** 完整组件 props：运行时份额 + locale 标准 seat + 注入面。 */
export type AccountsSectionProps = PropsRuntime<'settings.section'> &
  PropsLocale<typeof NS> &
  InjectFace<AccountsSectionInjected>
