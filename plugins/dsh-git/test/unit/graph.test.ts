import { describe, expect, it } from 'vitest'
import type { GitCommitInfo } from '../../src/shared'
import {
  CORNER_RADIUS,
  DETAIL_ROW_HEIGHT,
  describePlaceholder,
  describeRow,
  DOT_RADIUS,
  INCOMING_KEY,
  LANE_PITCH,
  layoutSwimlanes,
  OUTGOING_KEY,
  placeCard,
  ROW_HEIGHT,
  rowAnchorSpan,
  THICK_STROKE,
  THIN_STROKE,
  VIRTUAL_DASH,
  WORKING_TREE_KEY,
  type GraphRow,
  type LaneColor,
} from '../../src/client/graph'

function commit(
  hash: string,
  parents: string[],
  refs: Partial<Pick<GitCommitInfo, 'remotes' | 'branches'>> = {},
): GitCommitInfo {
  return {
    hash,
    parents,
    authorName: 'Li Lei',
    authorEmail: 'lilei@example.com',
    timestamp: 1_700_000_000,
    subject: hash,
    body: '',
    branches: refs.branches ?? [],
    remotes: refs.remotes ?? [],
    tags: [],
  }
}

const plain = { head: null, workingTree: false, showIncoming: false, showOutgoing: false }

/** 行的骨架：键、种类、泳道序号、输入 / 输出（id:color）。 */
function skeleton(rows: readonly GraphRow[]) {
  return rows.map((row) => ({
    key: row.key,
    kind: row.kind,
    lane: row.lane,
    input: row.input.map((lane) => `${lane.id}:${lane.color}`),
    output: row.output.map((lane) => `${lane.id}:${lane.color}`),
  }))
}

