/**
 * 会话就地回退的纯规划层：目标解析、遮蔽范围计算与标记事件构造。
 * 类型导入之外零依赖，可脱离宿主完整单测。
 *
 * 机制（0.3.0 官方 surface 语义）：会话日志 append-only；回退 = 向活会话追加
 * 一条 `user/message` 标记事件，`surfaceOp: { op: 'replace', startSeq, endSeq }`
 * 遮蔽目标消息及其之后的全部表面节点，`sourceEventSeqs` 携带完整遮蔽清单。
 * 模型上下文与当前对话视图经宿主折叠后不再包含目标及之后的内容；标记自身会作为
 * 一条普通 user 消息留在表面尾部，因此文案只陈述对话历史被截断，不描述文件或
 * 代码回退。原始日志一个字节不动（搜索 / 导出 / 轨迹仍可见被撤回内容，属宿主设计）。
 */
import { randomUUID } from 'node:crypto'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEventInput, SessionSeq } from '@deepseek-ai/dsh-session'

/** 标记事件的生产者 source.kind：client 侧据此识别本插件的标记。 */
export const REWIND_MARKER_SOURCE = 'dsh-sessions-rewind'
/** 标记的模型可见文案：恒定且非空（严格 OpenAI 兼容网关拒收空 user 消息）；只说明
 *  对话历史被截断，不得暗示文件或代码被回退。 */
export const REWIND_MARKER_TEXT = '对话历史已截断'

/** 规划层读事件的窄结构视图：data 按 unknown 读，只取规划需要的键（recordOf 收窄）。 */
export interface RewindEventLike {
  readonly type: string
  readonly seq: SessionSeq
  readonly data: unknown
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: readonly SessionSeq[]
}

/** unknown → 记录的单点收窄；非对象（含 null）返回 undefined。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/** 本插件标记的判定：replacement-surface 的 user/message，携带生产者 kind 与非空遮蔽清单。 */
export function isRewindMarkerEvent(event: RewindEventLike): boolean {
  if (event.type !== 'user/message') return false
  const op = event.surfaceOp
  if (typeof op !== 'object' || op === null || (op as { op?: unknown }).op !== 'replace') return false
  const source = recordOf(recordOf(event.data)?.source)
  if (source?.kind !== REWIND_MARKER_SOURCE) return false
  return Array.isArray(event.sourceEventSeqs) && event.sourceEventSeqs.length > 0
}

export type RewindPlan =
  | {
      readonly ok: true
      readonly startSeq: SessionSeq
      readonly endSeq: SessionSeq
      readonly shadowedSeqs: readonly SessionSeq[]
      readonly targetText: string
    }
  | { readonly ok: false; readonly code: 'target-not-found' }

/**
 * 解析回退目标并计算遮蔽范围：目标是表面上的 append-origin user/message
 * （本插件标记不可再作为目标），遮蔽范围 = 表面上从目标 seq 到尾部的全部节点。
 */
export function planRewind(
  events: readonly RewindEventLike[],
  surfaceSeqs: readonly SessionSeq[],
  messageId: string,
): RewindPlan {
  const target = events.find((event) => {
    if (event.type !== 'user/message' || isRewindMarkerEvent(event)) return false
    if (event.surfaceOp !== 'append') return false
    return recordOf(event.data)?.id === messageId
  })
  if (target === undefined || !surfaceSeqs.includes(target.seq)) {
    return { ok: false, code: 'target-not-found' }
  }
  const shadowedSeqs = surfaceSeqs.filter((seq) => seq >= target.seq)
  if (shadowedSeqs.length === 0) return { ok: false, code: 'target-not-found' }
  return {
    ok: true,
    startSeq: target.seq,
    endSeq: shadowedSeqs[shadowedSeqs.length - 1]!,
    shadowedSeqs,
    targetText: withdrawTextOf(target.data),
  }
}

/** 目标消息的回填文本：content 里全部 text 块原样拼接（附件不参与）。 */
function withdrawTextOf(data: unknown): string {
  const content = recordOf(data)?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => recordOf(block))
    .filter((block): block is Record<string, unknown> => block !== undefined)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
}

/**
 * 由规划结果构造标记事件的 append 输入（`Session.append` 的元组形态）。
 * source.kind 携带本插件生产者标识：MessageSourceMap 可扩展，消费方对未知
 * kind 原样放行；品牌 id 与自定义 kind 均不在已知字面联合内，经 unknown 收窄。
 */
export function rewindMarkerInput(plan: Extract<RewindPlan, { ok: true }>): SessionEventInput {
  const data = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: REWIND_MARKER_TEXT }],
    source: { kind: REWIND_MARKER_SOURCE },
  } as unknown as UserMessage
  return [
    'user/message',
    data,
    {
      surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
      sourceEventSeqs: [...plan.shadowedSeqs],
    },
  ] as SessionEventInput
}
