import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AccountsDirectoryWire,
  AccountProviderWire,
  AccountWire,
  AuthSequencedEvent,
} from '../accounts/wire'
import { errMsg } from '@dsh-plugins/shared'
// 纯通道子路径：不拖入依赖宿主原语的视图模块（store half 的测试不换 env）
import { NoticeRelay } from '@dsh-plugins/client-ui/notice-relay'
import type { PanelMessage } from './locales'
import type { AccountsOperations } from './operations'

export interface AccountAttemptState {
  key: string
  /** 登录目标的 Provider；新建账号在记录出现前只能从这里得知来源。 */
  provider: string
  /** 登录成功后模型选择器里将显示的路由名。 */
  name: string
  events: readonly AuthSequencedEvent[]
  running: boolean
}

export interface AccountsState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Host 的账号运行时是否就绪；未就绪时 providers / accounts 为空。 */
  runtime: AccountsDirectoryWire['runtime']
  providers: readonly AccountProviderWire[]
  accounts: readonly AccountWire[]
  attempt: AccountAttemptState | null
  /** 正在执行一次性操作的账号（退出 / 刷新），避免重复提交。 */
  busyKey: string | null
  /** 正在提交隐藏模型切换的账号与模型；`model` 为 null 表示「全部显示」。 */
  hiddenBusy: { key: string; model: string | null } | null
  /** 插件文案用词典 key 表达，Host 原因用 text 原样；渲染期随宿主语言翻译。 */
  error: PanelMessage | null
}

const INITIAL: AccountsState = {
  status: 'idle',
  runtime: { ok: false, reason: '' },
  providers: [],
  accounts: [],
  attempt: null,
  busyKey: null,
  hiddenBusy: null,
  error: null,
}

/** 登录事件轮询间隔：授权需用户在浏览器完成，秒级延迟不易感知。 */
const AUTH_POLL_INTERVAL_MS = 700

/** store 消费的官方服务面：remote 事件与 cordis 生命周期订阅。 */
export type StoreContext = Pick<ClientContext, 'remote' | 'on'>

export class AccountStore {
  private readonly ctx: StoreContext
  private readonly operations: AccountsOperations
  private snapshot: AccountsState = INITIAL
  private readonly listeners = new Set<() => void>()
  /** 一次性操作反馈（登录结果 / 退出 / 刷新）：壳层常驻显示点订阅显示，onDone 清空。 */
  readonly notices = new NoticeRelay<PanelMessage>()
  private authPolling = false
  private disposed = false
  /** 串行化刷新，避免并发刷新互相覆盖。 */
  private refreshTail: Promise<void> = Promise.resolve()

  constructor(options: { ctx: StoreContext; operations: AccountsOperations }) {
    this.ctx = options.ctx
    this.operations = options.operations
  }

