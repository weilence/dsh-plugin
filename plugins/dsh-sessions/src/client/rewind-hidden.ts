/** 回退标记的 client 侧派生：从标记节点推导遮蔽切点与包含判定（纯函数，可独立单测）。 */

/** 一个遮蔽切点：目标消息 seq 到标记 seq 的闭区间。 */
export interface RewindCut {
  readonly target: number
  readonly marker: number
}

/** 视图节点的窄结构视图（chat view 的私有节点形状，运行期结构化匹配）。 */
export interface RewindNodeLike {
  readonly key: string
  readonly anchorSeq?: unknown
  readonly visibility?: unknown
  readonly data?: unknown
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/**
 * 回退标记节点的判定：标记 Definition 发布的隐藏 context 节点，data.rewind
 * 携带持久切点（target/marker）。chat 产物节点不携带 rewind 键，天然不误判。
 */
export function isRewindMarkerNode(node: RewindNodeLike): boolean {
  const rewind = recordOf(recordOf(node.data)?.rewind)
  return typeof rewind?.target === 'number' && typeof rewind?.marker === 'number'
}

/** 单个标记节点的切点。 */
export function rewindCutOf(node: RewindNodeLike): RewindCut | undefined {
  if (!isRewindMarkerNode(node)) return undefined
  const rewind = recordOf(recordOf(node.data)?.rewind)
  const target = rewind?.target
  const marker = rewind?.marker
  return typeof target === 'number' && typeof marker === 'number' ? { target, marker } : undefined
}

/** 全部标记节点的切点清单（按 target 升序）。 */
export function rewindCutsOf(nodes: readonly RewindNodeLike[]): readonly RewindCut[] {
  return nodes
    .map((node) => rewindCutOf(node))
    .filter((cut): cut is RewindCut => cut !== undefined)
    .sort((left, right) => left.target - right.target)
}

/** 节点是否落在任一切点的 [target, marker] 闭区间内；无锚 seq 的节点不遮蔽。 */
export function spanContains(cuts: readonly RewindCut[], anchorSeq: unknown): boolean {
  if (typeof anchorSeq !== 'number') return false
  return cuts.some((cut) => cut.target <= anchorSeq && anchorSeq <= cut.marker)
}
