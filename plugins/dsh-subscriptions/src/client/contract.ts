import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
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
}

/** 面板主体 props：settings.section 与 main 两张注册面都只消费词典 seat 与注入面——
 *  两张面的运行时份额组件均未消费，窄化声明让同一组件可以直接挂两张面。 */
export type AccountsSectionProps = PropsLocale<typeof NS> & InjectFace<AccountsSectionInjected>
