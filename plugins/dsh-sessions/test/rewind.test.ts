/** 就地回退的纯规划层与标记构造测试：目标解析 / 遮蔽范围 / 标记形状。 */
import { describe, expect, it } from 'vitest'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import {
  isRewindMarkerEvent,
  planRewind,
  REWIND_MARKER_SOURCE,
  REWIND_MARKER_TEXT,
  rewindMarkerInput,
  type RewindEventLike,
} from '../src/rewind'

function seqOf(seq: number): SessionSeq {
  return seq as SessionSeq
}

function userMessage(seq: number, id: string, text: string, surfaceOp: unknown = 'append'): RewindEventLike {
  return {
    type: 'user/message',
    seq: seqOf(seq),
    data: { id, source: { kind: 'user' }, content: [{ type: 'text', text }] },
    surfaceOp,
  }
}

const events: RewindEventLike[] = [
  userMessage(1, 'm1', '第一条'),
  { type: 'assistant/message', seq: seqOf(2), data: { id: 'a1', content: [] }, surfaceOp: 'append' },
  userMessage(3, 'm2', '第二条'),
]

const surface = [1, 2, 3].map(seqOf)

describe('planRewind', () => {
  it('按 messageId 解析目标，遮蔽范围到表面尾部', () => {
    const plan = planRewind(events, surface, 'm2')
    expect(plan).toEqual({
      ok: true,
      startSeq: 3,
      endSeq: 3,
      shadowedSeqs: [3],
      targetText: '第二条',
    })
  })

  it('回退到更早消息时遮蔽其后全部表面节点', () => {
    const plan = planRewind(events, surface, 'm1')
    expect(plan).toMatchObject({
      ok: true,
      startSeq: 1,
      endSeq: 3,
      shadowedSeqs: [1, 2, 3],
      targetText: '第一条',
    })
  })

  it('未知 messageId 与表面外的目标都拒绝', () => {
    expect(planRewind(events, surface, 'mX')).toEqual({ ok: false, code: 'target-not-found' })
    expect(planRewind(events, [2, 3].map(seqOf), 'm1')).toEqual({ ok: false, code: 'target-not-found' })
  })

  it('回退标记不可再作为目标', () => {
    const marker: RewindEventLike = {
      type: 'user/message',
      seq: seqOf(3),
      data: {
        id: 'marker-1',
        source: { kind: REWIND_MARKER_SOURCE },
        content: [{ type: 'text', text: REWIND_MARKER_TEXT }],
      },
      surfaceOp: { op: 'replace', startSeq: seqOf(1), endSeq: seqOf(3) },
      sourceEventSeqs: [seqOf(1), seqOf(2)],
    }
    expect(isRewindMarkerEvent(marker)).toBe(true)
    expect(planRewind([...events, marker], [...surface, seqOf(4)], 'marker-1')).toEqual({
      ok: false,
      code: 'target-not-found',
    })
  })

  it('非 append 来源（如其他生产者的 replace）不作为目标', () => {
    const foreign = userMessage(4, 'm3', '外来', { op: 'replace', startSeq: 4, endSeq: 4 })
    expect(planRewind([foreign], [seqOf(4)], 'm3')).toEqual({ ok: false, code: 'target-not-found' })
  })

  it('多 text 块拼接为回填文本', () => {
    const multi: RewindEventLike = {
      ...userMessage(5, 'm5', ''),
      data: {
        id: 'm5',
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '前半' },
          { type: 'text', text: '后半' },
        ],
      },
      surfaceOp: 'append',
    }
    expect(planRewind([multi], [seqOf(5)], 'm5')).toMatchObject({ ok: true, targetText: '前半后半' })
  })
})

describe('rewindMarkerInput', () => {
  const plan = planRewind(events, surface, 'm1')
  if (!plan.ok) throw new Error('规划失败')
  const input = rewindMarkerInput(plan)

  it('是 user/message 元组，内容为固定文案「对话历史已截断」且非空', () => {
    expect(input[0]).toBe('user/message')
    const [, data, intent] = input as unknown as [
      'user/message',
      { role: string; content: { type: string; text: string }[]; source: { kind: string } },
      { surfaceOp: { op: string; startSeq: number; endSeq: number }; sourceEventSeqs: number[] },
    ]
    expect(data.role).toBe('user')
    expect(REWIND_MARKER_TEXT).toBe('对话历史已截断')
    expect(data.content).toEqual([{ type: 'text', text: REWIND_MARKER_TEXT }])
    expect(data.source.kind).toBe(REWIND_MARKER_SOURCE)
    expect(intent.surfaceOp).toEqual({ op: 'replace', startSeq: 1, endSeq: 3 })
    expect(intent.sourceEventSeqs).toEqual([1, 2, 3])
  })
})
