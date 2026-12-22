import { useEffect, useMemo, useState } from 'react'
import {
  Button,
  DiffBlock,
  PathLabel,
  type DiffBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { errMsg } from '@dsh-plugins/shared'
import type { GitDiffRequest, GitFileDiff } from '../shared'
import { readFileDiff } from './api'
import { parseGitDiffAddress } from './diffAddress'
import type { GitT } from './locales'
import css from './DiffTab.module.css'

type Settled =
  { key: string; phase: 'done'; diff: GitFileDiff } | { key: string; phase: 'failed'; error: string }

function diffLabels(t: GitT): DiffBlockLabels {
  return {
    codeLabel: t('diff.code'),
    wrapLabel: t('diff.wrap'),
    unwrapLabel: t('diff.unwrap'),
    copy: t('diff.copy'),
    copied: t('diff.copied'),
    collapseAria: t('diff.collapseAria'),
    expandAria: (hidden) => t('diff.expandAria', { count: hidden }),
    collapse: t('diff.collapse'),
    expand: (hidden) => t('diff.expandRest', { count: hidden }),
  }
}

function displayPathOf(request: GitDiffRequest): string {
  return request.oldPath === undefined ? request.path : `${request.oldPath} → ${request.path}`
}

export function DiffTab({ useTabInfo, t }: PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'dsh-git'>) {
  const { tab } = useTabInfo()
  const request = useMemo(() => parseGitDiffAddress(tab.contentId), [tab.contentId])
  const revision = tab.navigation.revision
  const [retryTick, setRetryTick] = useState(0)
  const [settled, setSettled] = useState<Settled | null>(null)
  const loadKey = `${tab.contentId}\u0000${revision}\u0000${retryTick}`

  useEffect(() => {
    if (request === undefined) return
    const controller = new AbortController()
    readFileDiff(request, controller.signal)
      .then((diff) => {
        if (!controller.signal.aborted) setSettled({ key: loadKey, phase: 'done', diff })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSettled({ key: loadKey, phase: 'failed', error: errMsg(error) })
        }
      })
    return () => controller.abort()
  }, [request, loadKey])

  if (request === undefined) {
    return (
      <div className={css.root}>
        <p className={css.note} role="alert">
          {t('diff.invalid')}
        </p>
      </div>
    )
  }

  const current = settled !== null && settled.key === loadKey ? settled : null
  const displayPath = displayPathOf(request)
  return (
    <div className={css.root}>
      <header className={css.header}>
        <PathLabel path={displayPath} className={css.path} />
      </header>
      <div className={css.body}>
        {current === null ? (
          <p className={css.note} role="status">
            {t('diff.loading')}
          </p>
        ) : current.phase === 'failed' ? (
          <div className={css.error} role="alert">
            <span>{t('diff.failed', { error: current.error })}</span>
            <Button variant="outline" size="sm" onClick={() => setRetryTick((tick) => tick + 1)}>
              {t('diff.retry')}
            </Button>
          </div>
        ) : current.diff.kind === 'binary' ? (
          <p className={css.note}>{t('diff.binary')}</p>
        ) : current.diff.kind === 'too-large' ? (
          <p className={css.note}>{t('diff.tooLarge')}</p>
        ) : (current.diff.oldText ?? '') === (current.diff.newText ?? '') ? (
          <p className={css.note}>{t('diff.unchanged')}</p>
        ) : (
          <DiffBlock
            className={css.diff}
            diffs={[
              {
                path: displayPath,
                oldText: current.diff.oldText,
                newText: current.diff.newText ?? '',
              },
            ]}
            labels={diffLabels(t)}
            maxLines={1_000_000}
          />
        )}
      </div>
    </div>
  )
}
