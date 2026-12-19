import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  IconBranchOutlineRegular,
  IconSearchOutlineRegular,
  Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, ScopeStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { MenuSelect } from '@dsh-plugins/client-ui'
import { errMsg } from '@dsh-plugins/shared'
import type { GitLog, GitRepoInfo, GitRepoScan, GitWorkingTree } from '../shared'
import { readLog, readWorkingTree, scanRepos } from './api'
import { CommitGraph } from './CommitGraph'
import { filterCommits, refName, refOptions, type RefKey, type RefOption } from './commits'
import { getHoverDelay, subscribeHoverDelay } from './hoverDelay'
import { getFileLayout, subscribeFileLayout } from './fileLayout'
import type { GitT } from './locales'
import { useDebouncedValue } from './useDebouncedValue'
import css from './ReposBody.module.css'

export interface ReposBodyInjected {
  /** 按宿主语言格式化时间戳（毫秒）。 */
  formatTime: (timestampMs: number) => string
  /** 按宿主语言格式化为相对时间（如「17 小时前」）。 */
  formatRelative: (timestampMs: number) => string
}

// 正文同时挂在右侧栏标签体与会话视图两个 seat 上，props 只取两者共有的会话标准份额——
// 带某一 seat 专属 owner props 的宽类型因 SlotComponent 参数逆变注册不进另一个 seat
export type ReposBodyProps = Pick<ScopeStandardProps<'session'>, 'sessionId' | 'useSessions'> &
  PropsLocale<'dsh-git'> &
  InjectFace<ReposBodyInjected>

/** 自动刷新间隔：面板没有手动刷新入口，打开期间定时重读。 */
const REFRESH_INTERVAL_MS = 30_000
/** 搜索防抖：输入即时回显，停顿后才过滤并重排泳道。 */
const SEARCH_DEBOUNCE_MS = 200

// 三条读取链路的状态都带所属键（扫描带 cwd、提交图与工作区带仓库根）：刷新时据此判断
// 「同一目标重读」——保留已显示的结果等新结果原位替换，只有首次加载与换目标才进 loading
type Scan =
  | { phase: 'loading' }
  | { phase: 'done'; cwd: string; scan: GitRepoScan }
  | { phase: 'failed'; error: string }
type Log =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'done'; repo: string; log: GitLog }
  | { phase: 'failed'; error: string }
type Status =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'done'; repo: string; tree: GitWorkingTree }
  | { phase: 'failed'; error: string }

function selectDefault(
  repos: readonly GitRepoInfo[],
  cwd: string | undefined,
  previous: string | null,
): string | null {
  if (previous !== null && repos.some((repo) => repo.root === previous)) return previous
  if (cwd !== undefined) {
    const atCwd = repos.find((repo) => repo.root === cwd)
    if (atCwd !== undefined) return atCwd.root
  }
  return repos[0]?.root ?? null
}

/**
 * 引用选择器：菜单首项「全部提交」，其后分两组——「分支」（本地分支在前，当前分支置顶并带「当前」标记；
 * 远端分支在后）与「标签」；锚点未筛选时显示当前分支（detached 显示短提交号），筛选中显示所选引用并以主色淡底标出。
 */
function RefSelect({
  repo,
  value,
  choices,
  disabled,
  onChange,
  t,
}: {
  repo: GitRepoInfo
  value: RefKey | null
  choices: readonly RefOption[]
  disabled: boolean
  onChange: (next: RefKey | null) => void
  t: GitT
}) {
  const headKey: RefKey | null = repo.branch === undefined ? null : `branch/${repo.branch}`
  const anchorLabel =
    value === null
      ? repo.branch === undefined
        ? t('branch.detached', { hash: repo.head })
        : repo.branch
      : (choices.find((option) => option.id === value)?.label ?? refName(value))
  return (
    <MenuSelect<RefKey | ''>
      rootClassName={css.refSelect}
      className={value === null ? undefined : css.refSelectActive}
      label={t('filter.refLabel')}
      icon={<IconBranchOutlineRegular size={14} />}
      anchorLabel={anchorLabel}
      value={value ?? ''}
      options={[
        { value: '', label: t('filter.all') },
        ...choices.map((option) => ({
          value: option.id,
          group: option.id.startsWith('tag/') ? t('filter.groupTags') : t('filter.groupBranches'),
          label: option.id === headKey ? `${option.label} · ${t('branch.current')}` : option.label,
        })),
      ]}
      disabled={disabled}
      onChange={(next) => onChange(next === '' ? null : next)}
    />
  )
}

