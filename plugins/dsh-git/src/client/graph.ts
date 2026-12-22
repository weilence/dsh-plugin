/**
 * 提交图泳道（VS Code 同款）：输入 / 输出泳道单遍扫描，每条泳道带色；每行一段独立 SVG，
 * 行高固定、泳道间距固定，路径几何在此纯函数里生成，渲染端只负责落成 SVG 元素。
 * 节点只有三种形：实心点（提交）、实心点外加细环（HEAD、合并）、空心环（工作区实线、传出 / 传入虚线）。
 */
import type { GitCommitInfo } from '../shared'

/** 行高（像素）：泳道几何、行高亮与悬停锚点的基准；行不可被内容撑高。 */
export const ROW_HEIGHT = 26
/** 子行行高（像素）：文件清单与说明行独立压紧，节点泳道竖线按此高度逐子行衔接。 */
export const DETAIL_ROW_HEIGHT = 22
/** 泳道间距（像素）：第 n 条泳道的中心在 (n + 1) × LANE_PITCH。 */
export const LANE_PITCH = 14
/** 提交点（实心）半径（像素）；环形的半径由此推出——HEAD 外环 +2、合并外环 +1.5、虚拟节点空心环 +0.5。 */
export const DOT_RADIUS = 5
/** 换道折线的圆角半径（像素）。 */
export const CORNER_RADIUS = 6
/** 展开节点的泳道穿过子行时的线宽。 */
export const THICK_STROKE = 3
/** 常规线宽：泳道线与环形节点的描边。 */
export const THIN_STROKE = 1.5
/** 传出 / 传入空心环的虚线节律。 */
export const VIRTUAL_DASH = '3 2'

/** 泳道色：上游分支所在的提交 remote，其余在 4 色调色板里轮转；HEAD 不换色，靠外环区分。 */
export type LaneColor = 'remote' | 0 | 1 | 2 | 3
export const PALETTE_SIZE = 4

export interface Swimlane {
  /** 泳道期待的下一个提交哈希；虚拟节点用固定键。 */
  id: string
  color: LaneColor
}

export const WORKING_TREE_KEY = 'working-tree'
export const INCOMING_KEY = 'incoming'
export const OUTGOING_KEY = 'outgoing'

/** 节点种类：普通提交、HEAD 提交（外加细环）、工作区 / 传出 / 传入（空心环，后两者虚线）。 */
export type NodeKind = 'commit' | 'head' | 'incoming' | 'outgoing' | 'working-tree'

export interface GraphRow {
  key: string
  kind: NodeKind
  /** 提交数据；虚拟节点为 null。 */
  commit: GitCommitInfo | null
  /** 从上一行接进来的泳道。 */
  input: Swimlane[]
  /** 交给下一行的泳道。 */
  output: Swimlane[]
  /** 节点在输出泳道里的序号：提交点与上下半段竖线的位置。 */
  lane: number
}

/** 一段线：颜色键由样式表映射为具体颜色。 */
export interface LanePath {
  d: string
  color: LaneColor
  width: number
}

export interface LaneDot {
  cx: number
  cy: number
  r: number
  /** 填充色键；background 为不透明底色盘（盖住穿过节点的线），tint 为行高亮色调（叠在底色盘上与行底色一致）。 */
  fill: LaneColor | 'background' | 'tint'
  /** 描边色键；none 为无描边。 */
  stroke: LaneColor | 'none'
  strokeWidth: number
  dash?: string
}

/** 一行的 SVG 内容：尺寸 + 线段 + 点，渲染端直接落成元素。 */
export interface RowShape {
  width: number
  height: number
  paths: LanePath[]
  dots: LaneDot[]
}

const x = (lane: number): number => LANE_PITCH * (lane + 1)
const MID = ROW_HEIGHT / 2

/** 图区宽度随该行用到的泳道数：泳道多的行主题起点右移（VS Code 同款）。 */
export const graphWidth = (laneCount: number): number => LANE_PITCH * (Math.max(laneCount, 1) + 1)

/** 提交的泳道色：上游分支指向的提交 remote，其余 undefined（沿用泳道色或调色板）。 */
function commitColor(commit: GitCommitInfo, upstream: string | undefined): LaneColor | undefined {
  if (upstream !== undefined && commit.remotes.includes(upstream)) return 'remote'
  return undefined
}

