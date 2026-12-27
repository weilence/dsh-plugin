import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  IconBranchOutlineRegular,
  IconSearchOutlineRegular,
  Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, ScopeStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { fileAddressFor, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import { MenuSelect } from '@dsh-plugins/client-ui'
import { errMsg } from '@dsh-plugins/shared'
import type {
  GitAction,
  GitCommitInfo,
  GitDiffRequest,
  GitRefs,
  GitRepoInfo,
  GitRepoScan,
  GitWorkingTree,
  RefKey,
} from '../shared'
import { MAX_PAGE_SIZE } from '../shared'
import { readLog, readWorkingTree, runAction, scanRepos } from './api'
import { CommitGraph } from './CommitGraph'
import { refName, refOptions, type RefOption } from './commits'
import { gitDiffAddress } from './diffAddress'
import { subscribeGraphSettings, getGraphSettings } from './graphSettings'
import { getHoverDelay, subscribeHoverDelay } from './hoverDelay'
import { getFileLayout, subscribeFileLayout } from './fileLayout'
import { notices } from './notices'
import type { GitT } from './locales'
import { useDebouncedValue } from './useDebouncedValue'
import css from './ReposBody.module.css'

export interface ReposBodyInjected {
  /** 按宿主语言格式化时间戳（毫秒）。 */
  formatTime: (timestampMs: number) => string
  /** 按宿主语言格式化为相对时间（如「17 小时前」）。 */
  formatRelative: (timestampMs: number) => string
  /** 在右侧栏打开资源标签（工作区文件预览或差异标签）。 */
  openResource: (address: string) => void
  /** 工作区快照与其已保存环境：会话所在工作区的环境目录并入仓库扫描范围。 */
  workspaces: IWorkspaces
}

// 正文同时挂在右侧栏标签体与会话视图两个 seat 上，props 只取两者共有的会话标准份额——
// 带某一 seat 专属 owner props 的宽类型因 SlotComponent 参数逆变注册不进另一个 seat
export type ReposBodyProps = Pick<ScopeStandardProps<'session'>, 'sessionId' | 'useSessions'> &
  PropsLocale<'dsh-git'> &
  InjectFace<ReposBodyInjected>

/** 自动刷新间隔：面板没有手动刷新入口，打开期间定时重读。 */
const REFRESH_INTERVAL_MS = 30_000
/** 搜索防抖：输入即时回显，停顿后才向服务端查询。 */
const SEARCH_DEBOUNCE_MS = 200
const NO_EXTRA_ROOTS: readonly string[] = []

// 三条读取链路的状态都带所属键（扫描带 cwd、提交图带仓库 + 筛选、工作区带仓库根）：刷新时据此判断
// 「同一目标重读」——保留已显示的结果等新结果原位替换，只有首次加载与换目标才进 loading
type Scan =
  | { phase: 'loading' }
  | { phase: 'done'; cwd: string; scan: GitRepoScan }
  | { phase: 'failed'; error: string }
interface LogDone {
  repo: string
  query: string
  ref: RefKey | null
  commits: GitCommitInfo[]
  head: string | null
  refs: GitRefs
  hasMore: boolean
}
type Log =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | ({ phase: 'done' } & LogDone)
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

export function ReposBody({
  sessionId,
  useSessions,
  t,
  formatTime,
  formatRelative,
  openResource,
  workspaces,
}: ReposBodyProps) {
  const cwd = useSessions((state) => state.byId[sessionId]?.cwd)
  const subscribeWorkspaceList = useCallback(
    (listener: () => void) => workspaces.list.subscribe(listener),
    [workspaces],
  )
  const getWorkspaceList = useCallback(() => workspaces.list.getSnapshot(), [workspaces])
  const subscribeEnvironments = useCallback(
    (listener: () => void) => workspaces.environments.subscribe(listener),
    [workspaces],
  )
  const getEnvironments = useCallback(() => workspaces.environments.getSnapshot(), [workspaces])
  const workspaceList = useSyncExternalStore(subscribeWorkspaceList, getWorkspaceList, getWorkspaceList)
  const environments = useSyncExternalStore(subscribeEnvironments, getEnvironments, getEnvironments)
  const owner = workspaceList.items.find((workspace) => workspace.sessionIds.includes(sessionId))
  const followedEnvironment =
    owner === undefined
      ? undefined
      : environments.find((environment) => environment.environmentId === owner.defaultEnvironmentId)
  const extraRoots = useMemo(
    () =>
      followedEnvironment === undefined
        ? NO_EXTRA_ROOTS
        : followedEnvironment.resources.map((resource) => resource.path),
    [followedEnvironment],
  )
  const [scan, setScan] = useState<Scan>({ phase: 'loading' })
  const [selected, setSelected] = useState<string | null>(null)
  const [log, setLog] = useState<Log>({ phase: 'idle' })
  const [status, setStatus] = useState<Status>({ phase: 'idle' })
  const [refreshTick, setRefreshTick] = useState(0)
  const [query, setQuery] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  // 引用筛选只对所选仓库有意义：与仓库根一起存，换仓即失效（派生时比对仓库根）
  const [refPick, setRefPick] = useState<{ repo: string; ref: RefKey } | null>(null)
  // 悬停弹出延时、文件清单展示方式与提交图偏好：插件详情页配置面板编辑，store 同步到本面板
  const hoverDelayMs = useSyncExternalStore(subscribeHoverDelay, getHoverDelay, getHoverDelay)
  const fileLayout = useSyncExternalStore(subscribeFileLayout, getFileLayout, getFileLayout)
  const settings = useSyncExternalStore(subscribeGraphSettings, getGraphSettings, getGraphSettings)
  // 请求序号：新请求开始即作废未完成的旧结果，迟到响应不落屏
  const scanEpoch = useRef(0)
  const logEpoch = useRef(0)
  const statusEpoch = useRef(0)

  // 刷新节拍：切回窗口、定时轮询与写操作成功都只推进它，三条读取链路据此重读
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
    scanRepos(cwd, controller.signal, extraRoots)
      .then((result) => {
        if (controller.signal.aborted || epoch !== scanEpoch.current) return
        setScan({ phase: 'done', cwd, scan: result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== scanEpoch.current) return
        setScan({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
  }, [cwd, extraRoots, refreshTick])

  const repos = scan.phase === 'done' ? scan.scan.repos : []
  const multiRoot = scan.phase === 'done' && scan.scan.roots.length > 1
  const effectiveSelected = selectDefault(repos, cwd, selected)
  const selectedRepo = repos.find((repo) => repo.root === effectiveSelected)
  const openFile = useCallback(
    (path: string): void => {
      if (cwd === undefined || effectiveSelected === null) return
      const absolutePath = resolveWorkspacePath(effectiveSelected, path)
      openResource(fileAddressFor(sessionId, cwd, absolutePath))
    },
    [cwd, effectiveSelected, openResource, sessionId],
  )
  const openDiff = useCallback(
    (request: GitDiffRequest): void => {
      openResource(gitDiffAddress(request))
    },
    [openResource],
  )
  const debouncedQuery = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS)
  const ref = refPick !== null && refPick.repo === effectiveSelected ? refPick.ref : null
  const { pageSize } = settings

  // 提交图首页（或刷新已加载的范围）：换仓 / 改筛选是换目标进 loading；同一目标重读保留已显示结果原位替换。
  // 刷新时按已加载条数重读（上限单次请求上限），滚动到底再由 loadMore 追加下一页
  useEffect(() => {
    if (effectiveSelected === null) {
      setLog({ phase: 'idle' })
      return
    }
    const epoch = ++logEpoch.current
    const controller = new AbortController()
    setLoadingMore(false)
    const loaded =
      log.phase === 'done' &&
      log.repo === effectiveSelected &&
      log.query === debouncedQuery &&
      log.ref === ref
        ? log.commits.length
        : 0
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(pageSize, loaded))
    setLog((prev) =>
      prev.phase === 'done' &&
      prev.repo === effectiveSelected &&
      prev.query === debouncedQuery &&
      prev.ref === ref
        ? prev
        : { phase: 'loading' },
    )
    readLog(
      effectiveSelected,
      { skip: 0, limit, query: debouncedQuery, ref: ref ?? undefined },
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'done', repo: effectiveSelected, query: debouncedQuery, ref, ...result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
    // log 只读「已加载条数」：它随每次结果变化，放进依赖会让每次到达都重读；刷新节拍才是重读触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSelected, debouncedQuery, ref, pageSize, refreshTick])

  // 滚到底加载下一页：追加到已加载列表（按哈希去重——搜索的两路结果在页边界可能重复）
  const loadMore = useCallback(() => {
    if (log.phase !== 'done' || !log.hasMore || loadingMore) return
    const epoch = logEpoch.current
    setLoadingMore(true)
    readLog(
      log.repo,
      { skip: log.commits.length, limit: pageSize, query: log.query, ref: log.ref ?? undefined },
      new AbortController().signal,
    )
      .then((result) => {
        if (epoch !== logEpoch.current) return
        setLoadingMore(false)
        setLog((prev) => {
          if (
            prev.phase !== 'done' ||
            prev.repo !== log.repo ||
            prev.query !== log.query ||
            prev.ref !== log.ref
          )
            return prev
          const known = new Set(prev.commits.map((commit) => commit.hash))
          return {
            ...prev,
            commits: [...prev.commits, ...result.commits.filter((commit) => !known.has(commit.hash))],
            hasMore: result.hasMore,
          }
        })
      })
      .catch(() => {
        // 下一页读失败不打断已显示的图：恢复可重试状态，滚到底再试
        if (epoch === logEpoch.current) setLoadingMore(false)
      })
  }, [log, loadingMore, pageSize])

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

  // 写操作：执行后刷新三条链路（HEAD / 分支 / 工作区都可能变），结果文案由提交图按动作组织
  const runGitAction = useCallback(
    async (action: GitAction): Promise<void> => {
      if (effectiveSelected === null) return
      await runAction(effectiveSelected, action)
      refresh()
    },
    [effectiveSelected, refresh],
  )

  const refChoices = useMemo(
    () =>
      refOptions(
        log.phase === 'done' ? log.refs : { branches: [], remotes: [], tags: [] },
        selectedRepo?.branch,
      ),
    [log, selectedRepo?.branch],
  )
  const setRef = (next: RefKey | null) => {
    setRefPick(next === null || effectiveSelected === null ? null : { repo: effectiveSelected, ref: next })
  }
  const clearFilters = () => {
    setQuery('')
    setRef(null)
  }
  const filtering = debouncedQuery.length > 0 || ref !== null
  const commits = log.phase === 'done' ? log.commits : []

  // 会话视图通过负下边距延伸到输入框下方（CommitGraph 的 .wrap 为输入框预留底部空间），
  // 右侧栏位置没有对话根祖先，变量回退让这层退化成无效果。
  return (
    <div className={css.body}>
      <div className={css.tools}>
        <MenuSelect
          rootClassName={css.repoSelect}
          value={effectiveSelected ?? ''}
          label={t('repo.select')}
          options={repos.map((repo) => {
            const label = repo.relPath === '.' ? repo.name : `${repo.name}（${repo.relPath}）`
            return {
              value: repo.root,
              label: multiRoot && repo.scanRoot !== cwd ? `${label} — ${repo.scanRoot}` : label,
            }
          })}
          disabled={repos.length === 0}
          onChange={setSelected}
        />
        {selectedRepo !== undefined && (
          <RefSelect
            repo={selectedRepo}
            value={ref}
            choices={refChoices}
            disabled={
              log.phase !== 'done' ||
              (log.refs.branches.length === 0 && log.refs.remotes.length === 0 && log.refs.tags.length === 0)
            }
            onChange={setRef}
            t={t}
          />
        )}
        <Input
          className={css.search}
          icon={<IconSearchOutlineRegular size={14} />}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          type="search"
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
      ) : commits.length === 0 && !filtering ? (
        <p className={css.note}>{t('log.empty')}</p>
      ) : (
        <CommitGraph
          repo={effectiveSelected!}
          commits={commits}
          head={log.head}
          upstream={status.phase === 'done' ? status.tree.upstream : undefined}
          ahead={status.phase === 'done' ? status.tree.ahead : undefined}
          behind={status.phase === 'done' ? status.tree.behind : undefined}
          workingTree={status.phase === 'done' ? status.tree : undefined}
          badges={settings.badges}
          showIncoming={settings.showIncoming}
          showOutgoing={settings.showOutgoing}
          fileLayout={fileLayout}
          hoverDelayMs={hoverDelayMs}
          hasMore={log.hasMore}
          loadingMore={loadingMore}
          onLoadMore={loadMore}
          onClearFilters={clearFilters}
          filtering={filtering}
          onOpenFile={openFile}
          onOpenDiff={openDiff}
          runAction={runGitAction}
          notify={(text) => notices.emit(text)}
          t={t}
          formatTime={formatTime}
          formatRelative={formatRelative}
        />
      )}
    </div>
  )
}