describe('提交图泳道布局（VS Code 输入 / 输出泳道模型）', () => {
  it('线性历史单泳道直行：HEAD 不换色只标种类，泳道按调色板起色、沿第一父提交下传，根提交终止', () => {
    const rows = layoutSwimlanes([commit('c3', ['c2']), commit('c2', ['c1']), commit('c1', [])], {
      ...plain,
      head: 'c3',
    })
    expect(skeleton(rows)).toEqual([
      { key: 'c3', kind: 'head', lane: 0, input: [], output: ['c2:0'] },
      { key: 'c2', kind: 'commit', lane: 0, input: ['c2:0'], output: ['c1:0'] },
      { key: 'c1', kind: 'commit', lane: 0, input: ['c1:0'], output: [] },
    ])
  })

  it('合并：首父留在本泳道、次父追加新泳道（调色板轮转）；父提交已在泳道里时首父泳道仍沿原色，提交行多一条并入弧', () => {
    const rows = layoutSwimlanes([commit('m', ['b', 'a']), commit('b', ['a']), commit('a', [])], {
      ...plain,
      head: 'm',
    })
    expect(skeleton(rows)).toEqual([
      { key: 'm', kind: 'head', lane: 0, input: [], output: ['b:0', 'a:1'] },
      { key: 'b', kind: 'commit', lane: 0, input: ['b:0', 'a:1'], output: ['a:0', 'a:1'] },
      { key: 'a', kind: 'commit', lane: 0, input: ['a:0', 'a:1'], output: [] },
    ])
  })

  it('独立头部：后出现的头开新泳道，汇入共同祖先时以弧线并入提交点', () => {
    const rows = layoutSwimlanes([commit('h2', ['base']), commit('h1', ['base']), commit('base', [])], {
      ...plain,
      head: 'h2',
    })
    expect(skeleton(rows)).toEqual([
      { key: 'h2', kind: 'head', lane: 0, input: [], output: ['base:0'] },
      { key: 'h1', kind: 'commit', lane: 1, input: ['base:0'], output: ['base:0', 'base:1'] },
      { key: 'base', kind: 'commit', lane: 0, input: ['base:0', 'base:1'], output: [] },
    ])
  })

  it('上游分支指向的提交着 remote 色；其余父提交按调色板顺序轮转', () => {
    const rows = layoutSwimlanes(
      [
        commit('m', ['b', 'r', 'a']),
        commit('b', ['a']),
        commit('r', ['a'], { remotes: ['origin/main'] }),
        commit('a', []),
      ],
      { ...plain, head: 'm', upstream: 'origin/main' },
    )
    expect(skeleton(rows)[0]).toEqual({
      key: 'm',
      kind: 'head',
      lane: 0,
      input: [],
      output: ['b:0', 'r:remote', 'a:1'],
    })
  })

  it('工作区 / 传出节点插在 HEAD 行上方：HEAD 泳道追加给 HEAD 行，传出节点直线穿过', () => {
    const base = [commit('c3', ['c2']), commit('c2', [])]
    const withTree = layoutSwimlanes(base, { ...plain, head: 'c3', workingTree: true })
    expect(skeleton(withTree)).toEqual([
      { key: WORKING_TREE_KEY, kind: 'working-tree', lane: 0, input: [], output: ['c3:0'] },
      { key: 'c3', kind: 'head', lane: 0, input: ['c3:0'], output: ['c2:0'] },
      { key: 'c2', kind: 'commit', lane: 0, input: ['c2:0'], output: [] },
    ])
    const ahead = layoutSwimlanes(base, {
      ...plain,
      head: 'c3',
      workingTree: true,
      showOutgoing: true,
      ahead: 2,
    })
    expect(ahead.map((row) => row.key)).toEqual([WORKING_TREE_KEY, OUTGOING_KEY, 'c3', 'c2'])
    expect(skeleton(ahead.slice(0, 2))).toEqual([
      { key: WORKING_TREE_KEY, kind: 'working-tree', lane: 0, input: [], output: ['c3:0'] },
      { key: OUTGOING_KEY, kind: 'outgoing', lane: 0, input: ['c3:0'], output: ['c3:0'] },
    ])
    // 不落后也不领先时不插传出节点；HEAD 不在已加载提交里时什么都不插
    expect(
      layoutSwimlanes(base, { ...plain, head: 'c3', workingTree: true, showOutgoing: true, ahead: 0 }),
    ).toHaveLength(3)
    expect(
      layoutSwimlanes(base, { ...plain, head: 'zz', workingTree: true, showOutgoing: true, ahead: 1 }),
    ).toHaveLength(2)
  })
  it('传入节点：上游头自己开泳道时节点从零起线并把泳道追加给该行；上游头泳道有来源行时节点接在来源行与上游头之间', () => {
    // 上游头 r1 在最上一行：没有来源行
    const top = layoutSwimlanes(
      [commit('r1', ['c3'], { remotes: ['origin/main'] }), commit('c3', ['c2']), commit('c2', [])],
      { ...plain, head: 'c3', upstream: 'origin/main', showIncoming: true, behind: 1 },
    )
    expect(skeleton(top)).toEqual([
      { key: INCOMING_KEY, kind: 'incoming', lane: 0, input: [], output: ['r1:remote'] },
      { key: 'r1', kind: 'commit', lane: 0, input: ['r1:remote'], output: ['c3:remote'] },
      { key: 'c3', kind: 'head', lane: 0, input: ['c3:remote'], output: ['c2:remote'] },
      { key: 'c2', kind: 'commit', lane: 0, input: ['c2:remote'], output: [] },
    ])
    // 上游头的泳道由上面的普通提交创建：来源行的输出改指向传入节点，节点上半段接它、下半段交给上游头行
    const sourced = layoutSwimlanes(
      [
        commit('x', ['r1']),
        commit('r1', ['c3'], { remotes: ['origin/main'] }),
        commit('c3', ['c2']),
        commit('c2', []),
      ],
      { ...plain, head: 'c3', upstream: 'origin/main', showIncoming: true, behind: 1 },
    )
    expect(skeleton(sourced)).toEqual([
      { key: 'x', kind: 'commit', lane: 0, input: [], output: [`${INCOMING_KEY}:remote`] },
      { key: INCOMING_KEY, kind: 'incoming', lane: 0, input: [`${INCOMING_KEY}:remote`], output: ['r1:0'] },
      { key: 'r1', kind: 'commit', lane: 0, input: ['r1:0'], output: ['c3:remote'] },
      { key: 'c3', kind: 'head', lane: 0, input: ['c3:remote'], output: ['c2:remote'] },
      { key: 'c2', kind: 'commit', lane: 0, input: ['c2:remote'], output: [] },
    ])
    // 上游头的泳道由合并提交的次父新建：连线从合并点横出，不插节点（VS Code 同款）
    const merged = layoutSwimlanes(
      [
        commit('m', ['c3', 'r1']),
        commit('r1', ['c2'], { remotes: ['origin/main'] }),
        commit('c3', ['c2']),
        commit('c2', []),
      ],
      { ...plain, head: 'c3', upstream: 'origin/main', showIncoming: true, behind: 1 },
    )
    expect(merged.map((row) => row.key)).toEqual(['m', 'r1', 'c3', 'c2'])
    // 不落后、或开关关闭时不插
    expect(
      layoutSwimlanes([commit('r1', [], { remotes: ['origin/main'] })], {
        ...plain,
        head: null,
        upstream: 'origin/main',
        showIncoming: true,
        behind: 0,
      }),
    ).toHaveLength(1)
    expect(
      layoutSwimlanes([commit('r1', [], { remotes: ['origin/main'] })], {
        ...plain,
        head: null,
        upstream: 'origin/main',
        showIncoming: false,
        behind: 3,
      }),
    ).toHaveLength(1)
  })
})

