/**
 * 回退可见性：把执行过的回退切点应用到 Chat 视图构建器，使被遮蔽区间的节点
 * 以 `visibility: 'hidden'` 进入构建器（宿主 Chat builder 原生支持 hidden：
 * 节点留在 store 供 composer 读文本，但离开 order / 导航 / 分组）。
 *
 * 切点的持久来源是标记 Definition（`uiConversation.events.register`）：它匹配
 * 本插件标记事件并发布携带 data.rewind 切点的隐藏节点；视图包装器从节点清单
 * 读取切点并遮蔽 [target, marker] 区间。禁用插件即回显——遮蔽仅发生在
 * client 渲染层，宿主的模型面折叠与此无关。
 *
 * `uiConversation.views` 与 `definition.create()` 是一方私有缝（非扩展点）；
 * 包装做形状校验、幂等安装、卸载还原，并对已打开会话触发重建。
 */
import { REWIND_MARKER_SOURCE } from '../rewind'
import {
  isRewindMarkerNode,
  rewindCutsOf,
  spanContains,
  type RewindCut,
  type RewindNodeLike,
} from './rewind-hidden'

/** 标记 Definition 的判别 kind（本插件命名空间内唯一即可）。 */
const MARKER_KIND = 'dsh-sessions-rewind-marker'
/** 标记事件的生产者 source.kind：与 host 侧构造常量一致。 */
const MARKER_SOURCE_KIND = REWIND_MARKER_SOURCE

/** 视图节点的结构视图（宿主 ChatConversationViewNode 的子集）。 */
interface ChatNodeLike extends RewindNodeLike {
  readonly kind?: unknown
  readonly location?: { readonly turn?: { readonly turn?: unknown } }
}

interface BuilderInputLike {
  readonly nodes: readonly ChatNodeLike[]
  readonly timeline: unknown
  readonly changedTurns?: readonly number[]
}
interface BuilderApplyInputLike {
  readonly upserts: readonly ChatNodeLike[]
  readonly timeline: unknown
  readonly changedTurns?: readonly number[]
}
interface BuilderLike {
  readonly empty: unknown
  replace(input: BuilderInputLike): unknown
  apply(input: BuilderApplyInputLike): unknown
  groupInput?(): unknown
  publish?(): void
}
interface ViewDefinitionLike {
  readonly target?: unknown
  create?: () => unknown
}
interface ViewsLike {
  entries(): readonly ViewDefinitionLike[]
  subscribe?(listener: () => void): () => void
}
/** 标记 Definition 发布的隐藏节点：data.rewind 携带持久切点。 */
interface MarkerNodeLike extends ChatNodeLike {
  readonly data?: { readonly rewind?: { readonly target: number; readonly marker: number } }
}
interface BindingLike {
  rebuild?(): void
}
interface UiConversationLike {
  readonly views?: ViewsLike
  readonly events?: { register(definition: unknown): () => void }
  binding?(sessionId: string): BindingLike | undefined
}
interface SessionsLike {
  list?: {
    getSnapshot(): {
      readonly ids?: readonly string[]
      readonly byId?: Readonly<Record<string, { readonly retainedBy?: unknown }>>
    }
  }
}
/** client 根 context 的结构子集。 */
export interface VisibilityContext {
  get(name: string): unknown
  inject?(names: readonly string[], callback: (scope: VisibilityContext) => void): unknown
  readonly sessions?: SessionsLike
}

interface MarkerEventLike {
  readonly type?: unknown
  readonly seq?: unknown
  readonly data?: { readonly id?: unknown; readonly source?: { readonly kind?: unknown } }
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: readonly unknown[]
}

/** 本插件标记的判定（与 host 侧 rewind.ts 同一形状契约）。 */
function isMarkerEvent(event: unknown): { readonly id: string } | null {
  if (typeof event !== 'object' || event === null) return null
  const marker = event as MarkerEventLike
  if (marker.type !== 'user/message') return null
  const op = marker.surfaceOp
  if (typeof op !== 'object' || op === null || (op as { op?: unknown }).op !== 'replace') return null
  if (marker.data?.source?.kind !== MARKER_SOURCE_KIND) return null
  if (typeof marker.data.id !== 'string' || marker.data.id === '') return null
  const sources = marker.sourceEventSeqs
  if (!Array.isArray(sources) || sources.length === 0) return null
  if (!sources.every((seq) => typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0)) return null
  return { id: marker.data.id }
}

