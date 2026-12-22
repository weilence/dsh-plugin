/** 提交图（VS Code 同款）：每行一段固定高的 SVG 泳道（输入 / 输出泳道、圆弧折线、点样式），行内主题，
 *  右侧作者名 + 引用徽标；点击展开为树形子行——文件变更清单缩进到图宽、节点泳道穿过子行；工作区 / 传出 /
 *  传入是空心环节点（展开看未提交 / 未推送 / 未拉取的变更）。右键菜单检出 / 建分支 / 建标签 / 摘取 / 删除，创建与
 *  删除走弹窗（名称校验、强制删除勾选），结果经宿主壳层常驻 Toast 反馈。悬停卡片内容对齐 VS Code：
 *  引用徽标 → 作者与相对（绝对）时间 → 提交信息 → 变更统计 → 提交号复制。 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Button,
  Checkbox,
  FileTypeIcon,
  IconBranchOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconFilesDiffOutlineRegular,
  IconInspectOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Menu,
  Modal,
  Tooltip,
  writeClipboard,
  useClipboardCopy,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { errMsg } from '@dsh-plugins/shared'
import type {
  GitAction,
  GitCommitFiles,
  GitCommitInfo,
  GitDiffRequest,
  GitDiffSource,
  GitFileChange,
  GitStatusLetter,
  GitWorkingTree,
  GitWorkingTreeFile,
  RefKey,
} from '../shared'
import { readCommitFiles, readSyncChanges } from './api'
import { CloudIcon, TagIcon } from './artwork'
import {
  authorInitials,
  authorTone,
  buildFileTree,
  compareFilePaths,
  groupBadges,
  type BadgeIcon,
  type BadgeMode,
  type FileTreeNode,
  type RefBadge,
} from './commits'
import {
  DETAIL_ROW_HEIGHT,
  describePlaceholder,
  describeRow,
  graphWidth,
  layoutSwimlanes,
  placeCard,
  rowAnchorSpan,
  ROW_HEIGHT,
  type GraphRow,
  type LaneColor,
  type LaneDot,
  type RowShape,
} from './graph'
import type { FileLayout } from './fileLayout'
import type { GitT } from './locales'
import { useAfterMount } from './useAfterMount'
import css from './CommitGraph.module.css'

/** 树状文件清单每级目录的缩进（像素）。 */
const TREE_INDENT = 10
/** 展开节点后「读取中」说明行延迟出现的时间（毫秒）：本机 git 几十毫秒就读完，立刻画提示会闪一下。 */
const LOADING_HINT_DELAY_MS = 200

/** 悬停卡片的 portal 目标：卡片是视口级 fixed 覆盖面，必须挂在 body——留在面板
 *  树内会被 dock 泳道单元的 z-10 层叠上下文封顶，宿主在侧栏左缘的隐形拖拽把手
 *  （8px 全高命中条，z-11，刻意压在右栏之上）会截走侧栏边界上的命中，指针跨过
 *  即触发卡片 mouseleave 整卡收起。挂 body 后以自身 z-index 参与顶层层序（层表
 *  见 CommitGraph.module.css 的 .card）。无 DOM 环境（node 单测）降级原位渲染。 */
const portalTarget = typeof document === 'undefined' ? null : document.body

interface HoverAnchor {
  commit: GitCommitInfo
  pointerX: number
  rowTop: number
  rowBottom: number
}

interface HoverPointerEvent {
  currentTarget: { getBoundingClientRect: () => { top: number; bottom: number } }
  clientX: number
}

/** 指针是否落在子行区（文件变更清单）：该区域不属于行驻留（用户已确认）。 */
const overDetail = (event: { target?: EventTarget | null }): boolean => {
  const target = event.target as Element | null | undefined
  return target !== undefined && target !== null && target.closest('[data-detail]') !== null
}

/** 泳道色键 → 样式类：SVG 元素用 currentColor 取 stroke / fill。 */
const LANE_CLASS: Record<LaneColor, string> = {
  remote: css.cRemote,
  0: css.c0,
  1: css.c1,
  2: css.c2,
  3: css.c3,
}

/** 状态字母是 git 惯用记号（A/D/M/R），跨语言不翻译。 */
const STATUS_LETTER = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R' } as const
const STATUS_CLASS = {
  added: css.statusAdded,
  deleted: css.statusDeleted,
  modified: css.statusModified,
  renamed: css.statusRenamed,
} as const

const letterClass = (letter: GitStatusLetter | null): string =>
  letter === 'A'
    ? css.statusAdded
    : letter === 'D'
      ? css.statusDeleted
      : letter === 'R' || letter === 'C'
        ? css.statusRenamed
        : css.statusModified

/** 工作区文件的两列状态（git 惯用 `XY`，空格表示该列无变更）；未跟踪 `??`、冲突 `U`。 */
function WorkingTreeMarker({ file }: { file: GitWorkingTreeFile }) {
  const untracked = file.untracked
  const conflict = file.staged === 'U' || file.unstaged === 'U'
  const letters = untracked ? '??' : `${file.staged ?? ' '}${file.unstaged ?? ' '}`
  const tone = untracked
    ? css.statusUntracked
    : conflict
      ? css.statusConflict
      : letterClass(file.staged ?? file.unstaged)
  return <span className={`${css.statusWt} ${tone}`}>{letters}</span>
}

/** 文件行的统一形状：提交一个状态字母、工作区两列字母；行数用于悬停统计。 */
interface FileItem {
  path: string
  oldPath?: string
  added?: number
  deleted?: number
  marker: ReactNode
}