export function ReposBody({ sessionId, useSessions, t, formatTime, formatRelative }: ReposBodyProps) {
  const cwd = useSessions((state) => state.byId[sessionId]?.cwd)
  const [scan, setScan] = useState<Scan>({ phase: 'loading' })
  const [selected, setSelected] = useState<string | null>(null)
  const [log, setLog] = useState<Log>({ phase: 'idle' })
  const [status, setStatus] = useState<Status>({ phase: 'idle' })
  const [refreshTick, setRefreshTick] = useState(0)
  const [query, setQuery] = useState('')
  // 引用筛选只对所选仓库有意义：与仓库根一起存，换仓即失效（派生时比对仓库根）
  const [refPick, setRefPick] = useState<{ repo: string; ref: RefKey } | null>(null)
  // 悬停弹出延时（毫秒）与文件清单展示方式：插件详情页配置面板编辑，store 同步到本面板
  const hoverDelayMs = useSyncExternalStore(subscribeHoverDelay, getHoverDelay, getHoverDelay)
  const fileLayout = useSyncExternalStore(subscribeFileLayout, getFileLayout, getFileLayout)
  // 请求序号：新请求开始即作废未完成的旧结果，迟到响应不落屏
  const scanEpoch = useRef(0)
  const logEpoch = useRef(0)
  const statusEpoch = useRef(0)

  // 刷新节拍：切回窗口与定时轮询都只推进它，三条读取链路据此重读
  const refresh = useCallback(() => setRefreshTick((tick) => tick + 1), [])

  // 自动刷新（没有手动刷新入口）：窗口重新获得焦点立即重读，面板打开期间定时轮询
  useEffect(() => {
    window.addEventListener('focus', refresh)
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      clearInterval(timer)
    }
  }, [refresh])

  useEffect(() => {
    if (cwd === undefined) {
      setScan({ phase: 'loading' })
      return
    }
    const epoch = ++scanEpoch.current
    const controller = new AbortController()
    setScan((prev) => (prev.phase === 'done' && prev.cwd === cwd ? prev : { phase: 'loading' }))
    scanRepos(cwd, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || epoch !== scanEpoch.current) return
        setScan({ phase: 'done', cwd, scan: result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== scanEpoch.current) return
        setScan({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
  }, [cwd, refreshTick])

  const repos = scan.phase === 'done' ? scan.scan.repos : []
  const effectiveSelected = selectDefault(repos, cwd, selected)
  const selectedRepo = repos.find((repo) => repo.root === effectiveSelected)

  useEffect(() => {
    if (effectiveSelected === null) {
      setLog({ phase: 'idle' })
      return
    }
    const epoch = ++logEpoch.current
    const controller = new AbortController()
    setLog((prev) => (prev.phase === 'done' && prev.repo === effectiveSelected ? prev : { phase: 'loading' }))
    readLog(effectiveSelected, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'done', repo: effectiveSelected, log: result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
  }, [effectiveSelected, refreshTick])

  // 工作区状态与提交图同节奏拉取（挂载 / 刷新 / 切仓）；失败只提示，不影响提交图
  useEffect(() => {
    if (effectiveSelected === null) {
      setStatus({ phase: 'idle' })
      return
    }
    const epoch = ++statusEpoch.current
    const controller = new AbortController()
    setStatus((prev) =>
      prev.phase === 'done' && prev.repo === effectiveSelected ? prev : { phase: 'loading' },
    )
    readWorkingTree(effectiveSelected, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || epoch !== statusEpoch.current) return
        setStatus({ phase: 'done', repo: effectiveSelected, tree: result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== statusEpoch.current) return
        setStatus({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
  }, [effectiveSelected, refreshTick])

  const commits = log.phase === 'done' ? log.log.commits : []
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS)
  const ref = refPick !== null && refPick.repo === effectiveSelected ? refPick.ref : null
  const visible = useMemo(
    () => filterCommits(commits, { query: debouncedQuery, ref }),
    [commits, debouncedQuery, ref],
  )
  const refChoices = useMemo(() => refOptions(commits, selectedRepo?.branch), [commits, selectedRepo?.branch])
  const setRef = (next: RefKey | null) => {
    setRefPick(next === null || effectiveSelected === null ? null : { repo: effectiveSelected, ref: next })
  }
  const clearFilters = () => {
    setQuery('')
    setRef(null)
  }

  // 会话视图里声明接管 composer 覆盖层（轨迹 / 统计视图同款）：宿主隐藏聊天宽拖拽带——它们贯穿
  // 对话 body 全高，否则会以聊天列边缘为基准竖着穿过本面板、偷走点击；视图区改为固定高度全幅、
  // 面板自己滚动，输入框浮在底部（CommitGraph 的 .wrap 为它预留底部空间）。右侧栏位置没有对话根
  // 祖先，声明不起作用。
  return (
    <div className={css.body} data-conversation-composer-overlay="">
      <div className={css.tools}>
        <MenuSelect
          rootClassName={css.repoSelect}
          value={effectiveSelected ?? ''}
          label={t('repo.select')}
          options={repos.map((repo) => ({
            value: repo.root,
            label: repo.relPath === '.' ? repo.name : `${repo.name}（${repo.relPath}）`,
          }))}
          disabled={repos.length === 0}
          onChange={setSelected}
        />
        {selectedRepo !== undefined && (
          <RefSelect
            repo={selectedRepo}
            value={ref}
            choices={refChoices}
            disabled={commits.length === 0}
            onChange={setRef}
            t={t}
          />
        )}
        <Input
          className={css.search}
          icon={<IconSearchOutlineRegular size={14} />}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {status.phase === 'failed' && (
        <p className={css.statusError} role="alert">
          {t('wt.failed', { error: status.error })}
        </p>
      )}
      {selectedRepo !== undefined && selectedRepo.kind !== 'standard' && (
        <div className={css.summary}>
          <span className={css.summaryKind}>
            {t(selectedRepo.kind === 'bare' ? 'repo.bare' : 'repo.linked')}
          </span>
        </div>
      )}
      {scan.phase === 'done' && scan.scan.truncated && <p className={css.note}>{t('scan.truncated')}</p>}
      {cwd === undefined ? (
        <p className={css.note} role="status">
          {t('scan.noCwd')}
        </p>
      ) : scan.phase === 'loading' ? (
        <p className={css.note} role="status">
          {t('scan.loading')}
        </p>
      ) : scan.phase === 'failed' ? (
        <p className={css.note} role="alert">
          {scan.error}
        </p>
      ) : repos.length === 0 ? (
        <p className={css.note}>{t('scan.empty')}</p>
      ) : log.phase === 'idle' ? null : log.phase === 'loading' ? (
        <p className={css.note} role="status">
          {t('log.loading')}
        </p>
      ) : log.phase === 'failed' ? (
        <p className={css.note} role="alert">
          {log.error}
        </p>
      ) : commits.length === 0 ? (
        <p className={css.note}>{t('log.empty')}</p>
      ) : (
        <CommitGraph
          repo={effectiveSelected!}
          commits={visible}
          totalCount={commits.length}
          truncated={log.log.truncated}
          workingTree={status.phase === 'done' ? status.tree : undefined}
          hoverDelayMs={hoverDelayMs}
          fileLayout={fileLayout}
          onClearFilters={clearFilters}
          t={t}
          formatTime={formatTime}
          formatRelative={formatRelative}
        />
      )}
    </div>
  )
}