/**
 * 标记 Definition：chat 事件注册表按 user/message 路由到 match；命中时发布
 * 携带切点的隐藏 context 节点（marker 追加于 idle、turn 之外，无轮次位置）。
 * buildViewNode 依赖 Chat 装配器容忍该合成节点形状——私有缝，升级时优先复核。
 */
function rewindMarkerDefinition(): unknown {
  return {
    kind: MARKER_KIND,
    target: 'chat',
    match: {
      'user/message': (event: unknown): { readonly id: string; readonly role: 'start' } | null => {
        const narrowed = isMarkerEvent(event)
        return narrowed === null ? null : { id: narrowed.id, role: 'start' }
      },
    },
    start(_context: unknown, match: unknown): { readonly target: number; readonly marker: number } {
      const event = (match as { readonly event?: MarkerEventLike } | null)?.event
      const sources = event?.sourceEventSeqs
      if (event === undefined || !Array.isArray(sources) || sources.length === 0) {
        throw new Error('rewind-marker start 需要标记事件')
      }
      const marker = typeof event.seq === 'number' ? event.seq : Number.NaN
      const target = sources[0]
      if (typeof target !== 'number' || !Number.isSafeInteger(marker)) {
        throw new Error('rewind-marker start 需要数值切点')
      }
      return { target, marker }
    },
    buildViewNode(context: unknown) {
      const state = (
        context as { readonly state?: { readonly target: number; readonly marker: number } } | null
      )?.state
      if (state === undefined) return null
      const event = (context as { readonly start?: { readonly event?: MarkerEventLike } } | null)?.start
        ?.event
      const id = event?.data?.id
      if (typeof id !== 'string' || id === '') return null
      return {
        key: `${MARKER_KIND.length}:${MARKER_KIND}${id}`,
        kind: 'context',
        id,
        target: 'chat',
        anchorSeq: state.marker,
        location: { kind: 'session' },
        data: {
          seq: state.marker,
          time: typeof event?.seq === 'number' ? event.seq : 0,
          content: [],
          source: { kind: MARKER_SOURCE_KIND },
          producer: { role: 'inject', label: 'dsh-sessions' },
          form: null,
          rewind: { target: state.target, marker: state.marker },
        },
        visibility: 'hidden',
      }
    },
  }
}

/** 包装器与其替换前的原始 create，用于卸载还原与幂等判定。 */
interface PatchRecord {
  readonly original: () => unknown
  readonly wrapper: () => unknown
}
interface InstallState {
  readonly patches: Map<ViewDefinitionLike, PatchRecord>
  cleanup?: () => void
}

/** 安装可见性包装并返回清理函数（幂等：registry 变更 / HMR 重挂均安全）。 */
export function installChatViewVisibility(ctx: VisibilityContext): () => void {
  const installed: InstallState = { patches: new Map() }
  const inject = typeof ctx.inject === 'function' ? ctx.inject : undefined
  if (inject === undefined) {
    installOn(ctx.get('uiConversation') as UiConversationLike | undefined, ctx.sessions, installed)
    return () => {
      installed.cleanup?.()
      installed.cleanup = undefined
    }
  }
  const scope = inject(['uiConversation'], (child) => {
    installOn(child.get('uiConversation') as UiConversationLike | undefined, ctx.sessions, installed)
  })
  return () => {
    installed.cleanup?.()
    installed.cleanup = undefined
    if (typeof scope === 'function') scope()
  }
}