type FilesView =
  | { phase: 'loading' }
  | { phase: 'done'; files: readonly GitFileChange[]; source: GitDiffSource }
  | { phase: 'failed'; error: string }

function commitDiffSource(result: GitCommitFiles): GitDiffSource {
  return result.base === undefined
    ? { kind: 'commit', hash: result.hash }
    : { kind: 'commit', hash: result.hash, base: result.base }
}

const commitItems = (files: readonly GitFileChange[]): FileItem[] =>
  files.map((file) => ({
    path: file.path,
    ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
    ...(file.added === undefined ? {} : { added: file.added }),
    ...(file.deleted === undefined ? {} : { deleted: file.deleted }),
    marker: (
      <span className={`${css.status} ${STATUS_CLASS[file.status]}`}>{STATUS_LETTER[file.status]}</span>
    ),
  }))

const workingTreeItems = (tree: GitWorkingTree): FileItem[] =>
  tree.files.map((file) => ({
    path: file.path,
    ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
    marker: <WorkingTreeMarker file={file} />,
  }))

/** 子行的一条：文件（平铺给完整路径、树状只给文件名）或树状目录行（可折叠）。 */
type ChangeRow =
  | { type: 'file'; key: string; item: FileItem; depth: number; showDir: boolean }
  | { type: 'dir'; key: string; path: string; name: string; depth: number; open: boolean }

/** 展开节点的子行清单：平铺按 compareFilePaths 排序；树状由 buildFileTree 逐级展开（折叠目录不列其下文件）。 */
function flattenChanges(
  items: readonly FileItem[],
  layout: FileLayout,
  collapsed: ReadonlySet<string>,
): ChangeRow[] {
  if (layout === 'flat') {
    return [...items]
      .sort((one, other) => compareFilePaths(one.path, other.path))
      .map((item) => ({ type: 'file' as const, key: item.path, item, depth: 0, showDir: true }))
  }
  const rows: ChangeRow[] = []
  const walk = (nodes: readonly FileTreeNode<FileItem>[], depth: number): void => {
    for (const node of nodes) {
      if (node.kind === 'file') {
        rows.push({ type: 'file', key: node.file.path, item: node.file, depth, showDir: false })
        continue
      }
      const open = !collapsed.has(node.path)
      rows.push({ type: 'dir', key: `dir:${node.path}`, path: node.path, name: node.name, depth, open })
      if (open) walk(node.children, depth + 1)
    }
  }
  walk(buildFileTree(items), 0)
  return rows
}

/** 路径拆成目录（含末尾 `/`，根目录为空串）与文件名。 */
function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/')
  return slash === -1
    ? { dir: '', name: path }
    : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

function Avatar({ name, email }: { name: string; email: string }) {
  return (
    <span className={css.avatar} data-tone={authorTone(email)} aria-hidden="true">
      {authorInitials(name)}
    </span>
  )
}

/** 徽标图标按种类取：分支用官方图标，远端 / 标签自绘（官方图标集没有）。 */
function badgeIcon(icon: BadgeIcon): ReactNode {
  if (icon === 'branch') return <IconBranchOutlineRegular size={12} />
  return icon === 'remote' ? <CloudIcon /> : <TagIcon />
}

interface CommitRef {
  key: RefKey
  name: string
  icon: BadgeIcon
  tone: 'head' | 'remote' | undefined
}

/** 提交的引用清单：徽标右键菜单与悬停卡片的引用药丸共用；着色规则与 groupBadges 一致。 */
function commitRefs(commit: GitCommitInfo, upstream: string | undefined): CommitRef[] {
  const tone = (kind: BadgeIcon, name: string): 'head' | 'remote' | undefined =>
    kind === 'branch' && name === commit.headBranch
      ? 'head'
      : kind === 'remote' && name === upstream
        ? 'remote'
        : undefined
  return [
    ...commit.branches.map((name) => ({
      key: `branch/${name}` as RefKey,
      name,
      icon: 'branch' as const,
      tone: tone('branch', name),
    })),
    ...commit.remotes.map((name) => ({
      key: `remote/${name}` as RefKey,
      name,
      icon: 'remote' as const,
      tone: tone('remote', name),
    })),
    ...commit.tags.map((name) => ({
      key: `tag/${name}` as RefKey,
      name,
      icon: 'tag' as const,
      tone: undefined,
    })),
  ]
}

/** 一个引用徽标：完整徽标带名字，分组徽标带计数；只有完整徽标对应唯一引用，可带右键菜单。 */
function Badge({
  badge,
  label,
  onContextMenu,
}: {
  badge: RefBadge
  label: string
  onContextMenu?: (event: MouseEvent) => void
}) {
  const tone = badge.tone === 'head' ? css.badgeHead : badge.tone === 'remote' ? css.badgeRemote : undefined
  return (
    <span className={`${css.badge} ${tone ?? ''}`} aria-label={label} onContextMenu={onContextMenu}>
      {badgeIcon(badge.icon)}
      {badge.name ?? (badge.count > 1 ? badge.count : null)}
    </span>
  )
}

/** 右键菜单的目标（不含指针坐标）：提交行，或某个具体引用（完整徽标）。 */
type MenuTargetBase =
  { kind: 'node'; commit: GitCommitInfo } | { kind: 'ref'; ref: { key: RefKey; name: string } }
type MenuTarget = MenuTargetBase & { x: number; y: number }

/** 名称输入弹窗的目标。 */
interface NameTarget {
  kind: 'branch' | 'tag'
  hash: string
}

/** 删除确认弹窗的目标。 */
interface DeleteTarget {
  key: RefKey
  name: string
  force: boolean
}

