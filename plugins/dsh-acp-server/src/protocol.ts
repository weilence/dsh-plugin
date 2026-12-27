// 投影、停止原因与游标规则对齐 @deepseek-ai/dsh-acp@0.4.0-rc.1 的 src/content.ts、src/updates.ts、src/codec.ts 与 src/index.ts。
import { Buffer } from 'node:buffer'
import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type {
  ContentBlock as AcpContentBlock,
  SessionUpdate,
  StopReason,
  ToolCallContent,
} from '@agentclientprotocol/sdk'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'

/** 调用方可纠正的输入错误；适配器统一映射为 ACP invalidParams。 */
export class AcpInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AcpInputError'
  }
}

/** 将 ACP 提示内容收窄为本桥接支持的纯文本（resource_link 按官方 0.4.0-rc.1 约定降级为带标记文本）。 */
export function admitPromptContent(prompt: readonly AcpContentBlock[]): string {
  let text = ''
  for (const block of prompt) {
    switch (block.type) {
      case 'text':
        text += block.text
        break
      case 'resource_link':
        text += `\n[resource_link name=${JSON.stringify(block.name)} uri=${JSON.stringify(block.uri)}]\n`
        break
      case 'image':
        throw new AcpInputError('inline image prompts are not supported by this bridge')
      case 'audio':
        throw new AcpInputError('audio prompt content is not supported')
      case 'resource':
        throw new AcpInputError('embedded resource prompt content is not supported')
      default:
        throw new AcpInputError('unsupported ACP prompt content')
    }
  }
  if (text.trim().length === 0) throw new AcpInputError('empty prompt')
  return text
}

/**
 * 从已提交 assistant 事件投影标准 ACP 更新（文本与思考块；对齐官方 updates.ts 的文本路径）。
 */
export function assistantUpdates(event: SessionEvent<'assistant/message'>): SessionUpdate[] {
  const updates: SessionUpdate[] = []
  for (const block of event.data.message.content) {
    if (block.type === 'reasoning') {
      if (block.text.length > 0) {
        updates.push({
          sessionUpdate: 'agent_thought_chunk',
          messageId: event.data.message.id,
          content: { type: 'text', text: block.text },
        })
      }
      continue
    }
    if (block.type === 'text' && block.text.length > 0) {
      updates.push({
        sessionUpdate: 'agent_message_chunk',
        messageId: event.data.message.id,
        content: { type: 'text', text: block.text },
      })
    }
  }
  return updates
}

export function toolCallUpdate(event: SessionEvent<'tool/call'>): SessionUpdate {
  return {
    sessionUpdate: 'tool_call',
    toolCallId: event.data.callId,
    title: event.data.name,
    kind: 'other',
    status: 'in_progress',
    rawInput: parseToolArguments(event.data.arguments),
  }
}

export function toolResultUpdate(event: SessionEvent<'tool/result'>): SessionUpdate {
  const content: ToolCallContent[] = []
  for (const block of event.data.message.content) {
    if (block.type === 'text' && block.text.length > 0) {
      content.push({ type: 'content', content: { type: 'text', text: block.text } })
    }
  }
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: event.data.message.toolCallId,
    status: event.data.message.isError === true ? 'failed' : 'completed',
    content,
  }
}

function parseToolArguments(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

/** 对齐官方 codec.ts 的回合结束原因映射。 */
export function turnEndToStopReason(reason: TurnEndReason): StopReason {
  switch (reason.kind) {
    case 'completed':
      return 'end_turn'
    case 'max-tokens':
      return 'max_tokens'
    case 'aborted':
      return 'end_turn'
    case 'interrupted':
      return 'cancelled'
    case 'blocked':
    case 'error':
      return 'end_turn'
    default:
      return 'end_turn'
  }
}

export interface SessionListCursor {
  updatedAt: number
  sessionId: string
}

export function decodeSessionListCursor(value: string | null | undefined): SessionListCursor | undefined {
  if (value === undefined || value === null) return undefined
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new AcpInputError('session/list cursor is invalid')
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    const updatedAt: unknown = Array.isArray(decoded) ? decoded[0] : undefined
    const sessionId: unknown = Array.isArray(decoded) ? decoded[1] : undefined
    if (
      !Array.isArray(decoded) ||
      decoded.length !== 2 ||
      typeof updatedAt !== 'number' ||
      !Number.isSafeInteger(updatedAt) ||
      updatedAt < 0 ||
      typeof sessionId !== 'string' ||
      sessionId.length === 0
    )
      throw new AcpInputError('invalid cursor fields')
    const canonical = Buffer.from(JSON.stringify(decoded), 'utf8').toString('base64url')
    if (canonical !== value) throw new AcpInputError('non-canonical cursor')
    return { updatedAt, sessionId }
  } catch {
    throw new AcpInputError('session/list cursor is invalid')
  }
}

export function encodeSessionListCursor(entry: SessionListCursor): string {
  return Buffer.from(JSON.stringify([entry.updatedAt, entry.sessionId]), 'utf8').toString('base64url')
}

export function isAfterSessionListCursor(entry: SessionListCursor, cursor: SessionListCursor): boolean {
  return (
    entry.updatedAt < cursor.updatedAt ||
    (entry.updatedAt === cursor.updatedAt &&
      Buffer.compare(Buffer.from(entry.sessionId), Buffer.from(cursor.sessionId)) > 0)
  )
}

export async function sameDirectory(left: string | undefined, right: string): Promise<boolean> {
  if (left === undefined) return false
  try {
    const [realLeft, realRight] = await Promise.all([realpath(left), realpath(right)])
    return realLeft === realRight
  } catch {
    return resolve(left) === resolve(right)
  }
}

export function validateAbsoluteCwd(cwd: unknown, field = 'cwd'): asserts cwd is string {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new AcpInputError(`${field} must be an absolute path: ${String(cwd)}`)
  }
}