function installOn(
  ui: UiConversationLike | undefined,
  sessions: SessionsLike | undefined,
  installed: InstallState,
): void {
  installed.cleanup?.()
  installed.cleanup = undefined
  if (ui?.views === undefined) return

  // 标记 Definition 必须先于首个 Chat builder 注册，切点节点才已在场。
  let disposeMarker: (() => void) | undefined
  if (ui.events === undefined) return
  disposeMarker = ui.events.register(rewindMarkerDefinition())

  const views = ui.views
  const ensure = (): void => {
    for (const definition of views.entries()) {
      if (definition.target !== 'chat' || typeof definition.create !== 'function') continue
      const current = installed.patches.get(definition)
      const create = definition.create
      if (current !== undefined && create === current.wrapper) continue
      const wrapper = function wrappedChatBuilder(this: unknown): unknown {
        return new RewindVisibilityBuilder(create.call(definition) as BuilderLike)
      }
      const mutable = definition as { create?: () => unknown }
      mutable.create = wrapper
      installed.patches.set(definition, { original: create, wrapper })
      rebuildOpenSessions(ui, sessions)
    }
  }

  let unsubscribe: (() => void) | undefined
  try {
    unsubscribe = views.subscribe?.(ensure)
  } catch {
    // 订阅失败不致命：ensure 已同步执行一次。
  }
  ensure()
  installed.cleanup = () => {
    unsubscribe?.()
    disposeMarker?.()
    for (const [definition, record] of installed.patches) {
      const mutable = definition as { create?: () => unknown }
      if (mutable.create === record.wrapper) mutable.create = record.original
    }
    installed.patches.clear()
    rebuildOpenSessions(ui, sessions)
  }
}

