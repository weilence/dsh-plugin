/** 回退标记的 client 侧派生测试：切点推导与区间包含。 */
import { describe, expect, it } from 'vitest'
import { rewindCutsOf, rewindCutOf, spanContains, type RewindNodeLike } from '../src/client/rewind-hidden'

function markerNode(target: number, marker: number): RewindNodeLike {
  return { key: `marker-${marker}`, anchorSeq: marker, data: { rewind: { target, marker } } }
}

function plainNode(anchorSeq: number): RewindNodeLike {
  return { key: `row-${anchorSeq}`, anchorSeq }
}

describe('rewindCutOf / rewindCutsOf', () => {
  it('标记节点携带切点，普通节点不携带', () => {
    expect(rewindCutOf(markerNode(1, 5))).toEqual({ target: 1, marker: 5 })
    expect(rewindCutOf(plainNode(3))).toBeUndefined()
    expect(rewindCutOf({ key: 'bad', anchorSeq: 1, data: { rewind: { target: 'x' } } })).toBeUndefined()
  })

  it('多个切点按 target 升序，便于包含判定', () => {
    const cuts = rewindCutsOf([markerNode(5, 9), markerNode(1, 3)])
    expect(cuts).toEqual([
      { target: 1, marker: 3 },
      { target: 5, marker: 9 },
    ])
  })
})

describe('spanContains', () => {
  const cuts = rewindCutsOf([markerNode(5, 9)])

  it('闭区间内的锚 seq 命中（含 target 与 marker 本身）', () => {
    expect(spanContains(cuts, 5)).toBe(true)
    expect(spanContains(cuts, 7)).toBe(true)
    expect(spanContains(cuts, 9)).toBe(true)
  })

  it('区间外与无锚 seq 不命中', () => {
    expect(spanContains(cuts, 4)).toBe(false)
    expect(spanContains(cuts, 10)).toBe(false)
    expect(spanContains(cuts, undefined)).toBe(false)
    expect(spanContains([], 7)).toBe(false)
  })
})
