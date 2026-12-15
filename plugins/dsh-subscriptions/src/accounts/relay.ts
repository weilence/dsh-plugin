import { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization'
import type {
  AuthorizationInteraction,
  AuthorizationNotice,
  AuthorizationPrompt,
} from '@deepseek-ai/dsh-authorization'
import type { AuthEventWire, AuthPromptWire, AuthSequencedEvent, NoticeHint } from './wire'

function toPromptWire(prompt: AuthorizationPrompt): AuthPromptWire {
  const base: AuthPromptWire = { kind: prompt.kind, message: prompt.message }
  if (prompt.kind !== 'select' && prompt.placeholder !== undefined) base.placeholder = prompt.placeholder
  if (prompt.kind === 'select')
    base.options = prompt.options.map((option) => ({ id: option.id, label: option.label }))
  return base
}

/**
 * 一次登录尝试的中继：flow 侧的 notify/prompt 进事件缓冲（seq 跨尝试单调递增，页面
 * 刷新后 after=0 全量重放），面板侧的应答经 answer/decline 回到挂起的 prompt promise。
 * decline 必须用官方 AuthorizationDeclinedError——seam 靠这个类把「人拒绝」结算成
 * cancelled 而非 failed。
 */
export class AuthAttemptRelay implements AuthorizationInteraction {
  private seq = 0
  private readonly buffer: AuthSequencedEvent[] = []
  private pending:
    { promptId: number; resolve(value: string): void; reject(error: Error): void; off(): void } | undefined
  private settled = false

  get running(): boolean {
    return !this.settled
  }

  private push(event: AuthEventWire) {
    this.seq += 1
    this.buffer.push({ ...event, seq: this.seq })
  }

  notify(notice: AuthorizationNotice & { hint?: NoticeHint }): void {
    this.push({
      kind: 'notice',
      message: notice.message,
      ...(notice.url === undefined ? {} : { url: notice.url }),
      ...(notice.code === undefined ? {} : { code: notice.code }),
      ...(notice.hint === undefined ? {} : { hint: notice.hint }),
    })
  }

  prompt(prompt: AuthorizationPrompt): Promise<string> {
    this.seq += 1
    const promptId = this.seq
    this.buffer.push({ kind: 'prompt', promptId, prompt: toPromptWire(prompt), seq: this.seq })
    return new Promise<string>((resolve, reject) => {
      // 流程用 prompt 自带 signal 撤回问题时（浏览器回调先到，输入框作废），必须以
      // 非 Declined 错误拒绝——否则后续真实失败会被误读成人的拒绝。
      const onAbort = () => {
        if (this.pending !== entry) return
        this.pending = undefined
        this.push({ kind: 'withdrawn', promptId })
        reject(new Error('登录问题已被流程撤回'))
      }
      const entry = {
        promptId,
        resolve,
        reject,
        off: () => prompt.signal?.removeEventListener('abort', onAbort),
      }
      prompt.signal?.addEventListener('abort', onAbort, { once: true })
      this.pending = entry
    })
  }

  /** 应答挂起的问题；没有挂起的问题时返回 false（调用方给显式 409）。 */
  answer(value: string): boolean {
    return this.finishPending('answered', (pending) => pending.resolve(value))
  }

  decline(): boolean {
    return this.finishPending('answered', (pending) => pending.reject(new AuthorizationDeclinedError()))
  }

  private finishPending(
    kind: 'answered' | 'withdrawn',
    settle: (pending: NonNullable<AuthAttemptRelay['pending']>) => void,
  ): boolean {
    const pending = this.pending
    if (pending === undefined) return false
    this.pending = undefined
    pending.off()
    this.push({ kind, promptId: pending.promptId })
    settle(pending)
    return true
  }

  /** begin 结束（成功 / 取消 / 失败）后的清理：挂起问题按撤回记录、写 outcome 事件。 */
  settle(status: 'authorized' | 'cancelled' | 'failed', error?: string) {
    if (this.settled) return
    this.settled = true
    this.finishPending('withdrawn', (pending) => pending.reject(new Error('登录已结束')))
    this.push({ kind: 'outcome', status, ...(error === undefined ? {} : { error }) })
  }

  eventsAfter(after: number): { events: readonly AuthSequencedEvent[]; running: boolean } {
    return { events: this.buffer.filter((event) => event.seq > after), running: this.running }
  }
}