  getSnapshot = (): AccountsState => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(patch: Partial<AccountsState>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  start(): () => void {
    const disposers = [
      // 登录成功、令牌轮换与退出都经凭据记录事件抵达：账号集合以 Host 为准。
      this.ctx.remote.$on('credentials/record-updated', () => void this.refresh()),
      this.ctx.remote.$on('llm/adapters-updated', () => void this.refresh()),
      // 清单是异步加载的：Host 加载完成后发该事件，面板的清单来源与模型数随之刷新。
      this.ctx.remote.$on('llm/models-updated', () => void this.refresh()),
      this.ctx.on('connection/reset', () => void this.refresh()),
    ]
    void this.refresh()
    return () => {
      this.disposed = true
      for (const dispose of disposers) dispose()
      this.listeners.clear()
    }
  }

  refresh(): Promise<void> {
    const run = async () => {
      if (this.snapshot.status === 'idle') this.set({ status: 'loading' })
      try {
        await this.load()
      } catch (error) {
        this.set({ status: 'error', error: { text: errMsg(error) } })
      }
    }
    this.refreshTail = this.refreshTail.then(run, run)
    return this.refreshTail
  }

  private async load() {
    const directory = await this.operations.directory()
    const running = this.snapshot.attempt?.running === true
    const adopted = directory.attempt
    this.set({
      status: 'ready',
      // 只清掉「目录不可达」留下的错误：操作反馈（退出失败等）留到下一次操作或登录结局覆盖。
      error: this.snapshot.status === 'error' ? null : this.snapshot.error,
      runtime: directory.runtime,
      providers: directory.providers,
      accounts: directory.accounts,
      // attempt 归轮询循环所有：本地轮询仍在进行就保留；Host 报告仍有进行中的登录而
      // 本地没有（页面刷新 / 双开）时给出待重挂的尝试态，由轮询循环接管。
      attempt: running
        ? this.snapshot.attempt
        : adopted === null
          ? null
          : { key: adopted.key, provider: adopted.provider, name: adopted.name, events: [], running: true },
    })
    // 采纳 Host 报告的进行中登录时启动轮询——必须在 set 之后：循环读的是新快照。
    if (!running && adopted !== null) this.startAuthPoll()
  }

  /** 模型选择器同款路由名：Host 按界面语言取定，带标识的账号有后缀。 */
  displayNameOf(key: string): string | undefined {
    return this.snapshot.accounts.find((entry) => entry.key === key)?.displayName
  }

  /** 添加账号：Host 选定路由键并开始登录；失败返回 false（原因已写入错误区）。 */
  async addAccount(provider: string): Promise<boolean> {
    return this.begin(() => this.operations.startAccount(provider))
  }

  async signIn(key: string): Promise<boolean> {
    return this.begin(() => this.operations.signIn(key))
  }

  private async begin(start: () => Promise<unknown>): Promise<boolean> {
    this.set({ error: null })
    try {
      await start()
    } catch (error) {
      this.set({ error: { text: errMsg(error) } })
      return false
    }
    // 尝试态以 Host 目录为准：刷新后采纳进行中的登录并启动事件轮询。
    await this.refresh()
    return true
  }

  async signOut(key: string): Promise<void> {
    this.set({ busyKey: key, error: null })
    try {
      await this.operations.signOut(key)
      this.notices.emit({ key: 'notice.signedOut', params: { name: this.nameOf(key) } })
    } catch (error) {
      this.set({ error: { key: 'notice.signOutFailed', params: { detail: errMsg(error) } } })
    } finally {
      this.set({ busyKey: null })
    }
    await this.refresh()
  }

  async refreshModels(key: string): Promise<void> {
    this.set({ busyKey: key, error: null })
    try {
      await this.operations.refresh(key)
      this.notices.emit({ key: 'notice.modelsRefreshed', params: { name: this.nameOf(key) } })
    } catch (error) {
      this.set({ error: { key: 'notice.refreshFailed', params: { detail: errMsg(error) } } })
    } finally {
      this.set({ busyKey: null })
    }
    await this.refresh()
  }

  /** 立即提交该账号新的完整隐藏集合；成功后的目录由 Host 的 llm/models-updated 与随后的刷新带回。 */
  async setModelHidden(key: string, model: string, hidden: boolean): Promise<void> {
    const account = this.snapshot.accounts.find((entry) => entry.key === key)
    if (account === undefined) return
    const models = hidden
      ? account.hiddenModels.includes(model)
        ? account.hiddenModels
        : [...account.hiddenModels, model]
      : account.hiddenModels.filter((entry) => entry !== model)
    await this.writeHiddenModels(account, models, model)
  }

  async clearHiddenModels(key: string): Promise<void> {
    const account = this.snapshot.accounts.find((entry) => entry.key === key)
    if (account === undefined || account.hiddenModels.length === 0) return
    await this.writeHiddenModels(account, [], null)
  }

  private async writeHiddenModels(
    account: AccountWire,
    models: readonly string[],
    model: string | null,
  ): Promise<void> {
    this.set({ hiddenBusy: { key: account.key, model }, error: null })
    try {
      await this.operations.setHiddenModels(account.key, models, account.hiddenRevision)
    } catch (error) {
      this.set({ error: { text: errMsg(error) } })
    } finally {
      this.set({ hiddenBusy: null })
    }
    await this.refresh()
  }

  // 通知里的账号名取事件时间的目录快照（一次性反馈允许事件时间取词）。
  private nameOf(key: string): string {
    return this.displayNameOf(key) ?? key
  }

  // 轮询循环是 attempt 状态的唯一写者：新事件追加进快照，结束时清除整段过程。
  private startAuthPoll() {
    if (this.authPolling) return
    this.authPolling = true
    void (async () => {
      try {
        while (!this.disposed) {
          const attempt = this.snapshot.attempt
          if (attempt === null || !attempt.running) break
          const after = attempt.events.length === 0 ? 0 : (attempt.events.at(-1)?.seq ?? 0)
          const outcome = await this.operations.events(after).catch(() => null)
          if (this.disposed) break
          if (outcome !== null && outcome.events.length > 0) {
            this.set({ attempt: { ...attempt, events: [...attempt.events, ...outcome.events] } })
          }
          if (outcome !== null && !outcome.running) {
            await this.finishAuthAttempt()
            break
          }
          await new Promise((resolve) => setTimeout(resolve, AUTH_POLL_INTERVAL_MS))
        }
      } finally {
        this.authPolling = false
      }
    })()
  }

  private async finishAuthAttempt() {
    const attempt = this.snapshot.attempt
    if (attempt === null || !attempt.running) return
    const last = attempt.events.at(-1)
    this.set({ attempt: null })
    // 新登录的账号要等目录刷新后才有展示名：通知里的名字取刷新后的目录。
    await this.refresh()
    if (last?.kind !== 'outcome') return
    if (last.status === 'authorized') {
      this.notices.emit({ key: 'notice.signedIn', params: { name: this.nameOf(attempt.key) } })
      this.set({ error: null })
    } else if (last.status === 'failed') {
      this.set({ error: last.error === undefined ? { key: 'notice.startFailed' } : { text: last.error } })
    }
  }

  /** 应答当前登录问题；空字符串是合法应答（copilot 的企业地址问题靠空提交推进）。 */
  async answer(value: string): Promise<void> {
    try {
      await this.operations.answer({ value })
    } catch (error) {
      this.set({ error: { text: errMsg(error) } })
    }
  }

  async decline(): Promise<void> {
    try {
      await this.operations.answer({ declined: true })
    } catch (error) {
      this.set({ error: { text: errMsg(error) } })
    }
  }

  async cancelSignIn(): Promise<void> {
    try {
      await this.operations.cancel()
    } catch (error) {
      this.set({ error: { text: errMsg(error) } })
    }
  }
}
