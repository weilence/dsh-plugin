/** 就地回退执行层测试：取消 / 静默 / 追加的时序与守卫。 */
import { describe, expect, it } from 'vitest'
import { HttpError } from '@dsh-plugins/shared/http'
import { rewindSession, REWIND_QUIESCE_TIMEOUT_MS, type RewindDeps } from '../src/rewind-engine'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { RewindEventLike } from '../src/rewind'

function sessionOf(
  events: RewindEventLike[],
  appendRecorder: string[],
): {
  surface: { nodes: SessionSeq[] }
  snapshotEvents(): readonly RewindEventLike[]
  append(inputs: readonly unknown[]): readonly unknown[]
} {
  return {
    surface: { nodes: events.map((event) => seqOf(event.seq)) },
    snapshotEvents: () => events,
    append: (inputs) => {
      appendRecorder.push(...inputs.map((input) => JSON.stringify(input)))
      return inputs
    },
  }
}

function seqOf(seq: number): SessionSeq {
  return seq as SessionSeq
}

function message(seq: number, id: string): RewindEventLike {
  return {
    type: 'user/message',
    seq: seqOf(seq),
    data: { id, source: { kind: 'user' }, content: [{ type: 'text', text: `文本${seq}` }] },
    surfaceOp: 'append',
  }
}

describe('rewindSession', () => {
  it('会话未在宿主中加载时 409 拒绝', async () => {
    const deps: RewindDeps = { sessions: { get: () => undefined } }
    await expect(rewindSession(deps, 's1', 'm1')).rejects.toMatchObject({ status: 409 })
  })

  it('空闲会话直接追加标记，目标文本随结果返回', async () => {
    const appended: string[] = []
    const deps: RewindDeps = {
      sessions: { get: () => sessionOf([message(1, 'm1'), message(2, 'm2')], appended) },
    }
    const result = await rewindSession(deps, 's1', 'm1')
    expect(result).toEqual({ ok: true, text: '文本1' })
    expect(appended).toHaveLength(1)
    const marker = JSON.parse(appended[0]!) as {
      '0': string
      '2': { surfaceOp: { op: string; startSeq: number; endSeq: number }; sourceEventSeqs: number[] }
    }
    expect(marker[0]).toBe('user/message')
    expect(marker[2].surfaceOp).toEqual({ op: 'replace', startSeq: 1, endSeq: 2 })
    expect(marker[2].sourceEventSeqs).toEqual([1, 2])
  })

  it('运行中的回合先取消再等静默，之后才追加', async () => {
    const order: string[] = []
    const appended: string[] = []
    const agent = {
      status: 'running' as const,
      cancel: (cause: { kind: string }) => order.push(`cancel:${cause.kind}`),
      whenIdle: () => {
        order.push('whenIdle')
        return Promise.resolve()
      },
    }
    const deps: RewindDeps = {
      sessions: { get: () => sessionOf([message(1, 'm1')], appended) },
      agents: { get: () => agent },
    }
    const result = await rewindSession(deps, 's1', 'm1')
    expect(result.ok).toBe(true)
    expect(order).toEqual(['cancel:user', 'whenIdle'])
    expect(appended).toHaveLength(1)
  })

  it('空闲 Agent 不触发取消', async () => {
    let cancelled = 0
    const deps: RewindDeps = {
      sessions: { get: () => sessionOf([message(1, 'm1')], []) },
      agents: {
        get: () => ({
          status: 'idle' as const,
          cancel: () => {
            cancelled += 1
          },
          whenIdle: () => Promise.resolve(),
        }),
      },
    }
    await rewindSession(deps, 's1', 'm1')
    expect(cancelled).toBe(0)
  })

  it('静默超时 503 且不追加', async () => {
    const appended: string[] = []
    const deps: RewindDeps = {
      sessions: { get: () => sessionOf([message(1, 'm1')], appended) },
      agents: {
        get: () => ({
          status: 'running' as const,
          cancel: () => {},
          whenIdle: () => new Promise<void>(() => {}),
        }),
      },
    }
    await expect(rewindSession(deps, 's1', 'm1', 10)).rejects.toMatchObject({ status: 503 })
    expect(appended).toHaveLength(0)
  })

  it('默认静默上限为 15 秒量级常量', () => {
    expect(REWIND_QUIESCE_TIMEOUT_MS).toBe(15_000)
  })

  it('目标不可回退时 404 且不追加', async () => {
    const appended: string[] = []
    const deps: RewindDeps = {
      sessions: { get: () => sessionOf([message(1, 'm1')], appended) },
    }
    await expect(rewindSession(deps, 's1', 'mX')).rejects.toMatchObject({ status: 404 })
    expect(appended).toHaveLength(0)
  })
})