const refKind = (key: RefKey): 'branch' | 'remote' | 'tag' =>
  key.slice(0, key.indexOf('/')) as 'branch' | 'remote' | 'tag'

/** 节点圆的类名：.dot 挂悬停 / 展开放大；fill 与 stroke 各挂自己的类——底色盘 / 行高亮色调（fill）与泳道色描边互不干扰。 */
function dotClass(dot: LaneDot): string {
  const fill =
    dot.fill === 'background' ? css.dotBackground : dot.fill === 'tint' ? css.dotTint : LANE_CLASS[dot.fill]
  const stroke = dot.stroke === 'none' ? null : LANE_CLASS[dot.stroke]
  const paint = stroke === null || stroke === fill ? fill : `${fill} ${stroke}`
  return `${css.dot} ${paint}`
}

/** 泳道 SVG：几何来自 describeRow / describePlaceholder 纯函数。 */
function LaneSvg({ shape, className }: { shape: RowShape; className: string }) {
  return (
    <svg className={className} width={shape.width} height={shape.height} aria-hidden="true">
      {shape.paths.map((path, index) => (
        <path
          key={index}
          d={path.d}
          className={LANE_CLASS[path.color]}
          stroke="currentColor"
          strokeWidth={path.width}
          fill="none"
          strokeLinecap="round"
        />
      ))}
      {shape.dots.map((dot, index) => (
        <circle
          key={index}
          cx={dot.cx}
          cy={dot.cy}
          r={dot.r}
          className={dotClass(dot)}
          fill="currentColor"
          stroke={dot.stroke === 'none' ? undefined : 'currentColor'}
          strokeWidth={dot.strokeWidth || undefined}
          strokeDasharray={dot.dash}
        />
      ))}
    </svg>
  )
}

/** 右键菜单条目（官方 Menu 的数据行）：VS Code 的提交 / 引用两组菜单。 */
function menuItems(target: MenuTarget, t: GitT): MenuEntry[] {
  if (target.kind === 'ref') {
    return [
      { id: 'checkoutRef', label: t('action.checkout') },
      { type: 'separator', id: 'sep' },
      {
        id: 'deleteRef',
        label:
          refKind(target.ref.key) === 'tag'
            ? t('action.deleteTag')
            : refKind(target.ref.key) === 'remote'
              ? t('action.deleteRemoteBranch')
              : t('action.deleteBranch'),
        icon: <IconTrashOutlineRegular size={14} />,
        danger: true,
      },
    ]
  }
  return [
    { id: 'checkoutDetached', label: t('action.checkoutDetached') },
    { id: 'createBranch', label: t('action.createBranch'), icon: <IconPlusOutlineRegular size={14} /> },
    { id: 'createTag', label: t('action.createTag'), icon: <IconPlusOutlineRegular size={14} /> },
    { id: 'cherryPick', label: t('action.cherryPick') },
    { type: 'separator', id: 'sep' },
    { id: 'copyHash', label: t('action.copyHash'), icon: <IconCopyOutlineRegular size={14} /> },
    { id: 'copySubject', label: t('action.copySubject'), icon: <IconCopyOutlineRegular size={14} /> },
  ]
}

/** 提交号复制按钮：写入剪贴板，成功后短暂显示「已复制」。 */
function CopyHashButton({ hash, t }: { hash: string; t: GitT }) {
  const { copied, onCopy } = useClipboardCopy(hash)
  return (
    <Button variant="ghost" size="sm" className={css.copyButton} onClick={onCopy}>
      {copied ? <IconCheckOutlineRegular size={12} /> : <IconCopyOutlineRegular size={12} />}
      {copied ? t('card.copied') : t('card.copyHash')}
      <code className={css.cardHash}>{hash.slice(0, 7)}</code>
    </Button>
  )
}

/**
 * 泳道提交图。展开按需读取文件变更并缓存（失败可重试，切换仓库清空）；传入 / 传出节点读同步差异。
 * 悬停驻留可配置延时后在行缘之外弹出提交卡片（定位与显隐规则见 docs/history.md）。
 */
