import type { AuthEvent, AuthPrompt } from '@earendil-works/pi-ai'
import type {
  AuthorizationNotice,
  AuthorizationPrompt,
  AuthorizationSession,
} from '@deepseek-ai/dsh-authorization'
import type { NoticeHint } from './wire'

type PiAiNotice = AuthorizationNotice & { hint?: NoticeHint }

/** 把 pi-ai 登录事件改写为 authorization seam 的中性通知；Host 补的默认提示带 hint，由 client 按词典渲染。 */
export function notifyPiAiEvent(event: AuthEvent, session: Pick<AuthorizationSession, 'notify'>): void {
  const notice: PiAiNotice = (() => {
    switch (event.type) {
      case 'info': {
        const link = event.links?.[0]
        return { message: event.message, ...(link === undefined ? {} : { url: link.url }) }
      }
      case 'auth_url':
        return event.instructions === undefined
          ? { message: '打开此页面完成登录', url: event.url, hint: 'openLink' }
          : { message: event.instructions, url: event.url }
      case 'device_code':
        return {
          message: '在验证页面输入此设备码完成登录',
          url: event.verificationUri,
          code: event.userCode,
          hint: 'enterCode',
        }
      case 'progress':
        return { message: event.message }
    }
  })()
  session.notify(notice)
}

/** manual_code 等问题原样转交；prompt 自带的 signal 必须带过去，它是流程撤回竞态里败方问题的唯一途径。 */
export function restatePiAiPrompt(prompt: AuthPrompt): AuthorizationPrompt {
  const signal = prompt.signal === undefined ? {} : { signal: prompt.signal }
  switch (prompt.type) {
    case 'select':
      return { ...signal, kind: 'select', message: prompt.message, options: prompt.options }
    case 'secret':
      return {
        ...signal,
        kind: 'secret',
        message: prompt.message,
        ...(prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder }),
      }
    default:
      return {
        ...signal,
        kind: 'text',
        message: prompt.message,
        ...(prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder }),
      }
  }
}