export interface LayoutOptions {
  /** HEAD 指向的提交哈希；找不到对应行时不插工作区 / 传出节点。 */
  head: string | null
  /** 上游分支（含 remote 名）；缺省无远端色、无传入节点。 */
  upstream?: string
  /** 本地领先上游的提交数；大于 0 时在 HEAD 上方插传出节点。 */
  ahead?: number
  /** 本地落后上游的提交数；大于 0 且上游头在已加载提交里时插传入节点。 */
  behind?: number
  /** 是否插入工作区伪节点（工作区状态未读到时不插）。 */
  workingTree: boolean
  showIncoming: boolean
  showOutgoing: boolean
}

/**
 * 泳道布局：单遍扫描拓扑序（子先于父）的提交——当前提交所在的输入泳道被替换成它的第一父提交
 * （上游分支头所在的提交把泳道换成 remote 色），其余输入泳道原样穿过，其他父提交追加为新泳道
 * （父提交是上游头用 remote 色，否则调色板轮转）。随后在 HEAD 行上方插工作区 / 传出节点、在上游头
 * 所在行上方插传入节点（空心环节点的展开看差异清单）。
 */
export function layoutSwimlanes(commits: readonly GitCommitInfo[], options: LayoutOptions): GraphRow[] {
  const { head, upstream } = options
  const colorOf = (commit: GitCommitInfo): LaneColor | undefined => commitColor(commit, upstream)
  let palette = 0
  const nextColor = (): LaneColor => {
    const color = (palette % PALETTE_SIZE) as LaneColor
    palette += 1
    return color
  }

  const rows: GraphRow[] = []
  let input: Swimlane[] = []
  for (const commit of commits) {
    const output: Swimlane[] = []
    const index = input.findIndex((lane) => lane.id === commit.hash)
    let replaced = false
    for (const lane of input) {
      if (lane.id !== commit.hash) {
        output.push({ ...lane })
        continue
      }
      // 本提交的泳道：首次命中时交给第一父提交（根提交无父，泳道在此终止），再命中只计不画
      if (replaced) continue
      replaced = true
      const first = commit.parents[0]
      if (first !== undefined) output.push({ id: first, color: colorOf(commit) ?? lane.color })
    }
    for (const [position, parent] of commit.parents.entries()) {
      if (position === 0 && replaced) continue
      const parentCommit = commits.find((candidate) => candidate.hash === parent)
      output.push({
        id: parent,
        color: (position === 0 ? colorOf(commit) : parentCommit && colorOf(parentCommit)) ?? nextColor(),
      })
    }
    const color = colorOf(commit)
    rows.push({
      key: commit.hash,
      kind: head !== null && commit.hash === head ? 'head' : 'commit',
      commit,
      input,
      output,
      lane: index !== -1 ? index : input.length,
    })
    input = output
  }

  // 工作区 / 传出节点：都挂在 HEAD 行上方，把 HEAD 泳道追加到 HEAD 行的输入（HEAD 行自己的泳道
  // 若已在输入里——HEAD 是某个合并的次父——追加的泳道以圆弧并入提交点，见 describeRow）
  const headRow = rows.findIndex((row) => row.commit?.hash === head)
  if (headRow !== -1) {
    const current = rows[headRow]!
    const base = current.input
    // 节点的泳道沿用 HEAD 所在泳道的颜色：HEAD 不在输入里时，它开出的泳道色在输出里
    const headColor: LaneColor =
      current.input[current.lane]?.color ?? current.output[current.lane]?.color ?? 0
    const headLane: Swimlane = { id: options.head!, color: headColor }
    const virtual: GraphRow[] = []
    if (options.workingTree) {
      virtual.push({
        key: WORKING_TREE_KEY,
        kind: 'working-tree',
        commit: null,
        input: base,
        output: [...base, headLane],
        lane: base.length,
      })
    }
    if (options.showOutgoing && (options.ahead ?? 0) > 0) {
      virtual.push({
        key: OUTGOING_KEY,
        kind: 'outgoing',
        commit: null,
        input: [...base, headLane],
        output: [...base, headLane],
        lane: base.length,
      })
    }
    if (virtual.length > 0) {
      current.input = [...base, headLane]
      rows.splice(headRow, 0, ...virtual)
    }
  }

  // 传入节点：上游头所在行上方。上游头的泳道自创建它的行起改指向传入节点（节点上半段接该泳道、
  // 下半段交给上游头所在行）；上游头自己开的泳道（上方没有来源行）则节点从零起线，泳道追加给该行
  if (options.showIncoming && (options.behind ?? 0) > 0 && upstream !== undefined) {
    const target = rows.findIndex((row) => row.commit?.remotes.includes(upstream))
    if (target !== -1) {
      const remote = rows[target]!.commit!.hash
      // 往上找创建该泳道的行：合并提交以次父新建的泳道，连线从合并点横出，不插节点（VS Code 同款）
      let source = -1
      for (let index = target - 1; index >= 0; index -= 1) {
        const row = rows[index]!
        if (!row.output.some((lane) => lane.id === remote)) continue
        if (row.commit !== null && row.commit.parents.length === 2 && row.commit.parents.includes(remote))
          source = -2
        else source = index
        break
      }
      if (source !== -2) {
        const incomingLane: Swimlane = { id: INCOMING_KEY, color: 'remote' }
        const lane = rows[target]!.input.findIndex((entry) => entry.id === remote)
        let incoming: GraphRow
        if (source >= 0) {
          rows[source]!.output = rows[source]!.output.map((entry) =>
            entry.id === remote ? { ...incomingLane } : entry,
          )
          incoming = {
            key: INCOMING_KEY,
            kind: 'incoming',
            commit: null,
            input: rows[source]!.output.map((entry) => ({ ...entry })),
            output: rows[target]!.input.map((entry) => ({ ...entry })),
            lane,
          }
        } else {
          const output: Swimlane[] = [
            ...rows[target]!.input.map((entry) => ({ ...entry })),
            { id: remote, color: 'remote' },
          ]
          incoming = {
            key: INCOMING_KEY,
            kind: 'incoming',
            commit: null,
            input: output.slice(0, -1),
            output,
            lane: output.length - 1,
          }
          rows[target]!.input = output
        }
        rows.splice(target, 0, incoming)
      }
    }
  }
  return rows
}