describe('行几何', () => {
  const MID = ROW_HEIGHT / 2
  /** 环形节点的两枚圆：不透明底色盘（盖住穿过节点的线）+ 行高亮色调的描边环。 */
  const ringDots = (r: number, stroke: LaneColor, dash?: string) => [
    { cx: LANE_PITCH, cy: MID, r, fill: 'background', stroke: 'none', strokeWidth: 0 },
    {
      cx: LANE_PITCH,
      cy: MID,
      r,
      fill: 'tint',
      stroke,
      strokeWidth: THIN_STROKE,
      ...(dash === undefined ? {} : { dash }),
    },
  ]

  it('线性行：工作区节点只有下半段竖线与实线空心环；HEAD 行上下两段、实心点加外环；展开时下半段加粗', () => {
    const rows = layoutSwimlanes([commit('c3', ['c2']), commit('c2', [])], {
      ...plain,
      head: 'c3',
      workingTree: true,
    })
    const shape = describeRow(rows[0]!)
    expect(shape.width).toBe(LANE_PITCH * 2)
    expect(shape.height).toBe(ROW_HEIGHT)
    expect(shape.paths).toEqual([
      { d: `M ${LANE_PITCH} ${MID} V ${ROW_HEIGHT}`, color: 0, width: THIN_STROKE },
    ])
    expect(shape.dots).toEqual(ringDots(DOT_RADIUS + 0.5, 0))
    const head = describeRow(rows[1]!)
    expect(head.paths).toEqual([
      { d: `M ${LANE_PITCH} 0 V ${MID}`, color: 0, width: THIN_STROKE },
      { d: `M ${LANE_PITCH} ${MID} V ${ROW_HEIGHT}`, color: 0, width: THIN_STROKE },
    ])
    expect(head.dots.map((dot) => [dot.r, dot.fill, dot.stroke])).toEqual([
      [DOT_RADIUS + 2, 'background', 'none'],
      [DOT_RADIUS + 2, 'tint', 0],
      [DOT_RADIUS, 0, 'none'],
    ])
    const expanded = describeRow(rows[1]!, true)
    expect(expanded.paths.at(-1)).toEqual({
      d: `M ${LANE_PITCH} ${MID} V ${ROW_HEIGHT}`,
      color: 0,
      width: THICK_STROKE,
    })
  })

  it('合并提交：次父连线从该泳道左缘水平伸到提交点、再以 1/4 椭圆弧落到行底；重复泳道以弧线并入', () => {
    // HEAD 不在列表里：合并提交按普通合并样式画（HEAD 样式优先于合并样式，见下一用例）
    const rows = layoutSwimlanes([commit('m', ['b', 'a']), commit('b', ['a']), commit('a', [])], plain)
    const merge = describeRow(rows[0]!)
    expect(merge.width).toBe(LANE_PITCH * 3)
    expect(merge.paths).toEqual([
      {
        d: `M ${LANE_PITCH} ${MID} A ${LANE_PITCH} ${ROW_HEIGHT - MID} 0 0 1 ${LANE_PITCH * 2} ${ROW_HEIGHT}`,
        color: 1,
        width: THIN_STROKE,
      },
      { d: `M ${LANE_PITCH} ${MID} H ${LANE_PITCH}`, color: 1, width: THIN_STROKE },
      { d: `M ${LANE_PITCH} ${MID} V ${ROW_HEIGHT}`, color: 0, width: THIN_STROKE },
    ])
    expect(merge.dots.map((dot) => [dot.r, dot.fill, dot.stroke])).toEqual([
      [DOT_RADIUS + 1.5, 'background', 'none'],
      [DOT_RADIUS + 1.5, 'tint', 0],
      [DOT_RADIUS - 1.5, 0, 'none'],
    ])
    const base = describeRow(rows[2]!)
    expect(base.paths).toEqual([
      {
        d: `M ${LANE_PITCH * 2} 0 A ${LANE_PITCH} ${MID} 0 0 1 ${LANE_PITCH} ${MID} H ${LANE_PITCH}`,
        color: 1,
        width: THIN_STROKE,
      },
      { d: `M ${LANE_PITCH} 0 V ${MID}`, color: 0, width: THIN_STROKE },
    ])
    expect(base.dots).toEqual([
      { cx: LANE_PITCH, cy: MID, r: DOT_RADIUS, fill: 0, stroke: 'none', strokeWidth: 0 },
    ])
    // 穿越线直到底；换道画圆角折线
    const through = describeRow(rows[1]!)
    expect(through.paths[0]).toEqual({
      d: `M ${LANE_PITCH * 2} 0 V ${ROW_HEIGHT}`,
      color: 1,
      width: THIN_STROKE,
    })
    const shifted: GraphRow = {
      ...rows[1]!,
      key: 'z',
      lane: 2,
      input: [
        { id: 'a', color: 0 },
        { id: 'b', color: 1 },
      ],
      output: [
        { id: 'b', color: 1 },
        { id: 'c', color: 0 },
      ],
    }
    expect(describeRow(shifted).paths[0]).toEqual({
      d: `M ${LANE_PITCH * 2} 0 V ${MID - CORNER_RADIUS} A ${CORNER_RADIUS} ${CORNER_RADIUS} 0 0 1 ${LANE_PITCH * 2 - CORNER_RADIUS} ${MID} H ${LANE_PITCH + CORNER_RADIUS} A ${CORNER_RADIUS} ${CORNER_RADIUS} 0 0 0 ${LANE_PITCH} ${MID + CORNER_RADIUS} V ${ROW_HEIGHT}`,
      color: 1,
      width: THIN_STROKE,
    })
  })

  it('传出 / 传入空心环虚线描边；传入节点取接入它的 remote 色泳道，而非下方交给上游头的调色板色', () => {
    const rows = layoutSwimlanes([commit('c3', ['c2']), commit('c2', [])], {
      ...plain,
      head: 'c3',
      showOutgoing: true,
      ahead: 1,
    })
    expect(describeRow(rows[0]!).dots).toEqual(ringDots(DOT_RADIUS + 0.5, 0, VIRTUAL_DASH))
    const incoming = layoutSwimlanes(
      [
        commit('x', ['r1']),
        commit('r1', ['c3'], { remotes: ['origin/main'] }),
        commit('c3', ['c2']),
        commit('c2', []),
      ],
      { ...plain, head: 'c3', upstream: 'origin/main', showIncoming: true, behind: 1 },
    )
    expect(describeRow(incoming[1]!).dots).toEqual(ringDots(DOT_RADIUS + 0.5, 'remote', VIRTUAL_DASH))
  })

  it('子行占位：节点输出泳道的竖线穿过，节点所在泳道加粗', () => {
    const shape = describePlaceholder(
      [
        { id: 'a', color: 1 },
        { id: 'b', color: 2 },
      ],
      1,
    )
    expect(shape.width).toBe(LANE_PITCH * 3)
    expect(shape.height).toBe(DETAIL_ROW_HEIGHT)
    expect(shape.paths).toEqual([
      { d: `M ${LANE_PITCH} 0 V ${DETAIL_ROW_HEIGHT}`, color: 1, width: THIN_STROKE },
      { d: `M ${LANE_PITCH * 2} 0 V ${DETAIL_ROW_HEIGHT}`, color: 2, width: THICK_STROKE },
    ])
  })
})