export function CommitGraph({
  repo,
  commits,
  head,
  upstream,
  ahead,
  behind,
  workingTree,
  badges,
  showIncoming,
  showOutgoing,
  fileLayout,
  hoverDelayMs,
  hasMore,
  loadingMore,
  onLoadMore,
  onClearFilters,
  filtering,
  onOpenFile,
  onOpenDiff,
  runAction,
  notify,
  t,
  formatTime,
  formatRelative,
}: {
  repo: string
  commits: readonly GitCommitInfo[]
  head: string | null
  upstream: string | undefined
  ahead: number | undefined
  behind: number | undefined
  workingTree: GitWorkingTree | undefined
  badges: BadgeMode
  showIncoming: boolean
  showOutgoing: boolean
  fileLayout: FileLayout
  hoverDelayMs: number
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onClearFilters: () => void
  /** 搜索词或引用筛选生效中：无结果时给「清除筛选」入口。 */
  filtering: boolean
  /** 在工作区文件中打开该路径。 */
  onOpenFile: (path: string) => void
  /** 在右侧栏打开该文件的差异标签。 */
  onOpenDiff: (request: GitDiffRequest) => void
  /** 执行写操作，失败抛出带原因的错误；成功后由调用方刷新。 */
  runAction: (action: GitAction) => Promise<void>
  /** 一次性反馈（成功 / 失败），由宿主壳层常驻显示点播成横幅。 */
  notify: (text: string) => void
  t: GitT
  formatTime: (timestampMs: number) => string
  formatRelative: (timestampMs: number) => string
}) {
  const rows = useMemo(
    () =>
      layoutSwimlanes(commits, {
        head,
        upstream,
        ahead,
        behind,
        workingTree: workingTree !== undefined,
        showIncoming,
        showOutgoing,
      }),
    [commits, head, upstream, ahead, behind, workingTree, showIncoming, showOutgoing],
  )
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [filesCache, setFilesCache] = useState<ReadonlyMap<string, FilesView>>(new Map())
  const [syncCache, setSyncCache] = useState<Partial<Record<'incoming' | 'outgoing', FilesView>>>({})
  const requested = useRef<ReadonlySet<string>>(new Set())
  // 仓库代际：换仓后在途的文件 / 同步请求结果作废，不落进新仓库的缓存
  const repoEpoch = useRef(0)
  const [hover, setHover] = useState<HoverAnchor | null>(null)
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerRef = useRef<{ x: number; rowTop: number; rowBottom: number }>({
    x: 0,
    rowTop: 0,
    rowBottom: 0,
  })
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [nameTarget, setNameTarget] = useState<NameTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    repoEpoch.current += 1
    requested.current = new Set()
    setFilesCache(new Map())
    setSyncCache({})
    setExpanded(new Set())
    setCollapsed(new Set())
    setMenu(null)
    setNameTarget(null)
    setDeleteTarget(null)
    // 首次挂载也走一遍重置（与换仓同一套语义）
  }, [repo])

  /** 按需读取某提交的文件变更：同一提交只读一次；失败不驻留缓存，重新展开 / 悬停即重试。 */
  const ensureFiles = useCallback(
    (hash: string): void => {
      if (requested.current.has(hash)) return
      requested.current = new Set(requested.current).add(hash)
      const epoch = repoEpoch.current
      setFilesCache((cache) => new Map(cache).set(hash, { phase: 'loading' }))
      readCommitFiles(repo, hash, new AbortController().signal)
        .then((result) => {
          if (epoch !== repoEpoch.current) return
          setFilesCache((cache) =>
            new Map(cache).set(hash, {
              phase: 'done',
              files: result.files,
              source: commitDiffSource(result),
            }),
          )
        })
        .catch((error: unknown) => {
          if (epoch !== repoEpoch.current) return
          requested.current = new Set([...requested.current].filter((entry) => entry !== hash))
          setFilesCache((cache) => new Map(cache).set(hash, { phase: 'failed', error: errMsg(error) }))
        })
    },
    [repo],
  )

  /** 传入 / 传出节点的差异清单：同一方向只读一次（失败可重试）。 */
  const ensureSync = useCallback(
    (direction: 'incoming' | 'outgoing'): void => {
      if (upstream === undefined) return
      const epoch = repoEpoch.current
      setSyncCache((cache) => ({ ...cache, [direction]: { phase: 'loading' } }))
      readSyncChanges(repo, { direction, upstream }, new AbortController().signal)
        .then((result) => {
          if (epoch !== repoEpoch.current) return
          setSyncCache((cache) => ({
            ...cache,
            [direction]: {
              phase: 'done',
              files: result.files,
              source: commitDiffSource(result),
            },
          }))
        })
        .catch((error: unknown) => {
          if (epoch !== repoEpoch.current) return
          setSyncCache((cache) => ({ ...cache, [direction]: { phase: 'failed', error: errMsg(error) } }))
        })
    },
    [repo, upstream],
  )

  // 悬停也拉取：半秒即触发，点击展开时多半已就绪
  useEffect(() => {
    if (hover !== null) ensureFiles(hover.commit.hash)
  }, [hover, ensureFiles])

  useLayoutEffect(() => {
    if (hover === null) {
      setCardPos(null)
      return
    }
    const element = cardRef.current
    if (element === null) return
    setCardPos(
      placeCard(
        hover.pointerX,
        hover.rowTop,
        hover.rowBottom,
        element.offsetWidth,
        element.offsetHeight,
        window.innerWidth,
        window.innerHeight,
      ),
    )
  }, [hover])

  const cancelHover = (): void => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
    setHover(null)
  }

  useEffect(() => cancelHover, [])

  // 卡片只属于一次驻留：同行已有卡片原样保留；驻留进行中只跟踪锚点（mousemove 高频，重置计时会让弹出永不到来）
  const scheduleHover = (commit: GitCommitInfo, event: HoverPointerEvent): void => {
    pointerRef.current = {
      x: event.clientX,
      ...rowAnchorSpan(event.currentTarget.getBoundingClientRect().top),
    }
    if (hover !== null && hover.commit.hash === commit.hash) return
    if (hoverTimer.current !== null) return
    cancelHover()
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null
      setHover({
        commit,
        pointerX: pointerRef.current.x,
        rowTop: pointerRef.current.rowTop,
        rowBottom: pointerRef.current.rowBottom,
      })
    }, hoverDelayMs)
  }

  const toggle = (row: GraphRow): void => {
    cancelHover()
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(row.key)) next.delete(row.key)
      else next.add(row.key)
      return next
    })
    if (row.kind === 'incoming' || row.kind === 'outgoing') ensureSync(row.kind)
    else if (row.commit !== null) ensureFiles(row.commit.hash)
  }

  /** 写操作：成功即通知；失败原因抛给调用处（行内或通知）。 */
  const execute = async (action: GitAction, successText: string): Promise<void> => {
    setBusy(true)
    try {
      await runAction(action)
      notify(successText)
    } finally {
      setBusy(false)
    }
  }

  const menuSelect = async (id: string): Promise<void> => {
    const target = menu
    setMenu(null)
    if (target === null) return
    try {
      if (target.kind === 'ref') {
        if (id === 'checkoutRef') {
          await execute(
            { type: 'checkoutRef', ref: target.ref.key },
            t('toast.checkedOut', { target: target.ref.name }),
          )
        } else if (id === 'deleteRef') {
          setDeleteTarget({ key: target.ref.key, name: target.ref.name, force: false })
        }
        return
      }
      const { commit } = target
      const short = commit.hash.slice(0, 7)
      switch (id) {
        case 'checkoutDetached':
          await execute(
            { type: 'checkoutDetached', hash: commit.hash },
            t('toast.checkedOut', { target: short }),
          )
          return
        case 'createBranch':
          setNameTarget({ kind: 'branch', hash: commit.hash })
          return
        case 'createTag':
          setNameTarget({ kind: 'tag', hash: commit.hash })
          return
        case 'cherryPick':
          await execute({ type: 'cherryPick', hash: commit.hash }, t('toast.cherryPicked', { hash: short }))
          return
        case 'copyHash':
          await writeClipboard(commit.hash)
          return
        case 'copySubject':
          await writeClipboard([commit.subject, commit.body].filter((part) => part.length > 0).join('\n\n'))
          return
      }
    } catch (error) {
      notify(t('toast.failed', { error: errMsg(error) }))
    }
  }

  const openMenu = (event: MouseEvent, target: MenuTargetBase): void => {
    event.preventDefault()
    cancelHover()
    setMenu({ ...target, x: event.clientX, y: event.clientY })
  }

  /** 节点能否展开：提交总能（没有变更时说明），工作区要有变更，传出 / 传入要有对应计数。 */
  const canExpand = (row: GraphRow): boolean =>
    row.commit !== null
      ? true
      : row.kind === 'working-tree'
        ? (workingTree?.files.length ?? 0) > 0
        : ((row.kind === 'outgoing' ? ahead : behind) ?? 0) > 0

  /** 展开节点的子行数据：工作区直接用状态里的清单，提交用缓存，传入 / 传出去重后映射。 */
  const itemsFor = (
    row: GraphRow,
  ): { view: FilesView | undefined; items: FileItem[] | null; source: GitDiffSource | undefined } => {
    if (row.kind === 'working-tree')
      return {
        view: { phase: 'done', files: [], source: { kind: 'working' } },
        items: workingTreeItems(workingTree!),
        source: { kind: 'working' },
      }
    if (row.commit !== null) {
      const view = filesCache.get(row.key)
      return {
        view,
        items: view?.phase === 'done' ? commitItems(view.files) : null,
        source: view?.phase === 'done' ? view.source : undefined,
      }
    }
    const view = syncCache[row.kind as 'incoming' | 'outgoing']
    return {
      view,
      items: view?.phase === 'done' ? commitItems(view.files) : null,
      source: view?.phase === 'done' ? view.source : undefined,
    }
  }

  const hoverFiles = hover === null ? undefined : filesCache.get(hover.commit.hash)
  const hoverSummary =
    hoverFiles?.phase === 'done'
      ? {
          count: hoverFiles.files.length,
          added: hoverFiles.files.reduce((total, file) => total + (file.added ?? 0), 0),
          deleted: hoverFiles.files.reduce((total, file) => total + (file.deleted ?? 0), 0),
        }
      : null

  const card =
    hover === null ? null : (
      <div
        ref={cardRef}
        className={css.card}
        style={cardPos ?? { visibility: 'hidden' }}
        role="tooltip"
        data-hover-card=""
        onMouseLeave={(event) => {
          const next = event.relatedTarget as Element | null
          if (next !== null && next.closest(`[data-hash="${hover.commit.hash}"]`) !== null) return
          cancelHover()
        }}
      >
        {commitRefs(hover.commit, upstream).length > 0 && (
          <p className={css.cardRefs}>
            {commitRefs(hover.commit, upstream).map((ref) => (
              <span
                key={ref.key}
                className={`${css.badge} ${ref.tone === 'head' ? css.badgeHead : ref.tone === 'remote' ? css.badgeRemote : ''}`}
              >
                {badgeIcon(ref.icon)}
                {ref.name}
              </span>
            ))}
          </p>
        )}
        <p className={css.cardHead}>
          <Avatar name={hover.commit.authorName} email={hover.commit.authorEmail} />
          <span className={css.cardAuthor}>{hover.commit.authorName}</span>
          <span className={css.cardTime}>
            {formatRelative(hover.commit.timestamp * 1000)} ({formatTime(hover.commit.timestamp * 1000)})
          </span>
        </p>
        <p className={css.cardSubject}>{hover.commit.subject}</p>
        {hover.commit.body.length > 0 && <p className={css.cardBody}>{hover.commit.body}</p>}
        <div className={css.cardFooter}>
          {hoverSummary !== null && hoverSummary.count > 0 && (
            <span className={css.cardSummary}>
              {t('log.summary', {
                count: hoverSummary.count,
                added: hoverSummary.added,
                deleted: hoverSummary.deleted,
              })}
            </span>
          )}
          <CopyHashButton hash={hover.commit.hash} t={t} />
        </div>
      </div>
    )

  return (
    <div className={css.wrap}>
      <ul
        className={css.commits}
        style={
          {
            '--dsh-git-row-height': `${ROW_HEIGHT}px`,
            '--dsh-git-detail-row-height': `${DETAIL_ROW_HEIGHT}px`,
          } as CSSProperties
        }
        onScroll={(event) => {
          cancelHover()
          const element = event.currentTarget
          if (
            hasMore &&
            !loadingMore &&
            element.scrollTop + element.clientHeight >= element.scrollHeight - 40
          )
            onLoadMore()
        }}
      >
        {rows.length === 0 && filtering && (
          <li className={css.noMatch}>
            <span>{t('log.noMatch')}</span>
            <Button variant="ghost" size="sm" onClick={onClearFilters}>
              {t('log.clearFilters')}
            </Button>
          </li>
        )}
        {rows.map((row) => {
          const open = expanded.has(row.key) && canExpand(row)
          const { view, items, source } = open
            ? itemsFor(row)
            : { view: undefined, items: null, source: undefined }
          const changeRows = items === null ? [] : flattenChanges(items, fileLayout, collapsed)
          const indent = graphWidth(Math.max(row.input.length, row.output.length))
          const placeholder = describePlaceholder(row.output, row.lane)
          const commit = row.commit
          const refs = commit === null ? [] : commitRefs(commit, upstream)
          return (
            <Fragment key={row.key}>
              <li
                className={css.node}
                data-kind={row.kind}
                data-hash={commit?.hash}
                data-detail-node=""
                role={canExpand(row) ? 'button' : undefined}
                tabIndex={canExpand(row) ? 0 : undefined}
                aria-expanded={canExpand(row) ? open : undefined}
                onClick={(event) => {
                  if (canExpand(row)) toggle(row)
                }}
                onMouseDown={(event) => {
                  // 按下即预取：按下到松开的一百来毫秒够本机 git 读完，展开时多半已有数据
                  if (event.button === 0 && commit !== null) ensureFiles(commit.hash)
                }}
                onContextMenu={
                  commit === null ? undefined : (event) => openMenu(event, { kind: 'node', commit })
                }
                onKeyDown={(event) => {
                  if (!canExpand(row) || (event.key !== 'Enter' && event.key !== ' ')) return
                  event.preventDefault()
                  toggle(row)
                }}
                onMouseEnter={(event) => {
                  if (commit === null) return
                  scheduleHover(commit, event)
                }}
                onMouseMove={(event) => {
                  if (commit === null) return
                  scheduleHover(commit, event)
                }}
                onMouseLeave={(event) => {
                  const next = event.relatedTarget as Element | null
                  if (next !== null && next.closest('[data-hover-card]') !== null) return
                  cancelHover()
                }}
              >
                <LaneSvg shape={describeRow(row, open)} className={css.graph} />
                <span className={css.label}>
                  {commit !== null ? (
                    <>
                      <span className={css.subject}>{commit.subject}</span>
                      <span className={css.meta}>
                        <span className={css.author}>{commit.authorName}</span>
                        {badges !== 'off' && (
                          <span className={css.badges}>
                            {groupBadges(commit, upstream, badges).map((badge, index) => {
                              const ref =
                                badge.name === undefined
                                  ? undefined
                                  : refs.find(
                                      (entry) => entry.name === badge.name && entry.icon === badge.icon,
                                    )
                              return (
                                <Badge
                                  key={index}
                                  badge={badge}
                                  label={
                                    badge.name ??
                                    t('badge.group', {
                                      count: badge.count,
                                      kind: t(
                                        badge.icon === 'branch'
                                          ? 'badge.kindBranch'
                                          : badge.icon === 'remote'
                                            ? 'badge.kindRemote'
                                            : 'badge.kindTag',
                                      ),
                                    })
                                  }
                                  onContextMenu={
                                    ref === undefined
                                      ? undefined
                                      : (event) =>
                                          openMenu(event, {
                                            kind: 'ref',
                                            ref: { key: ref.key, name: ref.name },
                                          })
                                  }
                                />
                              )
                            })}
                          </span>
                        )}
                      </span>
                    </>
                  ) : row.kind === 'working-tree' ? (
                    <>
                      <span className={css.subject}>{t('wt.title')}</span>
                      <WorkingTreeMeta tree={workingTree!} t={t} />
                    </>
                  ) : (
                    <>
                      <span className={css.subject}>
                        {t(row.kind === 'outgoing' ? 'node.outgoing' : 'node.incoming')}
                      </span>
                      <span className={css.meta}>
                        {t('node.commitCount', {
                          count: row.kind === 'outgoing' ? (ahead ?? 0) : (behind ?? 0),
                        })}
                      </span>
                    </>
                  )}
                </span>
              </li>
              {open &&
                (view === undefined || view.phase === 'loading' ? (
                  <LoadingLine indent={indent} placeholder={placeholder} t={t} />
                ) : view.phase === 'failed' ? (
                  <NoteLine indent={indent} placeholder={placeholder} role="alert">
                    {view.error}
                  </NoteLine>
                ) : items === null || source === undefined || changeRows.length === 0 ? (
                  <NoteLine indent={indent} placeholder={placeholder}>
                    {t('log.noFiles')}
                  </NoteLine>
                ) : (
                  changeRows.map((change) => (
                    <ChangeLine
                      key={change.key}
                      change={change}
                      indent={indent}
                      placeholder={placeholder}
                      t={t}
                      repo={repo}
                      source={source}
                      onOpenFile={onOpenFile}
                      onOpenDiff={onOpenDiff}
                      onToggleDir={() =>
                        setCollapsed((current) => {
                          const next = new Set(current)
                          if (change.type !== 'dir') return next
                          if (next.has(change.path)) next.delete(change.path)
                          else next.add(change.path)
                          return next
                        })
                      }
                    />
                  ))
                ))}
            </Fragment>
          )
        })}
        {loadingMore && (
          <li className={css.loadMore} role="status">
            {t('log.loadingMore')}
          </li>
        )}
      </ul>
      {menu !== null && (
        <Menu
          open
          contextual
          portal
          anchorPoint={{ x: menu.x, y: menu.y }}
          anchor={<span className={css.menuAnchor} />}
          items={menuItems(menu, t)}
          onSelect={(id) => void menuSelect(id)}
          onClose={() => setMenu(null)}
        />
      )}
      <NameDialog
        target={nameTarget}
        busy={busy}
        onClose={() => setNameTarget(null)}
        onSubmit={async (name): Promise<string | undefined> => {
          if (nameTarget === null) return undefined
          try {
            await runAction(
              nameTarget.kind === 'branch'
                ? { type: 'createBranch', name, hash: nameTarget.hash }
                : { type: 'createTag', name, hash: nameTarget.hash },
            )
          } catch (error) {
            return errMsg(error)
          }
          notify(t(nameTarget.kind === 'branch' ? 'toast.branchCreated' : 'toast.tagCreated', { name }))
          setNameTarget(null)
          return undefined
        }}
        t={t}
      />
      <DeleteDialog
        target={deleteTarget}
        busy={busy}
        onChange={setDeleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async (): Promise<string | undefined> => {
          if (deleteTarget === null) return undefined
          try {
            await runAction({ type: 'deleteRef', ref: deleteTarget.key, force: deleteTarget.force })
          } catch (error) {
            return errMsg(error)
          }
          notify(t('toast.deleted', { name: deleteTarget.name }))
          setDeleteTarget(null)
          return undefined
        }}
        t={t}
      />
      {card !== null && (portalTarget !== null ? createPortal(card, portalTarget) : card)}
    </div>
  )
}

