import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Button, FileTypeIcon, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { errMsg } from '@dsh-plugins/shared'
import type {
  GitCommitInfo,
  GitFileChange,
  GitStatusLetter,
  GitWorkingTree,
  GitWorkingTreeFile,
} from '../shared'
import {
  authorInitials,
  authorTone,
  commitTone,
  commitType,
  dateGroup,
  type DateGroup,
  groupFilesByDir,
  sameGroup,
} from './commits'
import type { CommitLayout } from './graph'
import { lanesBelow, layoutLanes, placeCard, ROW_HEIGHT, rowAnchorSpan } from './graph'
import { readCommitFiles } from './api'
import type { GitT } from './locales'
import css from './CommitGraph.module.css'

const LANE_WIDTH = 14
const DOT_RADIUS = 3.5
/** 日期分隔带高度：容纳标签与上下留白，泳道竖线贯穿。 */
const SEPARATOR_HEIGHT = 24

/** 悬停卡片的 portal 目标：卡片是视口级 fixed 覆盖面，必须挂在 body——留在面板
 *  树内会被 dock 泳道单元的 z-10 层叠上下文封顶，宿主在侧栏左缘的隐形拖拽把手
 *  （8px 全高命中条，z-11，刻意压在右栏之上）会截走侧栏边界上的命中，指针跨过
 *  即触发卡片 mouseleave 整卡收起。挂 body 后以自身 z-index 参与顶层层序（层表
 *  见 CommitGraph.module.css 的 .card）。无 DOM 环境（node 单测）降级原位渲染。 */
const portalTarget = typeof document === 'undefined' ? null : document.body

/** 悬停卡片锚点：触发弹出时的指针 x 与所在行缘（卡片贴行缘、横向对齐指针）。 */
interface HoverAnchor {
  commit: GitCommitInfo
  pointerX: number
  rowTop: number
  rowBottom: number
}

/** 行上悬停指针事件的最小切片（指针 x 与所在行缘）。 */
interface HoverPointerEvent {
  currentTarget: { getBoundingClientRect: () => { top: number; bottom: number } }
  clientX: number
}

/** 指针是否落在展开详情区（refs 芯片 / 文件清单）：该区域不属于行驻留（用户已确认）。 */
const overDetail = (event: { target?: EventTarget | null }): boolean => {
  const target = event.target as Element | null | undefined
  return target !== undefined && target !== null && target.closest('[data-detail]') !== null
}
/** 泳道固定调色板（GitLens 风格的多色系）。 */
const LANE_COLORS = ['#4a9eff', '#ff7b72', '#3fb950', '#d29922', '#bc8cff', '#39c5cf', '#f778ba', '#8b949e']

const laneColor = (lane: number): string => LANE_COLORS[lane % LANE_COLORS.length]!

const laneX = (lane: number): number => lane * LANE_WIDTH + LANE_WIDTH / 2

function edgePath(from: number, to: number, y1: number, y2: number): string {
  const x1 = laneX(from)
  const x2 = laneX(to)
  if (from === to) return `M${x1},${y1}L${x1},${y2}`
  const mid = (y1 + y2) / 2
  return `M${x1},${y1}C${x1},${mid},${x2},${mid},${x2},${y2}`
}

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * 内容列实测高度（取 max(常规行高)）：strip 跟随它，不反过来观察行本身——strip 高度
 * 会撑住行高，收起详情时行尺寸不变、观察器不触发，高度回不去。deps 变化（展开 / 文件
 * 区块到达）在 layout effect 里同步量到即落屏；ResizeObserver 只兜底面板变宽引发的换行。
 */
function useContentHeight(deps: readonly unknown[]): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState(ROW_HEIGHT)
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null || typeof element.getBoundingClientRect !== 'function') return
    const { height } = element.getBoundingClientRect()
    if (height > 0) setMeasured(height)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 调用方声明的重测时机
  }, deps)
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const { height } = element.getBoundingClientRect()
      if (height > 0) setMeasured(height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, Math.max(ROW_HEIGHT, measured)]
}

/** 状态字母是 git 惯用记号（A/D/M/R），跨语言不翻译。 */
const STATUS_LETTER = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R' } as const
const STATUS_CLASS = {
  added: css.statusAdded,
  deleted: css.statusDeleted,
  modified: css.statusModified,
  renamed: css.statusRenamed,
} as const