describe('悬停锚点行缘', () => {
  it('行高固定：区间为行顶到行顶加行高', () => {
    expect(rowAnchorSpan(40)).toEqual({ rowTop: 40, rowBottom: 66 })
    expect(rowAnchorSpan(0)).toEqual({ rowTop: 0, rowBottom: ROW_HEIGHT })
  })
})

describe('悬停卡片落点', () => {
  it('空间充足时贴行下缘、左缘对齐指针（右下）', () => {
    expect(placeCard(100, 100, 122, 300, 200, 1920, 1080)).toEqual({ left: 100, top: 122 })
  })

  it('右侧放不下翻到指针左侧：右缘对齐指针（左下）', () => {
    expect(placeCard(1700, 100, 122, 300, 200, 1920, 1080)).toEqual({ left: 1400, top: 122 })
  })

  it('下方放不下翻到行上方：底缘贴行顶（右上）', () => {
    expect(placeCard(100, 950, 972, 300, 200, 1920, 1080)).toEqual({ left: 100, top: 750 })
  })

  it('右下都放不下则同时翻面（左上）', () => {
    expect(placeCard(1700, 950, 972, 300, 200, 1920, 1080)).toEqual({ left: 1400, top: 750 })
  })

  it('极小视口都放不下时贴边缘收拢', () => {
    expect(placeCard(100, 0, 22, 300, 200, 200, 100)).toEqual({ left: 8, top: 8 })
  })
})