/** 工作区节点的摘要：文件数、冲突、领先落后与上游。 */
function WorkingTreeMeta({ tree, t }: { tree: GitWorkingTree; t: GitT }) {
  const conflicts = tree.files.filter((file) => file.staged === 'U' || file.unstaged === 'U').length
  return (
    <span className={css.meta}>
      {tree.files.length > 0 ? (
        <>
          <span>{t('wt.files', { count: tree.files.length })}</span>
          {conflicts > 0 && (
            <span className={css.statusConflict}>{t('wt.conflicts', { count: conflicts })}</span>
          )}
        </>
      ) : (
        <span>{t('wt.clean')}</span>
      )}
      {tree.ahead !== undefined && tree.behind !== undefined && (
        <span aria-label={t('wt.aheadBehind', { ahead: tree.ahead, behind: tree.behind })}>
          <span className={css.wtAhead}>{`↑${tree.ahead}`}</span>{' '}
          <span className={css.wtBehind}>{`↓${tree.behind}`}</span>
        </span>
      )}
      {tree.upstream !== undefined && <span className={css.wtUpstream}>{tree.upstream}</span>}
    </span>
  )
}

/** 子行里的说明行（读取中 / 失败 / 无变更）：同样带泳道占位与缩进。 */
function NoteLine({
  indent,
  placeholder,
  role,
  children,
}: {
  indent: number
  placeholder: RowShape
  role?: 'status' | 'alert'
  children: ReactNode
}) {
  return (
    <li className={css.change} data-detail="" style={{ paddingInlineStart: indent }}>
      <LaneSvg shape={placeholder} className={css.placeholder} />
      <span className={css.filesNote} role={role}>
        {children}
      </span>
    </li>
  )
}

