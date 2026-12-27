/**
 * 「迁移到工作区」弹窗：shell.overlay 常驻条目持有弹窗——
 * 行随菜单关闭而卸载，弹窗必须挂在行外；请求经 requests 桥送达。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Button,
  IconFolderCloseRegular,
  IconInfoOutlineRegular,
  IconWarningTriangleOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
  Modal,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  EnvironmentResource,
  EnvironmentView,
  IWorkspaces,
  WorkspaceSnapshot,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MigrateDialogRequest } from './requests'
import { MenuSelect } from '@dsh-plugins/client-ui'
import { errMsg } from '@dsh-plugins/shared'
import sharedStyles from '@dsh-plugins/client-ui/styles'
import { migrateSessionToWorkspace } from './api'
import { useLoadProbe } from './loaded'
import { messageText, NS, type Message, type SessionsT } from './locales'
import type { RequestsBridge, SessionDialogRequest } from './requests'
import localStyles from '../client.module.css'

const styles = { ...sharedStyles, ...localStyles }
const NO_RESOURCES: readonly EnvironmentResource[] = []

/** 文件夹行的标题名；磁盘根目录保留原路径，避免把「/」或「C:\」截成空名。 */
function folderNameOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  if (trimmed === '' || /^[A-Za-z]:$/.test(trimmed)) return path
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut < 0 ? trimmed : trimmed.slice(cut + 1)
}

/** 把官方 client 只读观察源封装成 useSyncExternalStore 钩子，供 apply 时构造并注入。 */
export function observableHook<T>(source: {
  subscribe(listener: () => void): () => void
  getSnapshot(): T
}): () => T {
  return () =>
    useSyncExternalStore(
      (listener) => source.subscribe(listener),
      () => source.getSnapshot(),
    )
}

/** 与官方设置份额 useWorkspaces 同一只读口径的钩子工厂，经注入面携带。 */
export function workspaceSnapshotHook(workspaces: IWorkspaces): () => WorkspaceSnapshot {
  return observableHook(workspaces.list)
}

/** shell.overlay 注入面里迁移弹窗需要的份额；弹窗分发宿主见 dialogs.tsx。 */
export interface MigrateDialogInjected {
  bridge: RequestsBridge
  // 命名避开全局标准席位的 useWorkspaces 选择器钩子，注入面保持自有事实源。
  useWorkspaceList: () => WorkspaceSnapshot
  useEnvironments: () => readonly EnvironmentView[]
  useUnavailableDirectories: () => ReadonlySet<string>
  checkResources: (resources: readonly EnvironmentResource[]) => Promise<boolean>
  refreshSessions: () => Promise<void>
  /** 官方被动探针：true = 会话已加载在宿主内存；失败上抛，弹窗按「未知」放行。 */
  probeSessionLoaded: (sessionId: SessionId, signal?: AbortSignal) => Promise<boolean>
}

type MigrateDialogProps = {
  t: SessionsT
  target: MigrateDialogRequest
  useWorkspaceList: () => WorkspaceSnapshot
  useEnvironments: () => readonly EnvironmentView[]
  useUnavailableDirectories: () => ReadonlySet<string>
  checkResources: (resources: readonly EnvironmentResource[]) => Promise<boolean>
  refreshSessions: () => Promise<void>
  probeSessionLoaded: (sessionId: SessionId, signal?: AbortSignal) => Promise<boolean>
  /** 上报成功结果：常驻条目据此弹出成功横幅并关闭弹窗（含归属未完成的补救指引）。 */
  onSuccess: (message: Message) => void
  onClose: () => void
}

