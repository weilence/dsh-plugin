/**
 * 会话就地回退的执行层：取消运行回合 → 等待静默 → 规划 → 追加标记。
 * 全程走官方 Session API（活会话合法追加），零磁盘写——与迁移 / 预设的
 * 磁盘手术域正交：迁移要求未加载（assertNotLoaded），回退要求已加载，天然互斥。
 */
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { HttpError } from '@dsh-plugins/shared/http'
import { planRewind, rewindMarkerInput, type RewindEventLike } from './rewind'
import type { RewindResult } from './shared'

/** 回退目标会话的窄结构视图（宿主 Session 可结构化满足）。 */
export interface RewindSessionLike {
  readonly surface: { readonly nodes: readonly SessionSeq[] }
  snapshotEvents(): readonly RewindEventLike[]
  append(inputs: readonly unknown[]): readonly unknown[]
}
/** 运行时 Agent 的窄结构视图（`agent.cancel({ kind: 'user' })` 与用户的停止同路）。 */
export interface RewindAgentLike {
  readonly status?: unknown
  cancel(cause: { readonly kind: 'user' }): void
  whenIdle(): Promise<void>
}
export interface RewindDeps {
  sessions: { get(sessionId: string): RewindSessionLike | undefined }
  agents?: { get(sessionId: string): RewindAgentLike | undefined }
}

/** 取消运行回合后等待静默的上限；超时视为环境不安全，拒绝追加。 */
export const REWIND_QUIESCE_TIMEOUT_MS = 15_000

export async function rewindSession(
  deps: RewindDeps,
  sessionId: string,
  messageId: string,
  quiesceTimeoutMs = REWIND_QUIESCE_TIMEOUT_MS,
): Promise<RewindResult> {
  const session = deps.sessions.get(sessionId)
  if (session === undefined) {
    throw new HttpError(409, '会话未在宿主中加载：就地回退只支持已打开的会话')
  }
  const agent = deps.agents?.get(sessionId)
  if (agent !== undefined && agent.status === 'running') {
    agent.cancel({ kind: 'user' })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        agent.whenIdle(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new HttpError(503, '回合静默超时：运行中的回合尚未结束，请稍后重试')),
            quiesceTimeoutMs,
          )
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  // 静默之后重取事件与表面再规划：回合取消可能仍追加了收尾事件（turn/end 等）。
  const plan = planRewind(session.snapshotEvents(), session.surface.nodes, messageId)
  if (!plan.ok) {
    throw new HttpError(404, '未找到可回退的目标消息：它必须在当前对话面上，且不是回退标记')
  }
  session.append([rewindMarkerInput(plan)])
  return { ok: true, text: plan.targetText }
}