/** 节点的父数：决定下半段竖线与合并样式；虚拟节点视为有一个父（它下方的提交）。 */
export const parentCount = (row: GraphRow): number => (row.commit === null ? 1 : row.commit.parents.length)

/**
 * 一行的 SVG 几何：穿越线直线到底，本提交的泳道上半段接到提交点、下半段交给父提交（展开的
 * 节点下半段加粗，指示泳道继续穿过子行）；次父连线从提交点水平伸出到该泳道左缘、再以 1/4 椭圆弧
 * 落到泳道中心的行底；重复出现的本提交泳道以圆弧并入提交点；换道的穿越线画圆角折线。
 * 节点：提交实心点；HEAD 实心点外加细环；合并提交小一号的实心点加外环；工作区 / 传出 / 传入是
 * 空心环（后两者虚线描边）。环形节点是不透明底色盘 + 描边环两枚圆：底色盘盖住穿过节点的线。
 */
export function describeRow(row: GraphRow, expanded = false): RowShape {
  const { input: t, output: i, key } = row
  const n = t.findIndex((lane) => lane.id === key)
  const r = row.lane
  const parents = parentCount(row)
  // 下半段与节点的颜色：输出泳道的色，没有则沿用输入泳道；两者都没有（不在任何泳道上的根提交）落到调色板首色
  const bottom: LaneColor = i[r]?.color ?? t[r]?.color ?? 0
  const paths: LanePath[] = []
  // 输出泳道按序配对（c 是游标）：本提交的泳道命中时游标前进，其余泳道按输出里的同序位置画直线或换道折线；
  // 输出里找不到的泳道在此终止
  let c = 0
  for (const [l, lane] of t.entries()) {
    if (lane.id === key) {
      if (l !== r) {
        paths.push({
          d: `M ${x(l)} 0 A ${LANE_PITCH} ${MID} 0 0 1 ${LANE_PITCH * l} ${MID} H ${x(r)}`,
          color: lane.color,
          width: THIN_STROKE,
        })
      } else {
        c += 1
      }
      continue
    }
    const target = i[c]
    if (target === undefined || target.id !== lane.id) continue
    paths.push({
      d:
        c === l
          ? `M ${x(l)} 0 V ${ROW_HEIGHT}`
          : `M ${x(l)} 0 V ${MID - CORNER_RADIUS} A ${CORNER_RADIUS} ${CORNER_RADIUS} 0 0 1 ${x(l) - CORNER_RADIUS} ${MID} H ${x(c) + CORNER_RADIUS} A ${CORNER_RADIUS} ${CORNER_RADIUS} 0 0 0 ${x(c)} ${MID + CORNER_RADIUS} V ${ROW_HEIGHT}`,
      color: lane.color,
      width: THIN_STROKE,
    })
    c += 1
  }
  for (const parent of row.commit?.parents.slice(1) ?? []) {
    const u = i.findIndex((lane) => lane.id === parent)
    if (u === -1) continue
    paths.push({
      d: `M ${LANE_PITCH * u} ${MID} A ${LANE_PITCH} ${ROW_HEIGHT - MID} 0 0 1 ${x(u)} ${ROW_HEIGHT}`,
      color: i[u]!.color,
      width: THIN_STROKE,
    })
    paths.push({ d: `M ${LANE_PITCH * u} ${MID} H ${x(r)}`, color: i[u]!.color, width: THIN_STROKE })
  }
  if (n !== -1) paths.push({ d: `M ${x(r)} 0 V ${MID}`, color: t[n]!.color, width: THIN_STROKE })
  if (parents > 0)
    paths.push({
      d: `M ${x(r)} ${MID} V ${ROW_HEIGHT}`,
      color: bottom,
      width: expanded ? THICK_STROKE : THIN_STROKE,
    })

  const cx = x(r)
  // 节点取接入它那一段的颜色：有上半段用输入泳道的色（传入节点接 remote 色的泳道），没有则用下半段的
  const color = n !== -1 ? t[n]!.color : bottom
  /** 环形节点：一枚不透明底色盘盖住穿过节点的线，一枚描边环——fill 走行高亮色调，叠在底色盘上与行底色一致。 */
  const ring = (radius: number, dash?: string): LaneDot[] => [
    { cx, cy: MID, r: radius, fill: 'background', stroke: 'none', strokeWidth: 0 },
    {
      cx,
      cy: MID,
      r: radius,
      fill: 'tint',
      stroke: color,
      strokeWidth: THIN_STROKE,
      ...(dash === undefined ? {} : { dash }),
    },
  ]
  const dot = (radius: number): LaneDot => ({
    cx,
    cy: MID,
    r: radius,
    fill: color,
    stroke: 'none',
    strokeWidth: 0,
  })
  let dots: LaneDot[]
  switch (row.kind) {
    case 'head':
      dots = [...ring(DOT_RADIUS + 2), dot(DOT_RADIUS)]
      break
    case 'incoming':
    case 'outgoing':
      dots = ring(DOT_RADIUS + 0.5, VIRTUAL_DASH)
      break
    case 'working-tree':
      dots = ring(DOT_RADIUS + 0.5)
      break
    default:
      dots = parents > 1 ? [...ring(DOT_RADIUS + 1.5), dot(DOT_RADIUS - 1.5)] : [dot(DOT_RADIUS)]
  }
  return { width: graphWidth(Math.max(t.length, i.length)), height: ROW_HEIGHT, paths, dots }
}