export function MigrateDialog({
  t,
  target,
  useWorkspaceList,
  useEnvironments,
  useUnavailableDirectories,
  checkResources,
  refreshSessions,
  probeSessionLoaded,
  onSuccess,
  onClose,
}: MigrateDialogProps) {
  const snapshot = useWorkspaceList()
  const environments = useEnvironments()
  const unavailable = useUnavailableDirectories()
  // 已加载闸门：probing 期间禁用提交，loaded 禁用并给行内原因，探测失败按「未知」放行。
  const loadPhase = useLoadProbe(probeSessionLoaded, target.sessionId)
  const [workspaceId, setWorkspaceId] = useState('')
  const [directoryPick, setDirectoryPick] = useState<{ workspaceId: string; path: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Message | null>(null)
  const working = useRef(false)
  const ready = snapshot.phase === 'ready' && snapshot.state === 'idle'
  const targetWorkspace = snapshot.items.find((workspace) => workspace.workspaceId === workspaceId)
  // 成员资格按工作目录派生：当前所在工作区不是合法目标，从选择里排除。
  const current = snapshot.items.find((workspace) => workspace.sessionIds.includes(target.sessionId))
  const choices = snapshot.items.filter((workspace) => workspace !== current)
  const loadBlocked = loadPhase === 'probing' || loadPhase === 'loaded'
  const targetEnvironment =
    targetWorkspace === undefined
      ? undefined
      : environments.find((environment) => environment.environmentId === targetWorkspace.defaultEnvironmentId)
  // 环境列表尚未到达时回退到工作区主目录；到达后以环境的完整目录列表为准。
  const resources = useMemo<readonly EnvironmentResource[]>(() => {
    if (targetWorkspace === undefined) return NO_RESOURCES
    if (targetEnvironment !== undefined) return targetEnvironment.resources
    return [{ kind: 'dir', path: targetWorkspace.path }]
  }, [targetEnvironment, targetWorkspace])
  const directory =
    directoryPick !== null &&
    directoryPick.workspaceId === workspaceId &&
    resources.some((resource) => resource.path === directoryPick.path)
      ? directoryPick.path
      : (resources[0]?.path ?? '')
  const directoryUnavailable = directory !== '' && unavailable.has(directory)
  const radioGroupName = `dsh-sessions-migrate-${target.sessionId}`

  // 与官方工作区编辑弹窗同款：环境目录列表出现或变化、窗口回到前台时向宿主复查可用性。
  useEffect(() => {
    if (resources.length === 0) return undefined
    const check = (): void => {
      void checkResources(resources)
    }
    check()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('focus', check)
    return () => {
      window.removeEventListener('focus', check)
    }
  }, [checkResources, resources])

  const submit = async () => {
    if (working.current || workspaceId === '' || loadBlocked) return
    if (!ready || targetWorkspace === undefined) {
      setNotice({ key: 'workspace.unavailable' })
      return
    }
    if (directory === '' || directoryUnavailable) {
      setNotice({ key: 'migrate.directoryUnavailableHint' })
      return
    }
    working.current = true
    setBusy(true)
    setNotice(null)
    try {
      const result = await migrateSessionToWorkspace(target.sessionId, workspaceId, directory)
      // 成功家族（含归属未完成的补救指引）都走横幅并关弹窗；仅刷新列表失败时换文案。
      let outcome: Message =
        result.membershipPending !== undefined
          ? { text: result.membershipPending }
          : result.moved
            ? { key: 'migrate.done', params: { title: target.title, workspace: targetWorkspace.title } }
            : { key: 'migrate.attached', params: { title: target.title, workspace: targetWorkspace.title } }
      try {
        await refreshSessions()
      } catch (error) {
        outcome = { key: 'migrate.refreshFailed', params: { detail: errMsg(error) } }
      }
      onSuccess(outcome)
    } catch (error) {
      // 失败行内常驻（不随时间消失），弹窗保持打开供直接重试；重试或改选时清空。
      setNotice({ text: errMsg(error) })
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={t('migrate.title')}
      description={t('migrate.description', { title: target.title })}
      closeLabel={t('close')}
      onClose={() => {
        if (!working.current) onClose()
      }}
      className={`${styles.dialog} ${styles.migrateDialog}`}
      contentClassName={styles.migrateScroll}
      footer={
        <div className={styles.footer}>
          <div className={styles.feedback} aria-live="polite">
            {/* 失败与校验反馈行内常驻（不随时间消失，重试/改选时清空）；成功走常驻条目的横幅并关闭弹窗。 */}
            {notice !== null ? (
              <p role="alert" className={styles.error}>
                {messageText(notice, t)}
              </p>
            ) : null}
            {busy ? (
              <p role="status" className={styles.statusLine}>
                {t('migrate.working')}
              </p>
            ) : null}
          </div>
          <div className={styles.actions}>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {t('close')}
            </Button>
            <Button
              variant="primary"
              disabled={
                busy ||
                !ready ||
                targetWorkspace === undefined ||
                loadBlocked ||
                directory === '' ||
                directoryUnavailable
              }
              onClick={() => void submit()}
            >
              {t('migrate.confirm')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.migrateBody}>
        {loadPhase === 'probing' ? (
          <p role="status" className={styles.statusLine}>
            {t('session.probeLoading')}
          </p>
        ) : loadPhase === 'loaded' ? (
          <p role="alert" className={styles.error}>
            {t('session.loadedBlocking')}
          </p>
        ) : null}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <span className={styles.label}>{t('workspace')}</span>
            {current !== undefined ? (
              <span
                className={styles.current}
                title={`${current.title} — ${current.path}`}
                aria-label={`${t('migrate.current')}: ${current.title} — ${current.path}`}
              >
                <IconWorkspaceTreeOutlineRegular
                  size={13}
                  className={styles.currentIcon}
                  aria-hidden="true"
                />
                <span className={styles.currentLabel}>{t('migrate.current')}</span>
                <span className={styles.currentName}>{current.title}</span>
              </span>
            ) : null}
          </div>
          <MenuSelect
            rootClassName={styles.selectRoot}
            className={styles.select}
            modalAutofocus
            value={workspaceId}
            label={t('workspace')}
            anchorLabel={targetWorkspace?.title ?? t('workspace.choose')}
            options={[
              { value: '', label: t('workspace.choose') },
              ...choices.map((workspace) => ({
                value: workspace.workspaceId,
                label: `${workspace.title} — ${workspace.path}`,
              })),
            ]}
            disabled={busy || !ready}
            onChange={(id) => {
              setWorkspaceId(id)
              setNotice(null)
            }}
          />
          {targetWorkspace !== undefined ? (
            <p className={styles.selectedPath} title={targetWorkspace.path}>
              {targetWorkspace.path}
            </p>
          ) : null}
          {snapshot.error !== null ? (
            <p role="alert" className={styles.error}>
              {snapshot.error.code}: {snapshot.error.message}
            </p>
          ) : snapshot.phase === 'pending' || snapshot.state === 'loading' ? (
            <p role="status" className={styles.statusLine}>
              {t('workspace.loading')}
            </p>
          ) : ready && current !== undefined && choices.length === 0 ? (
            <p className={styles.statusLine}>{t('migrate.noTarget')}</p>
          ) : null}
        </section>
        <section className={styles.section}>
          <span className={styles.label}>{t('migrate.targetDirectory')}</span>
          {targetWorkspace === undefined ? (
            <p className={styles.directoryPlaceholder}>{t('migrate.directoryPlaceholder')}</p>
          ) : (
            <div className={styles.directoryList} role="radiogroup" aria-label={t('migrate.targetDirectory')}>
              {resources.map((resource, index) => {
                const unavailablePath = unavailable.has(resource.path)
                const selected = resource.path === directory
                const disabled = busy || !ready || unavailablePath
                const name = folderNameOf(resource.path)
                return (
                  <label
                    key={resource.path}
                    className={styles.directoryRow}
                    data-selected={selected ? '' : undefined}
                    data-unavailable={unavailablePath ? '' : undefined}
                    data-disabled={disabled ? '' : undefined}
                  >
                    <input
                      className={styles.radioInput}
                      type="radio"
                      name={radioGroupName}
                      value={resource.path}
                      checked={selected}
                      disabled={disabled}
                      onChange={() => {
                        setDirectoryPick({ workspaceId, path: resource.path })
                        setNotice(null)
                      }}
                    />
                    <span className={styles.radioMark} aria-hidden="true">
                      {selected ? <span className={styles.radioDot} /> : null}
                    </span>
                    <span className={styles.folderIcon} aria-hidden="true">
                      {unavailablePath ? (
                        <IconWarningTriangleOutlineRegular size={16} />
                      ) : (
                        <IconFolderCloseRegular size={16} />
                      )}
                    </span>
                    <span className={styles.folderMain}>
                      <span className={styles.folderTitle}>
                        <span className={styles.folderName}>{name}</span>
                        {index === 0 ? (
                          <Tag tone="quiet" className={styles.directoryTag}>
                            {t('migrate.directoryMain')}
                          </Tag>
                        ) : null}
                        {unavailablePath ? (
                          <Tag tone="warning" className={styles.directoryTag}>
                            {t('migrate.directoryUnavailable')}
                          </Tag>
                        ) : null}
                      </span>
                      <span className={styles.folderPath}>{resource.path}</span>
                    </span>
                  </label>
                )
              })}
            </div>
          )}
          {directoryUnavailable ? (
            <p role="alert" className={styles.error}>
              {t('migrate.directoryUnavailableHint')}
            </p>
          ) : null}
        </section>
        <div className={styles.notes}>
          <IconInfoOutlineRegular size={14} className={styles.notesIcon} aria-hidden="true" />
          <span>{t('migrate.notes')}</span>
        </div>
      </div>
    </Modal>
  )
}