function rebuildOpenSessions(ui: UiConversationLike, sessions: SessionsLike | undefined): void {
  const state = sessions?.list?.getSnapshot()
  if (state === undefined) return
  const ids = new Set([...(state.ids ?? []), ...Object.keys(state.byId ?? {})])
  for (const id of ids) {
    const row = state.byId?.[id]
    const retained = recordOf(row)?.retainedBy
    const retainedAny = retained as Record<string, unknown> | undefined
    if (
      retainedAny === undefined ||
      !Object.values(retainedAny).some((count) => typeof count === 'number' && count > 0)
    ) {
      continue
    }
    try {
      ui.binding?.(id)?.rebuild?.()
    } catch {
      // 单会话重建失败不阻断其余会话。
    }
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/**
 * Chat builder 的结构化包装：转发全部方法、保留原节点对象，只改 `visibility`。
 * 切点集合变化时走整量 `replace`；否则保持构建器的增量 `apply` 路径。
 */
class RewindVisibilityBuilder implements BuilderLike {
  private readonly originals = new Map<string, ChatNodeLike>()
  private derived = new Map<string, ChatNodeLike>()
  private readonly byTurn = new Map<number, Map<string, ChatNodeLike>>()
  private readonly turnProcess = new Map<number, string>()
  private cuts: readonly RewindCut[] = []
  private cutSignature = '[]'
  private lastSignature = '[]'

  constructor(private readonly inner: BuilderLike) {}

  get empty(): unknown {
    return this.inner.empty
  }

  replace(input: BuilderInputLike): unknown {
    this.setAll(input.nodes)
    this.lastSignature = this.cutSignature
    return this.inner.replace({ nodes: this.deriveAll(), timeline: input.timeline, ...changed(input) })
  }

  apply(input: BuilderApplyInputLike): unknown {
    const affected = new Set<number>()
    let markersChanged = false
    for (const node of input.upserts) {
      const previous = this.originals.get(node.key)
      const previousTurn = previous === undefined ? undefined : turnOf(previous)
      const nextTurn = turnOf(node)
      if (previousTurn !== undefined) affected.add(previousTurn)
      if (nextTurn !== undefined) affected.add(nextTurn)
      if ((previous !== undefined && isRewindMarkerNode(previous)) || isRewindMarkerNode(node)) {
        markersChanged = true
      }
      this.setOriginal(node)
    }
    if (markersChanged) this.refreshCuts()
    if (this.cutSignature !== this.lastSignature) {
      this.lastSignature = this.cutSignature
      return this.inner.replace({ nodes: this.deriveAll(), timeline: input.timeline, ...changed(input) })
    }
    const upserts = new Map<string, ChatNodeLike>()
    for (const node of input.upserts) upserts.set(node.key, this.deriveOne(node))
    // turn-process 汇总行在其成员可见性变化时随之隐藏/恢复。
    for (const turn of affected) {
      const processKey = this.turnProcess.get(turn)
      const base = processKey === undefined ? undefined : this.originals.get(processKey)
      if (base === undefined || processKey === undefined) continue
      const next = this.deriveTurnProcess(base, turn, this.deriveOne(base))
      if (this.derived.get(processKey) !== next) upserts.set(processKey, next)
    }
    const list = [...upserts.values()]
    for (const node of list) this.derived.set(node.key, node)
    return this.inner.apply({ upserts: list, timeline: input.timeline, ...changed(input) })
  }

  groupInput(): unknown {
    return this.inner.groupInput?.()
  }

  publish(): void {
    this.inner.publish?.()
  }

  private setAll(nodes: readonly ChatNodeLike[]): void {
    this.originals.clear()
    this.derived.clear()
    this.byTurn.clear()
    this.turnProcess.clear()
    for (const node of nodes) this.setOriginal(node)
    this.refreshCuts()
  }

  private setOriginal(node: ChatNodeLike): void {
    this.unindex(this.originals.get(node.key))
    this.originals.set(node.key, node)
    const turn = turnOf(node)
    if (turn === undefined) return
    const members = this.byTurn.get(turn) ?? new Map<string, ChatNodeLike>()
    members.set(node.key, node)
    this.byTurn.set(turn, members)
    if (node.kind === 'turn-process') this.turnProcess.set(turn, node.key)
  }

  private unindex(previous: ChatNodeLike | undefined): void {
    if (previous === undefined) return
    const turn = turnOf(previous)
    if (turn === undefined) return
    const members = this.byTurn.get(turn)
    if (members === undefined) return
    members.delete(previous.key)
    if (members.size === 0) {
      this.byTurn.delete(turn)
      this.turnProcess.delete(turn)
    } else if (this.turnProcess.get(turn) === previous.key) {
      this.turnProcess.delete(turn)
    }
  }

  private refreshCuts(): void {
    this.cuts = rewindCutsOf([...this.originals.values()])
    this.cutSignature = JSON.stringify(this.cuts.map((cut) => `${cut.target}:${cut.marker}`))
  }

  private deriveAll(): readonly ChatNodeLike[] {
    const derived = new Map<string, ChatNodeLike>()
    for (const node of this.originals.values()) derived.set(node.key, this.deriveOne(node))
    for (const [turn, key] of this.turnProcess) {
      const base = this.originals.get(key)
      if (base === undefined) continue
      derived.set(key, this.deriveTurnProcess(base, turn, this.deriveOne(base)))
    }
    const result = [...derived.values()]
    this.derived = derived
    return result
  }

  private deriveOne(node: ChatNodeLike): ChatNodeLike {
    if (isRewindMarkerNode(node) || spanContains(this.cuts, node.anchorSeq)) return hidden(node)
    return node
  }

  // 窗口内全部成员都被遮蔽时，turn-process 汇总行一并隐藏；窗口不完整（只有
  // 汇总行在场）时不做判断，交由整量 replace 路径重建。
  private deriveTurnProcess(base: ChatNodeLike, turn: number, current: ChatNodeLike): ChatNodeLike {
    if (current.visibility === 'hidden') return current
    const members = this.byTurn.get(turn)
    if (members === undefined || members.size <= 1) return current
    let sawOther = false
    for (const member of members.values()) {
      if (member.key === base.key) continue
      sawOther = true
      if (this.deriveOne(member).visibility !== 'hidden') return current
    }
    return sawOther ? hidden(current) : current
  }
}

function hidden(node: ChatNodeLike): ChatNodeLike {
  return node.visibility === 'hidden' ? node : { ...node, visibility: 'hidden' }
}

function turnOf(node: ChatNodeLike): number | undefined {
  const turn = node.location?.turn?.turn
  return typeof turn === 'number' ? turn : undefined
}

function changed(input: { readonly changedTurns?: readonly number[] }): {
  readonly changedTurns?: readonly number[]
} {
  return input.changedTurns === undefined ? {} : { changedTurns: input.changedTurns }
}

// 类型再导出：可见性包装依赖的节点形状与切点类型（测试用）。
export type { RewindCut, RewindNodeLike as RewindVisibilityNodeLike }