/**
 * 子行（文件变更清单）左侧的泳道占位：节点输出泳道的竖线穿过子行，节点所在泳道加粗。
 */
export function describePlaceholder(lanes: readonly Swimlane[], laneIndex: number): RowShape {
  return {
    width: graphWidth(lanes.length),
    height: DETAIL_ROW_HEIGHT,
    paths: lanes.map((lane, index) => ({
      d: `M ${x(index)} 0 V ${DETAIL_ROW_HEIGHT}`,
      color: lane.color,
      width: index === laneIndex ? THICK_STROKE : THIN_STROKE,
    })),
    dots: [],
  }
}

/** 悬停卡片与视口边缘的安全边距（像素）。 */
export const CARD_MARGIN_PX = 8

/**
 * 悬停锚点的行缘区间：整行就是紧凑行（行高固定），卡片贴行底。
 */
export function rowAnchorSpan(rectTop: number): { rowTop: number; rowBottom: number } {
  return { rowTop: rectTop, rowBottom: rectTop + ROW_HEIGHT }
}

/**
 * 悬停卡片落点（行缘贴合锚定）：卡片紧贴所在行缘、显示在行之外——纵向默认行
 * 下方（顶缘贴行底），下方放不下翻到行上方（底缘贴行顶），上下都放不下贴视口
 * 收拢；横向对齐指针 x——右侧放得下卡片左缘对齐指针（右下 / 右上），放不下右缘
 * 对齐指针（左下 / 左上），两侧都放不下贴视口左缘收拢。行与卡片 0 缝隙。
 */
export function placeCard(
  pointerX: number,
  rowTop: number,
  rowBottom: number,
  cardWidth: number,
  cardHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): { top: number; left: number } {
  let top = rowBottom
  if (rowBottom + cardHeight > viewportHeight - CARD_MARGIN_PX) {
    top = rowTop - cardHeight
    if (top < CARD_MARGIN_PX) top = CARD_MARGIN_PX
  }
  let left = pointerX
  if (pointerX + cardWidth > viewportWidth - CARD_MARGIN_PX) {
    left = pointerX - cardWidth
    if (left < CARD_MARGIN_PX) left = CARD_MARGIN_PX
  }
  return { top, left }
}
