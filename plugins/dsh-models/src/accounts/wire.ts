export const ACCOUNTS_PATH = '/dsh-models/accounts'
export const USAGE_PATH = '/dsh-models/accounts/usage'

/** 账号凭据的来源：oauth = pi-ai 自带的 Provider 登录；zcode = 智谱的 ZCode 轮询登录。 */
export type AccountKind = 'oauth' | 'zcode'

export interface AccountProviderWire {
  id: string
  kind: AccountKind
  loginLabel: string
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
  /** 同一 Provider 第 2 个起账号的标识后缀；首个账号没有。 */
  label: string | undefined
  /** 路由未能注册到 ctx.llm 的原因（如路由键已被其他适配器占用）。 */
  error: string | undefined
  /** 清单尚未加载时缺省。 */
  models: readonly AccountModelWire[] | undefined
  /** 暂用 pi-ai 内置目录时带原因；正常加载没有。 */
  degraded: { code: ListingDegradedCode; detail: string | undefined } | undefined
  profile: { name: string } | undefined
}

export interface AccountsDirectoryWire {
  runtime: { ok: true } | { ok: false; reason: string }
  providers: AccountProviderWire[]
  accounts: AccountWire[]
  /** 本插件发起、仍在进行的登录；页面刷新后据此重挂事件流。 */
  attempt: { key: string; provider: string } | null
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