/** 提交与工作区文件行的统一形状：标记列由调用方给（提交一个字母、工作区两列字母）。 */
interface FileItem {
  path: string
  oldPath?: string
  added?: number
  deleted?: number
  marker: ReactNode
}

function FileList({ items }: { items: readonly FileItem[] }) {
  return (
    <div className={css.filesBlock}>
      {groupFilesByDir(items).map((group) => (
        <div key={group.dir} className={css.fileGroup}>
          {group.dir !== '' && <div className={css.fileDir}>{`${group.dir}/`}</div>}
          <ul className={css.files}>
            {group.files.map((file) => {
              const display =
                file.oldPath === undefined
                  ? basename(file.path)
                  : `${basename(file.oldPath)} → ${basename(file.path)}`
              const total = (file.added ?? 0) + (file.deleted ?? 0)
              return (
                <li key={file.path} className={css.file}>
                  <FileTypeIcon path={file.path} size={12} className={css.fileIcon} />
                  <span className={css.filePath} title={file.path}>
                    {display}
                  </span>
                  {file.marker}
                  {file.added !== undefined && <span className={css.fileAdded}>{`+${file.added}`}</span>}
                  {file.deleted !== undefined && (
                    <span className={css.fileDeleted}>{`-${file.deleted}`}</span>
                  )}
                  {total > 0 && (
                    <span className={css.ratio} aria-hidden="true">
                      <span
                        className={css.ratioAdded}
                        style={{ width: `${((file.added ?? 0) / total) * 100}%` }}
                      />
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

type FilesView =
  | { phase: 'loading' }
  | { phase: 'done'; files: readonly GitFileChange[] }
  | { phase: 'failed'; error: string }

function CommitFiles({ view, t }: { view: FilesView | undefined; t: GitT }) {
  if (view === undefined) return null
  if (view.phase === 'loading')
    return (
      <p className={css.filesNote} role="status">
        {t('log.filesLoading')}
      </p>
    )
  if (view.phase === 'failed')
    return (
      <p className={css.filesNote} role="alert">
        {view.error}
      </p>
    )
  if (view.files.length === 0) return <p className={css.filesNote}>{t('log.noFiles')}</p>
  return (
    <FileList
      items={view.files.map((file) => ({
        path: file.path,
        ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
        ...(file.added === undefined ? {} : { added: file.added }),
        ...(file.deleted === undefined ? {} : { deleted: file.deleted }),
        marker: (
          <span className={`${css.status} ${STATUS_CLASS[file.status]}`}>{STATUS_LETTER[file.status]}</span>
        ),
      }))}
    />
  )
}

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

/** 合并提交图标（自绘 artwork：官方无 merge 图标）。 */
function MergeIcon() {
  return (
    <svg className={css.mergeIcon} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M4 4.6v2.4a3 3 0 0 0 3 3h3.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M11 4.6v6.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="4" cy="3" r="1.6" fill="currentColor" />
      <circle cx="11" cy="3" r="1.6" fill="currentColor" />
      <circle cx="11" cy="13" r="1.6" fill="currentColor" />
    </svg>
  )
}

function Avatar({ name, email }: { name: string; email: string }) {
  return (
    <span className={css.avatar} data-tone={authorTone(email)} aria-hidden="true">
      {authorInitials(name)}
    </span>
  )
}

function RefChips({ commit }: { commit: GitCommitInfo }) {
  if (commit.branches.length === 0 && commit.remotes.length === 0 && commit.tags.length === 0) {
    return null
  }
  return (
    <span className={css.chips}>
      {commit.branches.map((branch) => (
        <span
          key={branch}
          className={`${css.chip} ${branch === commit.headBranch ? css.chipHead : css.chipBranch}`}
        >
          {branch === commit.headBranch ? `HEAD → ${branch}` : branch}
        </span>
      ))}
      {commit.remotes.map((remote) => (
        <span key={remote} className={`${css.chip} ${css.chipRemote}`}>
          {remote}
        </span>
      ))}
      {commit.tags.map((tag) => (
        <span key={tag} className={`${css.chip} ${css.chipTag}`}>
          {tag}
        </span>
      ))}
    </span>
  )
}

/** 单行提交：strip 高度跟随内容列实测高度。穿越线全程直线；出边曲线固定在常规行高内
 *  完成转向，展开区只延伸竖直直线到行底，与相邻行的连线保持连续——展开不拉伸曲线；
 *  提交点恒锚在常规行高中点，与主题行对齐。 */
function CommitRow({
  commit,
  row,
  width,
  incomingFromTop,
  expanded,
  filesView,
  onToggleExpanded,
  onHoverStart,
  onHoverMove,
  onHoverLeave,
  t,
  formatRelative,
}: {
  commit: GitCommitInfo
  row: CommitLayout
  width: number
  /** 工作区节点在本行之上时，从行顶画一条竖线接到提交点（首行本无 incoming）。 */
  incomingFromTop: boolean
  expanded: boolean
  filesView: FilesView | undefined
  onToggleExpanded: () => void
  onHoverStart: (event: HoverPointerEvent) => void
  onHoverMove: (event: HoverPointerEvent) => void
  onHoverLeave: () => void
  t: GitT
  formatRelative: (timestampMs: number) => string
}) {
  const [mainRef, height] = useContentHeight([expanded, filesView?.phase])
  const type = commitType(commit.subject)
  const mid = ROW_HEIGHT / 2
  return (
    <li
      className={css.commit}
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      data-expanded={expanded || undefined}
      data-hash={commit.hash}
      onClick={(event) => {
        // 展开的详情区（refs 芯片 / 文件变更清单，data-detail 标记）点击完全不参
        // 与切换——那里是查阅与滚动的区域；收起只由紧凑行的点击与键盘承担
        if (overDetail(event)) return
        onToggleExpanded()
      }}
      onMouseEnter={(event) => {
        // 从相邻行直接进入展开详情不算进入行：详情区不属于行驻留，不驻留
        if (overDetail(event)) return
        onHoverStart(event)
      }}
      onMouseMove={(event) => {
        // 移入展开详情等同离开（用户已确认）：立即收起；锚点跟踪与重新驻留只
        // 发生在紧凑行上
        if (overDetail(event)) {
          onHoverLeave()
          return
        }
        onHoverMove(event)
      }}
      onMouseLeave={(event) => {
        // 离开立即隐藏（用户已确认，无宽限）：relatedTarget 指向悬停卡片时不隐藏，
        // 卡片可移入选中复制；其余去向（换行 / 离窗）立即收起
        const next = event.relatedTarget as Element | null
        if (next !== null && next.closest('[data-hover-card]') !== null) return
        onHoverLeave()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onToggleExpanded()
        }
      }}
    >
      <svg className={css.strip} width={width} height={height} aria-hidden="true">
        {incomingFromTop && (
          <path
            d={edgePath(row.lane, row.lane, 0, mid)}
            stroke={laneColor(row.lane)}
            strokeWidth="1.5"
            fill="none"
          />
        )}
        {row.through.map((lane) => (
          <path
            key={`t${lane}`}
            d={edgePath(lane, lane, 0, height)}
            stroke={laneColor(lane)}
            strokeWidth="1.5"
            fill="none"
          />
        ))}
        {row.incoming.map((edge, i) => (
          <path
            key={`i${i}`}
            d={edgePath(edge.from, edge.to, 0, mid)}
            stroke={laneColor(edge.from)}
            strokeWidth="1.5"
            fill="none"
          />
        ))}
        {row.outgoing.map((edge, i) => (
          <Fragment key={`o${i}`}>
            {/* 出边曲线固定在常规行高内完成转向（与普通行一致），展开撑出的高度
                只以竖直直线延伸到行底——展开不把曲线拉伸开 */}
            <path
              d={edgePath(edge.from, edge.to, mid, ROW_HEIGHT)}
              stroke={laneColor(edge.to)}
              strokeWidth="1.5"
              fill="none"
            />
            {height > ROW_HEIGHT && (
              <path
                d={`M${laneX(edge.to)},${ROW_HEIGHT}L${laneX(edge.to)},${height}`}
                stroke={laneColor(edge.to)}
                strokeWidth="1.5"
                fill="none"
              />
            )}
          </Fragment>
        ))}
        <circle cx={laneX(row.lane)} cy={mid} r={DOT_RADIUS} fill={laneColor(row.lane)} />
      </svg>
      <div ref={mainRef} className={css.main}>
        <div className={css.line}>
          {commit.parents.length > 1 && <MergeIcon />}
          {/* 不挂原生 title：悬停有提交卡片，原生提示会与之重复 */}
          {type !== null && (
            <Tag tone={commitTone(type)} className={css.typeBadge}>
              {type}
            </Tag>
          )}
          <span className={css.subject}>{commit.subject}</span>
          {/* 作者列只在宽屏显示（容器查询）；窄屏作者在悬停卡片 */}
          <span className={css.author}>
            <Avatar name={commit.authorName} email={commit.authorEmail} />
            <span className={css.authorName}>{commit.authorName}</span>
          </span>
          <span className={css.time}>{formatRelative(commit.timestamp * 1000)}</span>
          <span className={css.hash}>{commit.hash.slice(0, 7)}</span>
        </div>
        {expanded && (
          <div className={css.detail} data-detail="">
            <RefChips commit={commit} />
            <CommitFiles view={filesView} t={t} />
          </div>
        )}
      </div>
    </li>
  )
}

/** 工作区伪节点：空心提交点（区别于提交的实心点），有未提交变更时可展开文件清单，
 *  用直线接到其下的 HEAD 提交；干净时只一行说明。 */
function WorkingTreeRow({
  workingTree,
  lane,
  hasCommits,
  width,
  expanded,
  onToggle,
  t,
}: {
  workingTree: GitWorkingTree
  lane: number
  hasCommits: boolean
  width: number
  expanded: boolean
  onToggle: () => void
  t: GitT
}) {
  const [mainRef, height] = useContentHeight([expanded])
  const dirty = workingTree.files.length > 0
  const conflicts = workingTree.files.filter((file) => file.staged === 'U' || file.unstaged === 'U').length
  const mid = ROW_HEIGHT / 2
  const items: FileItem[] = workingTree.files.map((file) => ({
    path: file.path,
    ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
    marker: <WorkingTreeMarker file={file} />,
  }))
  return (
    <li
      className={css.commit}
      data-working-tree=""
      role={dirty ? 'button' : undefined}
      tabIndex={dirty ? 0 : undefined}
      aria-expanded={dirty ? expanded : undefined}
      data-expanded={dirty && expanded ? true : undefined}
      onClick={
        dirty
          ? (event) => {
              if (overDetail(event)) return
              onToggle()
            }
          : undefined
      }
      onKeyDown={
        dirty
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onToggle()
              }
            }
          : undefined
      }
    >
      <svg className={css.strip} width={width} height={height} aria-hidden="true">
        {hasCommits && (
          <path
            d={edgePath(lane, lane, mid, height)}
            stroke={laneColor(lane)}
            strokeWidth="1.5"
            fill="none"
          />
        )}
        <circle
          cx={laneX(lane)}
          cy={mid}
          r={DOT_RADIUS + 0.5}
          fill="none"
          stroke={laneColor(lane)}
          strokeWidth="1.5"
        />
      </svg>
      <div ref={mainRef} className={css.main}>
        <div className={css.line}>
          <span className={css.wtTitle}>{t('wt.title')}</span>
          {dirty ? (
            <span className={css.wtMeta}>
              <span>{t('wt.files', { count: workingTree.files.length })}</span>
              {conflicts > 0 && (
                <span className={css.statusConflict}>{t('wt.conflicts', { count: conflicts })}</span>
              )}
              {workingTree.ahead !== undefined && workingTree.behind !== undefined && (
                <span
                  aria-label={t('wt.aheadBehind', { ahead: workingTree.ahead, behind: workingTree.behind })}
                >
                  <span className={css.wtAhead}>{`↑${workingTree.ahead}`}</span>{' '}
                  <span className={css.wtBehind}>{`↓${workingTree.behind}`}</span>
                </span>
              )}
            </span>
          ) : (
            <span className={css.wtMeta}>{t('wt.clean')}</span>
          )}
          {workingTree.upstream !== undefined && (
            <span className={css.wtUpstream}>{workingTree.upstream}</span>
          )}
        </div>
        {dirty && expanded && (
          <div className={css.detail} data-detail="">
            <FileList items={items} />
          </div>
        )}
      </div>
    </li>
  )
}

/** 日期分隔带：画上一行之下仍在延伸的泳道竖线（连线跨带不断），标签居内容列左缘。 */
function Separator({ lanes, width, label }: { lanes: readonly number[]; width: number; label: string }) {
  return (
    <li className={css.separator} role="separator" aria-label={label}>
      <svg className={css.strip} width={width} height={SEPARATOR_HEIGHT} aria-hidden="true">
        {lanes.map((lane) => (
          <path
            key={lane}
            d={edgePath(lane, lane, 0, SEPARATOR_HEIGHT)}
            stroke={laneColor(lane)}
            strokeWidth="1.5"
            fill="none"
          />
        ))}
      </svg>
      <span className={css.separatorLabel}>{label}</span>
      <span className={css.separatorRule} aria-hidden="true" />
    </li>
  )
}

/** 泳道提交图：顶部工作区伪节点，其下提交按日期分组、每行一段 SVG strip（穿越竖线 +
 *  进出弧线 + 提交点）加文本列（类型徽标 / 主题 / 作者 / 相对时间 / 短哈希）；展开与
 *  悬停按需读取文件变更并缓存（失败可重试，切换仓库清空）；悬停行驻留可配置延时后在
 *  行缘之外紧贴行弹出提交卡片（作者、相对 / 绝对时间、主题、正文、变更统计、短提交号，
 *  横向对齐指针，放不下自动翻面）；卡片经 portal 挂 body——视口级覆盖面须脱离面板树的
 *  层叠上下文，可移入并选中复制；卡片只属于一次驻留——换到另一行立即收起并重新驻留，
 *  离开行与卡片、点击切换、滚动即隐藏。 */
export function CommitGraph({
  repo,
  commits,
  totalCount,
  truncated,
  workingTree,
  hoverDelayMs,
  onClearFilters,
  t,
  formatTime,
  formatRelative,
  formatMonth,
}: {
  repo: string
  /** 筛选后的提交；泳道布局在筛选结果上重算（GitLens 同款）。 */
  commits: readonly GitCommitInfo[]
  /** 筛选前的提交数，与 commits 不同即在页脚标出匹配数。 */
  totalCount: number
  truncated: boolean
  workingTree: GitWorkingTree | undefined
  hoverDelayMs: number
  onClearFilters: () => void
  t: GitT
  formatTime: (timestampMs: number) => string
  formatRelative: (timestampMs: number) => string
  formatMonth: (year: number, month: number) => string
}) {
  const layout = useMemo(() => layoutLanes(commits), [commits])
  const now = useMemo(() => Date.now(), [commits])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [wtExpanded, setWtExpanded] = useState(false)
  const [filesCache, setFilesCache] = useState<ReadonlyMap<string, FilesView>>(new Map())
  const requested = useRef<ReadonlySet<string>>(new Set())
  const [hover, setHover] = useState<HoverAnchor | null>(null)
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerRef = useRef<{ x: number; rowTop: number; rowBottom: number }>({
    x: 0,
    rowTop: 0,
    rowBottom: 0,
  })
  const width = layout.laneCount * LANE_WIDTH
  const headLane = layout.rows[0]?.lane ?? 0
  // 工作区节点与其下 HEAD 提交之间（含首条分隔带）只有一条直线：HEAD 所在泳道
  const topLanes = workingTree === undefined || layout.rows.length === 0 ? [] : [headLane]

  const groupLabel = (group: DateGroup): string => {
    switch (group.kind) {
      case 'today':
        return t('group.today')
      case 'yesterday':
        return t('group.yesterday')
      case 'week':
        return t('group.week')
      case 'month':
        return formatMonth(group.year, group.month)
    }
  }

  // 卡片渲染后同步量实际尺寸、行缘贴合定位：layout effect 跑在绘制前，无闪动。
  // 纵向贴行底（放不下贴行顶），横向对齐指针 x（placeCard 纯函数）。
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

  // 立即收起卡片并中止未触发的弹出（用户已确认：离开立即隐藏，无宽限定时）。
  // 「移向卡片 / 移回本行不隐藏」由行与卡片的 onMouseLeave 以 relatedTarget 判向。
  const cancelHover = (): void => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
    setHover(null)
  }

  useEffect(() => cancelHover, [])

  // 展开与悬停共用同一份按需缓存：悬停半秒即触发拉取，点击展开时多半已就绪
  const activeHash = expanded ?? hover?.commit.hash ?? null
  useEffect(() => {
    if (activeHash === null || requested.current.has(activeHash)) return
    requested.current = new Set(requested.current).add(activeHash)
    const controller = new AbortController()
    setFilesCache((cache) => new Map(cache).set(activeHash, { phase: 'loading' }))
    readCommitFiles(repo, activeHash, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setFilesCache((cache) => new Map(cache).set(activeHash, { phase: 'done', files: result.files }))
      })
      .catch((error: unknown) => {
        // 失败不驻留缓存，重新展开 / 悬停即重试
        requested.current = new Set([...requested.current].filter((hash) => hash !== activeHash))
        if (controller.signal.aborted) return
        setFilesCache((cache) => new Map(cache).set(activeHash, { phase: 'failed', error: errMsg(error) }))
      })
    return () => controller.abort()
  }, [activeHash, repo])

  useEffect(() => {
    requested.current = new Set()
    setFilesCache(new Map())
    setExpanded(null)
    setWtExpanded(false)
  }, [repo])

  // 卡片只属于一次驻留（用户已确认），mouseenter 与 mousemove 共用本调度：同行
  // 已有卡片原样保留（不重置计时、不挪锚点）；驻留进行中只跟踪锚点——mousemove
  // 高频触发，重置计时会让弹出永不到来；其余（换行 / 驻留被取消后行内移动）一
  // 律先收再驻、重新计时，不依赖离开 / 进入两次事件间的渲染刷新。锚点行缘只取
  // 紧凑行（rowAnchorSpan）——卡片贴选中行底，不贴展开详情之下的整行底。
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

  const toggle = (hash: string): void => {
    cancelHover()
    setExpanded((current) => (current === hash ? null : hash))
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
          // 移回本行不隐藏（行上悬停原样保留），其余离开立即隐藏
          const next = event.relatedTarget as Element | null
          if (next !== null && next.closest(`[data-hash="${hover.commit.hash}"]`) !== null) return
          cancelHover()
        }}
      >
        <p className={css.cardHead}>
          <Avatar name={hover.commit.authorName} email={hover.commit.authorEmail} />
          <span className={css.cardAuthor}>{hover.commit.authorName}</span>
          <span className={css.cardTime}>
            {formatRelative(hover.commit.timestamp * 1000)} ({formatTime(hover.commit.timestamp * 1000)})
          </span>
        </p>
        <p className={css.cardSubject}>{hover.commit.subject}</p>
        {hover.commit.body.length > 0 && <p className={css.cardBody}>{hover.commit.body}</p>}
        {hoverSummary !== null && hoverSummary.count > 0 && (
          <p className={css.cardSummary}>
            {t('log.summary', {
              count: hoverSummary.count,
              added: hoverSummary.added,
              deleted: hoverSummary.deleted,
            })}
          </p>
        )}
        <p className={css.cardHash}>{hover.commit.hash.slice(0, 7)}</p>
      </div>
    )

  const filtering = commits.length !== totalCount
  return (
    <div className={css.wrap}>
      <ul className={css.commits} onScroll={cancelHover}>
        {workingTree !== undefined && (
          <WorkingTreeRow
            workingTree={workingTree}
            lane={headLane}
            hasCommits={layout.rows.length > 0}
            width={width}
            expanded={wtExpanded}
            onToggle={() => setWtExpanded((current) => !current)}
            t={t}
          />
        )}
        {commits.length === 0 && filtering && (
          <li className={css.noMatch}>
            <span>{t('log.noMatch')}</span>
            <Button variant="ghost" size="sm" onClick={onClearFilters}>
              {t('log.clearFilters')}
            </Button>
          </li>
        )}
        {commits.map((commit, index) => {
          const row = layout.rows[index]!
          const group = dateGroup(commit.timestamp * 1000, now)
          const previous = index === 0 ? null : dateGroup(commits[index - 1]!.timestamp * 1000, now)
          const separated = previous === null || !sameGroup(previous, group)
          return (
            <Fragment key={commit.hash}>
              {separated && (
                <Separator
                  lanes={index === 0 ? topLanes : lanesBelow(layout.rows[index - 1]!)}
                  width={width}
                  label={groupLabel(group)}
                />
              )}
              <CommitRow
                commit={commit}
                row={row}
                width={width}
                incomingFromTop={index === 0 && topLanes.length > 0}
                expanded={expanded === commit.hash}
                filesView={expanded === commit.hash ? filesCache.get(commit.hash) : undefined}
                onToggleExpanded={() => toggle(commit.hash)}
                onHoverStart={(event) => scheduleHover(commit, event)}
                onHoverMove={(event) => scheduleHover(commit, event)}
                onHoverLeave={cancelHover}
                t={t}
                formatRelative={formatRelative}
              />
            </Fragment>
          )
        })}
      </ul>
      <footer className={css.footer}>
        <span>
          {filtering
            ? t('log.filtered', { shown: commits.length, total: totalCount })
            : t('log.count', { count: commits.length })}
        </span>
        {truncated ? <span>{t('log.truncated')}</span> : null}
      </footer>
      {/* 视口级覆盖面挂 body（缘由见 portalTarget 注释）；原位渲染只出现在无 DOM 的测试环境 */}
      {card !== null && (portalTarget !== null ? createPortal(card, portalTarget) : card)}
    </div>
  )
}
