import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { McpManagedServerView } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Dialog } from '@dsh-plugins/client-ui'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { errMsg } from '@dsh-plugins/shared'
import {
  describeAuthorization,
  describeMcpServer,
  describeProbe,
  followMcpServers,
  probeRequestFailure,
  type McpProbeDescription,
} from '../mcpStatus'
import { messageText, type NS } from './locales'
import type { McpManagerSource } from './manager-source'
import type { RequestsBridge } from './requests'
import styles from './McpStatusDialog.module.css'

export interface McpStatusDialogInjected {
  bridge: RequestsBridge
  manager: McpManagerSource
}

export type McpStatusDialogProps = PropsRuntime<'shell.overlay'> &
  PropsLocale<typeof NS> &
  InjectFace<McpStatusDialogInjected>

interface ProbeResultState {
  readonly name: string
  readonly description: McpProbeDescription
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString()
}

export function McpStatusDialog(props: McpStatusDialogProps) {
  const { bridge, manager: managerSource, t } = props
  const open = useSyncExternalStore(bridge.subscribe, bridge.getOpen, bridge.getOpen)
  const manager = useSyncExternalStore(
    managerSource.subscribe,
    managerSource.getSnapshot,
    managerSource.getSnapshot,
  )
  const [servers, setServers] = useState<readonly McpManagedServerView[] | undefined>(undefined)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedName, setSelectedName] = useState<string | undefined>(undefined)
  const [probing, setProbing] = useState<string | null>(null)
  const [probe, setProbe] = useState<ProbeResultState | null>(null)
  const probeAbort = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!open) return
    setServers(undefined)
    setStreamError(null)
    if (manager === undefined) return
    return followMcpServers(
      manager,
      (next) => {
        setServers(next)
        setStreamError(null)
      },
      (error) => {
        setStreamError(errMsg(error))
      },
    )
  }, [open, manager, reloadKey])

  useEffect(
    () => () => {
      probeAbort.current?.abort()
    },
    [],
  )

  const stopProbe = useCallback((): void => {
    probeAbort.current?.abort()
    probeAbort.current = null
    setProbing(null)
    setProbe(null)
  }, [])

  const close = useCallback((): void => {
    stopProbe()
    setSelectedName(undefined)
    bridge.close()
  }, [bridge, stopProbe])

  const openDetail = useCallback(
    (name: string): void => {
      stopProbe()
      setSelectedName(name)
    },
    [stopProbe],
  )

  const backToList = useCallback((): void => {
    stopProbe()
    setSelectedName(undefined)
  }, [stopProbe])

  const probeServer = useCallback(
    async (name: string): Promise<void> => {
      if (manager === undefined) return
      const controller = new AbortController()
      probeAbort.current?.abort()
      probeAbort.current = controller
      setProbing(name)
      setProbe(null)
      try {
        const answer = await manager.probe(name, controller.signal)
        if (controller.signal.aborted || probeAbort.current !== controller) return
        const description = answer.ok
          ? describeProbe(answer.value)
          : probeRequestFailure(answer.error.message)
        setProbe({ name, description })
      } catch (error) {
        if (controller.signal.aborted || probeAbort.current !== controller) return
        setProbe({ name, description: probeRequestFailure(errMsg(error)) })
      } finally {
        if (probeAbort.current === controller) {
          probeAbort.current = null
          setProbing(null)
        }
      }
    },
    [manager],
  )

  if (!open) return null

  const selected =
    selectedName === undefined || servers === undefined
      ? undefined
      : servers.find((server) => server.name === selectedName)
  const selectedDescription = selected === undefined ? undefined : describeMcpServer(selected, formatTime)
  const selectedProbe = probe !== null && probe.name === selectedName ? probe.description : null

  let body: ReactNode
  if (manager === undefined) {
    body = (
      <div className={styles.error} role="alert">
        {t('mcp.dialog.unavailable')}
      </div>
    )
  } else if (streamError !== null) {
    body = (
      <div className={styles.error} role="alert">
        <div>{t('mcp.dialog.streamError', { detail: streamError })}</div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setReloadKey((value) => value + 1)
          }}
        >
          {t('mcp.dialog.retry')}
        </Button>
      </div>
    )
  } else if (servers === undefined) {
    body = <div className={styles.muted}>{t('mcp.dialog.loading')}</div>
  } else if (selectedName !== undefined) {
    if (selected === undefined || selectedDescription === undefined) {
      body = (
        <>
          <Button variant="ghost" size="sm" onClick={backToList}>
            {t('mcp.dialog.back')}
          </Button>
          <div className={styles.muted}>{t('mcp.dialog.removed')}</div>
        </>
      )
    } else {
      const details = [
        ...selectedDescription.details,
        ...(selected.authorization === undefined ? [] : describeAuthorization(selected.authorization)),
      ]
      body = (
        <>
          <Button variant="ghost" size="sm" onClick={backToList}>
            {t('mcp.dialog.back')}
          </Button>
          <div className={styles.detail}>
            <div className={styles.detailHeader}>
              <h3 className={styles.detailName}>{selected.name}</h3>
              <Tag tone={selectedDescription.tone}>{messageText(selectedDescription.summary, t)}</Tag>
            </div>
            {details.length > 0 && (
              <div className={styles.lines}>
                {details.map((line, index) => (
                  <div key={index}>{messageText(line, t)}</div>
                ))}
              </div>
            )}
            <div className={styles.probeSection}>
              <Button
                variant="outline"
                size="sm"
                disabled={!selected.configured || probing === selected.name}
                onClick={() => {
                  void probeServer(selected.name)
                }}
              >
                {probing === selected.name ? t('mcp.probe.running') : t('mcp.probe.action')}
              </Button>
              {selectedProbe !== null && (
                <div className={styles.probeResult}>
                  <div className={styles.probeSummary} data-tone={selectedProbe.tone}>
                    {messageText(selectedProbe.summary, t)}
                  </div>
                  {selectedProbe.details.length > 0 && (
                    <div className={styles.lines}>
                      {selectedProbe.details.map((line, index) => (
                        <div key={index}>{messageText(line, t)}</div>
                      ))}
                    </div>
                  )}
                  {selectedProbe.tone === 'success' &&
                    (selectedProbe.toolNames.length === 0 ? (
                      <div className={styles.muted}>{t('mcp.probe.noTools')}</div>
                    ) : (
                      <div>
                        <div className={styles.probeLabel}>
                          {t('mcp.probe.tools', { count: selectedProbe.toolNames.length })}
                        </div>
                        <ul className={styles.toolNames}>
                          {selectedProbe.toolNames.map((name) => (
                            <li key={name}>{name}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </>
      )
    }
  } else if (servers.length === 0) {
    body = <div className={styles.muted}>{t('mcp.dialog.empty')}</div>
  } else {
    body = (
      <ul className={styles.list} aria-label={t('mcp.list.aria')}>
        {servers.map((server) => {
          const description = describeMcpServer(server, formatTime)
          return (
            <li key={server.name} className={styles.row}>
              <span className={styles.rowName}>{server.name}</span>
              <Tag tone={description.tone}>{messageText(description.summary, t)}</Tag>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('mcp.dialog.detailsFor', { name: server.name })}
                onClick={() => {
                  openDetail(server.name)
                }}
              >
                {t('mcp.dialog.details')}
              </Button>
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <Dialog
      title={t('mcp.dialog.title')}
      description={t('mcp.dialog.description')}
      closeLabel={t('close')}
      onClose={close}
      size="sm"
      actions={
        <Button variant="ghost" onClick={close}>
          {t('close')}
        </Button>
      }
    >
      {body}
    </Dialog>
  )
}