/** 展开节点的「读取中」说明行：挂载超过 LOADING_HINT_DELAY_MS 才出现——等待期间行已高亮，点击的反馈不缺。 */
function LoadingLine({ indent, placeholder, t }: { indent: number; placeholder: RowShape; t: GitT }) {
  return useAfterMount(LOADING_HINT_DELAY_MS) ? (
    <NoteLine indent={indent} placeholder={placeholder} role="status">
      {t('log.filesLoading')}
    </NoteLine>
  ) : null
}

/** 子行：泳道占位在左、内容缩进到图宽；文件行悬停给增删统计（二进制给说明）。 */
function ChangeLine({
  change,
  indent,
  placeholder,
  t,
  repo,
  source,
  onOpenFile,
  onOpenDiff,
  onToggleDir,
}: {
  change: ChangeRow
  indent: number
  placeholder: RowShape
  t: GitT
  repo: string
  source: GitDiffSource
  onOpenFile: (path: string) => void
  onOpenDiff: (request: GitDiffRequest) => void
  onToggleDir: () => void
}) {
  if (change.type === 'dir') {
    return (
      <li
        className={css.change}
        data-detail=""
        style={{ paddingInlineStart: indent + change.depth * TREE_INDENT }}
      >
        <LaneSvg shape={placeholder} className={css.placeholder} />
        <button type="button" className={css.dirRow} aria-expanded={change.open} onClick={onToggleDir}>
          {change.open ? (
            <IconChevronDownOutlineRegular size={12} />
          ) : (
            <IconChevronRightOutlineRegular size={12} />
          )}
          <FileTypeIcon kind="folder" size={12} className={css.fileIcon} />
          <span className={css.fileName}>{change.name}</span>
        </button>
      </li>
    )
  }
  const { item } = change
  const stats =
    item.added === undefined && item.deleted === undefined
      ? t('file.binary')
      : [
          item.added === undefined ? null : t('file.insertions', { count: item.added }),
          item.deleted === undefined ? null : t('file.deletions', { count: item.deleted }),
        ]
          .filter((part): part is string => part !== null)
          .join('，')
  return (
    <li
      className={css.change}
      data-detail=""
      style={{ paddingInlineStart: indent + (change.depth + 1) * TREE_INDENT }}
    >
      <LaneSvg shape={placeholder} className={css.placeholder} />
      <FileTypeIcon path={item.path} size={12} className={css.fileIcon} />
      {item.marker}
      <Tooltip label={stats} portal>
        <span className={css.fileName}>
          {change.showDir ? (
            <PathLabel path={item.path} oldPath={item.oldPath} />
          ) : item.oldPath === undefined ? (
            splitPath(item.path).name
          ) : (
            `${splitPath(item.oldPath).name} → ${splitPath(item.path).name}`
          )}
        </span>
      </Tooltip>
      <span className={css.fileActions}>
        <Tooltip label={t('file.openInSidebar')} portal>
          <button
            type="button"
            className={css.fileAction}
            aria-label={t('file.openInSidebar')}
            onClick={() => onOpenFile(item.path)}
          >
            <IconInspectOutlineRegular size={14} />
          </button>
        </Tooltip>
        <Tooltip label={t('file.openDiff')} portal>
          <button
            type="button"
            className={css.fileAction}
            aria-label={t('file.openDiff')}
            onClick={() =>
              onOpenDiff({
                repo,
                path: item.path,
                ...(item.oldPath === undefined ? {} : { oldPath: item.oldPath }),
                source,
              })
            }
          >
            <IconFilesDiffOutlineRegular size={14} />
          </button>
        </Tooltip>
      </span>
    </li>
  )
}

