export const ACCOUNTS_PATH = '/dsh-subscriptions/accounts'
export const USAGE_PATH = '/dsh-subscriptions/accounts/usage'
/** 界面语言上报改的是模型选择器里的路由名，不只服务账号目录，所以不挂在 ACCOUNTS_PATH 下。 */
export const LOCALE_PATH = '/dsh-subscriptions/locale'

/** 账号凭据的来源：oauth = pi-ai 自带的 Provider 登录；zcode = 智谱的 ZCode 轮询登录；opencode = OpenCode Console 的设备授权。 */
export type AccountKind = 'oauth' | 'zcode' | 'opencode'

export interface AccountProviderWire {
  id: string
  kind: AccountKind
  /** 界面语言下的 Provider 名。 */
  name: string
  /** 是否有可查询的用量适配器。 */
  usage: boolean
  /** 没有额度接口时只提供官方用量页入口的 Provider；客户端不显示猜测数字。 */
  usagePage?: string
}

/** models.dev 给不出清单、暂用 pi-ai 内置目录的原因：目录未就绪 / 未收录该 Provider，或没有可选的对话模型。 */
export type ListingDegradedCode = 'catalog_unavailable' | 'catalog_empty'

export interface AccountModelWire {
  id: string
  name: string
  contextWindow: number
  maxTokens: number
  input: readonly string[]
  /** 可选推理档位（pi-ai 的由低到高顺序）；不推理的模型为空。 */
  levels: readonly string[]
}

export interface AccountWire {
  key: string
  provider: string
  /** 模型选择器里的路由名：Provider 名，多账号时带后缀。 */
  displayName: string
  /** 路由名括号里的后缀：有用户名用用户名，否则用路由键去掉 Provider 前缀的部分；没有则为空。 */
  suffix: string | undefined
  /** 路由未能注册到 ctx.llm 的原因（如路由键已被其他适配器占用）。 */
  error: string | undefined
  /** 清单尚未加载时缺省。 */
  models: readonly AccountModelWire[] | undefined
  /** 暂用 pi-ai 内置目录时带原因；正常加载没有。 */
  degraded: { code: ListingDegradedCode; detail: string | undefined } | undefined
  /** 当前清单内的有效隐藏模型 id；清单外的持久化偏好不下发，降级兜底清单期间不清理。 */
  hiddenModels: readonly string[]
  /** 持久化隐藏偏好的修订号；写入时须带回读取时的修订号。 */
  hiddenRevision: number
}

export interface AccountsDirectoryWire {
  runtime: { ok: true } | { ok: false; reason: string }
  providers: AccountProviderWire[]
  accounts: AccountWire[]
  /** 本插件发起、仍在进行的登录；页面刷新后据此重挂事件流。name 为登录成功后将用的路由名。 */
  attempt: { key: string; provider: string; name: string } | null
}

export interface AuthPromptWire {
  kind: 'text' | 'secret' | 'select'
  message: string
  placeholder?: string
  options?: readonly { id: string; label: string }[]
}

/** Host 写不出可翻译文案的提示：client 按 hint 取词典，message 只供官方授权面展示。 */
export type NoticeHint = 'openLink' | 'enterCode'

export type AuthEventWire =
  | { kind: 'notice'; message: string; url?: string; code?: string; hint?: NoticeHint }
  | { kind: 'prompt'; promptId: number; prompt: AuthPromptWire }
  | { kind: 'answered'; promptId: number }
  | { kind: 'withdrawn'; promptId: number }
  | { kind: 'outcome'; status: 'authorized' | 'cancelled' | 'failed'; error?: string }

export type AuthSequencedEvent = AuthEventWire & { seq: number }
