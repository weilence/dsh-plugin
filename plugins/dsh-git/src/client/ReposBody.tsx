import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Button,
  Checkbox,
  IconRefreshOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { errMsg } from '@dsh-plugins/shared'
import type { GitLog, GitRepoInfo, GitRepoScan } from '../shared'
import { readLog, scanRepos } from './api'
import { CommitGraph } from './CommitGraph'
import { getContextOpen, subscribeContextOpen } from './contextOpen'
import { getHoverDelay, subscribeHoverDelay } from './hoverDelay'
import type { GitT } from './locales'
import css from './ReposBody.module.css'

export interface ReposBodyInjected {
  /** 按宿主语言格式化时间戳（毫秒）。 */
  formatTime: (timestampMs: number) => string
  /** 按宿主语言格式化为相对时间（如「17 小时前」）。 */
  formatRelative: (timestampMs: number) => string
}

export type ReposBodyProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<'dsh-git'> &
  InjectFace<ReposBodyInjected>

type Scan = { phase: 'loading' } | { phase: 'done'; scan: GitRepoScan } | { phase: 'failed'; error: string }
type Log =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'done'; log: GitLog }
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

export function ReposBody({ sessionId, useSessions, t, formatTime, formatRelative }: ReposBodyProps) {
  const cwd = useSessions((state) => state.byId[sessionId]?.cwd)
  const [scan, setScan] = useState<Scan>({ phase: 'loading' })
  const [selected, setSelected] = useState<string | null>(null)
  const [log, setLog] = useState<Log>({ phase: 'idle' })
  const [refreshTick, setRefreshTick] = useState(0)
  // 行内是否显示作者与时间；默认不显示，保持单行克制
  const [showMeta, setShowMeta] = useState(false)
  // 悬停弹出延时（毫秒）：插件详情页配置面板编辑，store 同步到本面板
  const hoverDelayMs = useSyncExternalStore(subscribeHoverDelay, getHoverDelay, getHoverDelay)
  // 目录右键菜单的待应用选择：标签体可能因 openTab 才挂载，扫描结束（或失败）
  // 后应用一次并消费；仓库缺席 / 会话不符也消费，避免迟到的旧值覆盖用户手选
  const contextOpen = useSyncExternalStore(subscribeContextOpen, getContextOpen, getContextOpen)
  const consumedContextVersion = useRef(0)
  // 请求序号：新请求开始即作废未完成的旧结果，迟到响应不落屏
  const scanEpoch = useRef(0)
  const logEpoch = useRef(0)

  useEffect(() => {
    if (cwd === undefined) {
      setScan({ phase: 'loading' })
      return
    }
    const epoch = ++scanEpoch.current
    const controller = new AbortController()
    setScan({ phase: 'loading' })
    scanRepos(cwd, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || epoch !== scanEpoch.current) return
        setScan({ phase: 'done', scan: result })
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
    if (scan.phase === 'loading') return
    if (contextOpen === null || contextOpen.version <= consumedContextVersion.current) return
    consumedContextVersion.current = contextOpen.version
    if (scan.phase !== 'done' || contextOpen.sessionId !== sessionId) return
    if (repos.some((repo) => repo.root === contextOpen.repoRoot)) setSelected(contextOpen.repoRoot)
  }, [contextOpen, scan, repos, sessionId])

  useEffect(() => {
    if (effectiveSelected === null) {
      setLog({ phase: 'idle' })
      return
    }
    const epoch = ++logEpoch.current
    const controller = new AbortController()
    setLog({ phase: 'loading' })
    readLog(effectiveSelected, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'done', log: result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch !== logEpoch.current) return
        setLog({ phase: 'failed', error: errMsg(error) })
      })
    return () => controller.abort()
  }, [effectiveSelected, refreshTick])

  const refresh = () => setRefreshTick((tick) => tick + 1)

  return (
    <div className={css.body}>
      <header className={css.header}>
        <select
          className={css.select}
          value={effectiveSelected ?? ''}
          aria-label={t('repo.select')}
          disabled={repos.length === 0}
          onChange={(event) => setSelected(event.target.value)}
        >
          {repos.map((repo) => (
            <option key={repo.root} value={repo.root}>
              {repo.relPath === '.' ? repo.name : `${repo.name}（${repo.relPath}）`}
            </option>
          ))}
        </select>
        <Checkbox checked={showMeta} onChange={setShowMeta} label={t('options.authorTime')} />
        <Tooltip label={t('refresh')} side="bottom" delayMs={500}>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('refresh')}
            icon={<IconRefreshOutlineRegular size={14} />}
            disabled={cwd === undefined}
            onClick={refresh}
          />
        </Tooltip>
      </header>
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
      ) : log.log.commits.length === 0 ? (
        <p className={css.note}>{t('log.empty')}</p>
      ) : (
        <CommitGraph
          repo={effectiveSelected!}
          commits={log.log.commits}
          truncated={log.log.truncated}
          showMeta={showMeta}
          hoverDelayMs={hoverDelayMs}
          t={t}
          formatTime={formatTime}
          formatRelative={formatRelative}
        />
      )}
    </div>
  )
}