/** 平铺模式的路径文案：目录部分淡色、文件名正常色；重命名 旧 → 新。 */
function PathLabel({ path, oldPath }: { path: string; oldPath?: string }) {
  const current = splitPath(path)
  if (oldPath === undefined)
    return (
      <>
        <span className={css.fileDir}>{current.dir}</span>
        {current.name}
      </>
    )
  const previous = splitPath(oldPath)
  return (
    <>
      <span className={css.fileDir}>{previous.dir}</span>
      {previous.name}
      <span className={css.fileDir}> → </span>
      <span className={css.fileDir}>{current.dir}</span>
      {current.name}
    </>
  )
}

/** 创建分支 / 标签的名称弹窗：名称必填；git 拒绝的名称与服务端错误都行内显示，弹窗保持打开可重试。 */
function NameDialog({
  target,
  busy,
  onClose,
  onSubmit,
  t,
}: {
  target: NameTarget | null
  busy: boolean
  onClose: () => void
  /** 返回失败原因（行内显示），成功返回 undefined 并由调用方关闭弹窗。 */
  onSubmit: (name: string) => Promise<string | undefined>
  t: GitT
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (target !== null) {
      setName('')
      setError(null)
    }
  }, [target])
  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (trimmed.length === 0) {
      setError(t('dialog.nameRequired'))
      return
    }
    const failure = await onSubmit(trimmed)
    if (failure !== undefined) setError(failure)
  }
  const tag = target?.kind === 'tag'
  return (
    <Modal
      open={target !== null}
      onClose={() => {
        if (!busy) onClose()
      }}
      title={tag ? t('dialog.createTagTitle') : t('dialog.createBranchTitle')}
      closeLabel={t('dialog.close')}
      description={
        target === null
          ? undefined
          : t(tag ? 'dialog.createTagHint' : 'dialog.createBranchHint', { hash: target.hash.slice(0, 7) })
      }
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('dialog.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || name.trim().length === 0} onClick={submit}>
            {t('dialog.create')}
          </Button>
        </>
      }
    >
      <div className={css.field}>
        <Input
          data-modal-autofocus=""
          aria-label={tag ? t('dialog.tagName') : t('dialog.branchName')}
          placeholder={tag ? t('dialog.tagName') : t('dialog.branchName')}
          value={name}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : 'dsh-git-name-error'}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
        {error !== null && (
          <p id="dsh-git-name-error" className={css.fieldError} role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

/** 删除确认：本地分支可勾选强制删除（未合并也删）；失败原因行内显示，弹窗保持打开。 */
function DeleteDialog({
  target,
  busy,
  onChange,
  onClose,
  onConfirm,
  t,
}: {
  target: DeleteTarget | null
  busy: boolean
  onChange: (next: DeleteTarget) => void
  onClose: () => void
  /** 返回失败原因（行内显示），成功返回 undefined 并由调用方关闭弹窗。 */
  onConfirm: () => Promise<string | undefined>
  t: GitT
}) {
  const [error, setError] = useState<string | null>(null)
  const kind = target === null ? 'branch' : refKind(target.key)
  return (
    <Modal
      open={target !== null}
      onClose={() => {
        if (!busy) onClose()
      }}
      tone="warning"
      title={
        kind === 'tag'
          ? t('confirm.deleteTagTitle')
          : kind === 'remote'
            ? t('confirm.deleteRemoteTitle')
            : t('confirm.deleteBranchTitle')
      }
      closeLabel={t('dialog.close')}
      description={
        target === null
          ? undefined
          : t(
              kind === 'tag'
                ? 'confirm.deleteTagBody'
                : kind === 'remote'
                  ? 'confirm.deleteRemoteBody'
                  : 'confirm.deleteBranchBody',
              {
                name: target.name,
              },
            )
      }
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('dialog.cancel')}
          </Button>
          <Button
            variant="primary"
            className={css.dangerButton}
            disabled={busy}
            onClick={async () => {
              setError((await onConfirm()) ?? null)
            }}
          >
            {t('confirm.delete')}
          </Button>
        </>
      }
    >
      {kind === 'branch' && target !== null && (
        <Checkbox
          checked={target.force}
          onChange={(next) => onChange({ ...target, force: next })}
          label={t('confirm.force')}
          disabled={busy}
        />
      )}
      {error !== null && (
        <p className={css.fieldError} role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
