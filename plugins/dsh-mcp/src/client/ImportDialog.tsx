/**
 * 「JSON 导入」弹窗：粘贴 → 解析预览（问题、备注、名称冲突）→ 逐台写入
 * 官方行 → 结果清单。挂 shell.overlay 常驻单元（离开 Plugins 页不牵连），打开
 * 状态经 requests 桥从动作单元抵达。
 */
import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Dialog, IssueList, TextAreaField } from '@dsh-plugins/client-ui'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  currentList,
  importRows,
  nameConflicts,
  rowProblems,
  type ConnectorsFace,
  type ImportOutcome,
} from '../importer'
import {
  ConfigError,
  endpointOf,
  fromStandardJson,
  type JsonRow,
  type McpJsonParseResult,
} from '../mcpConfig'
import { messageText, type McpT, type NS } from './locales'
import type { RequestsBridge } from './requests'
import styles from './ImportDialog.module.css'

/** 占位示例常量：两种等价写法，缩进原样写进 textarea 的 placeholder。 */
const WRAPPED_EXAMPLE = `{
  "mcpServers": {
    "context7": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"],
      "env": { "API_KEY": "your-api-key" }
    },
    "docs": {
      "type": "http",
      "url": "https://docs.example.com/mcp",
      "headers": { "Authorization": "Bearer your-token" }
    }
  }
}`

const DIRECT_EXAMPLE = `{
  "docs": {
    "type": "http",
    "url": "https://docs.example.com/mcp",
    "headers": { "Authorization": "Bearer your-token" }
  }
}`

/** 注册方注入面（client.tsx 装配，slot inject 回调提供）。 */
export interface ImportDialogInjected {
  bridge: RequestsBridge
  connectors: ConnectorsFace
}

/** 完整组件 props：shell.overlay 槽位运行时份额 + locale 标准 seat + 注入面。 */
export type ImportDialogProps = PropsRuntime<'shell.overlay'> &
  PropsLocale<typeof NS> &
  InjectFace<ImportDialogInjected>

type Phase =
  | { kind: 'input' }
  | { kind: 'preview'; parse: McpJsonParseResult; existing: readonly string[]; available: boolean }
  | { kind: 'importing'; rows: readonly JsonRow[]; outcomes: ImportOutcome[] }
  | { kind: 'done'; rows: readonly JsonRow[]; outcomes: readonly ImportOutcome[] }

export function ImportDialog(props: ImportDialogProps) {
  const { bridge, connectors, t } = props
  const open = useSyncExternalStore(bridge.subscribe, bridge.getOpen, bridge.getOpen)
  const [text, setText] = useState('')
  const [parseError, setParseError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'input' })

  const close = useCallback((): void => {
    // 官方无法中止写入，结果只在此弹窗展示：导入进行中不允许关闭。
    if (phase.kind === 'importing') return
    bridge.close()
    setText('')
    setParseError(null)
    setPhase({ kind: 'input' })
  }, [bridge, phase.kind])

  const parse = useCallback((): void => {
    let parsed: McpJsonParseResult
    try {
      parsed = fromStandardJson(text)
    } catch (error) {
      setParseError(
        error instanceof ConfigError && error.descriptor !== undefined
          ? messageText(error.descriptor, t)
          : error instanceof Error
            ? error.message
            : String(error),
      )
      return
    }
    setParseError(null)
    void enterPreview(parsed)
  }, [text, t])

  const enterPreview = useCallback(
    async (parsed: McpJsonParseResult): Promise<void> => {
      setBusy(true)
      try {
        const list = await currentList(connectors)
        setPhase({
          kind: 'preview',
          parse: parsed,
          existing: list.available ? list.servers.map((server) => server.name) : [],
          available: list.available,
        })
      } catch (error) {
        setParseError(
          t('dialog.listFailed', { detail: error instanceof Error ? error.message : String(error) }),
        )
      } finally {
        setBusy(false)
      }
    },
    [connectors, t],
  )

  const run = useCallback((): void => {
    if (phase.kind !== 'preview') return
    const targets = phase.parse.rows
    setPhase({ kind: 'importing', rows: targets, outcomes: [] })
    void importRows(connectors, targets, (outcome) => {
      setPhase((prev) =>
        prev.kind === 'importing' ? { ...prev, outcomes: [...prev.outcomes, outcome] } : prev,
      )
    }).then((outcomes) => setPhase({ kind: 'done', rows: targets, outcomes }))
  }, [connectors, phase])

  if (!open) return null

  // 两种写法的示例直接作为 placeholder（含缩进原样），编辑框不再另起长标签说明。
  const placeholder = [
    t('dialog.example.wrapped'),
    WRAPPED_EXAMPLE,
    '',
    t('dialog.example.direct'),
    DIRECT_EXAMPLE,
  ].join('\n')

  const body =
    phase.kind === 'input' ? (
      <>
        {parseError !== null ? (
          <div className={styles.error} role="alert">
            {parseError}
          </div>
        ) : null}
        <TextAreaField
          label={t('dialog.pasteLabel')}
          value={text}
          onChange={setText}
          placeholder={placeholder}
          minHeight={260}
          spellCheck={false}
        />
      </>
    ) : phase.kind === 'preview' ? (
      <>
        {!phase.available ? (
          <div className={styles.error} role="alert">
            {t('dialog.unavailable')}
          </div>
        ) : null}
        {(() => {
          const issues = [
            ...phase.parse.problems.map((problem) => ({
              path: problem.name,
              message: messageText(problem.message, t),
            })),
            ...nameConflicts(phase.parse.rows, phase.existing).map((conflict) => ({
              path: conflict.name,
              message: t('import.nameTaken', { holder: conflict.holder }),
            })),
          ]
          return issues.length > 0 ? <IssueList issues={issues} /> : null
        })()}
        <div className={styles.count}>{t('dialog.count', { count: phase.parse.rows.length })}</div>
        <div className={styles.rows}>
          {phase.parse.rows.map((row) => {
            const problems = rowProblems(row)
            return (
              <div key={row.serverName}>
                <div>
                  <span className={styles.rowName}>{row.serverName}</span>
                  <span className={styles.rowTransport}>
                    {row.draft.transport === 'stdio' ? 'stdio' : 'HTTP'}
                  </span>
                </div>
                <div className={styles.rowEndpoint}>{endpointOf(row) || t('dialog.endpointMissing')}</div>
                {row.notes.length > 0 ? (
                  <div className={styles.notes}>
                    {row.notes.map((note, index) => (
                      <div key={index}>{messageText(note, t)}</div>
                    ))}
                  </div>
                ) : null}
                {problems.map((problem, index) => (
                  <div key={index} className={styles.rowProblem}>
                    {messageText(problem, t)}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      </>
    ) : phase.kind === 'importing' ? (
      <>
        <div className={styles.count}>{t('dialog.importing')}</div>
        <OutcomeList rows={phase.rows} outcomes={phase.outcomes} t={t} />
      </>
    ) : (
      <>
        <div className={styles.summary}>
          {t('dialog.done', {
            imported: phase.outcomes.filter((outcome) => outcome.ok).length,
            failed: phase.outcomes.filter((outcome) => !outcome.ok).length,
          })}
        </div>
        <OutcomeList rows={phase.rows} outcomes={phase.outcomes} t={t} />
      </>
    )

  const actions = (
    <>
      {phase.kind === 'input' ? (
        <Button variant="primary" disabled={busy} onClick={parse}>
          {busy ? t('dialog.parsing') : t('dialog.parse')}
        </Button>
      ) : null}
      {phase.kind === 'preview' ? (
        <Button variant="primary" disabled={phase.parse.rows.length === 0} onClick={run}>
          {t('dialog.import')}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        disabled={phase.kind === 'importing'}
        title={phase.kind === 'importing' ? t('dialog.importingHint') : undefined}
        onClick={close}
      >
        {t('close')}
      </Button>
    </>
  )

  return (
    <Dialog
      title={t('dialog.title')}
      description={t('dialog.description')}
      closeLabel={t('close')}
      onClose={close}
      size="lg"
      actions={actions}
    >
      {body}
    </Dialog>
  )
}

/** 逐台写入清单：未写完的行显示等待态，已落的结果显示写入 / 失败原因。 */
function OutcomeList(props: { rows: readonly JsonRow[]; outcomes: readonly ImportOutcome[]; t: McpT }) {
  const byName = new Map(props.outcomes.map((outcome) => [outcome.name, outcome]))
  return (
    <div className={styles.outcomes}>
      {props.rows.map((row) => {
        const outcome = byName.get(row.serverName)
        if (outcome === undefined) {
          return (
            <div key={row.serverName}>
              {row.serverName}
              <span className={styles.rowTransport}>{props.t('import.pending')}</span>
            </div>
          )
        }
        return (
          <div key={row.serverName}>
            {row.serverName}
            {outcome.ok ? (
              <span className={styles.outcomeOk}>{props.t('import.resultImported')}</span>
            ) : (
              <span className={styles.outcomeFail}>{props.t('import.resultFailed')}</span>
            )}
          </div>
        )
      })}
      {props.outcomes
        .filter((outcome) => !outcome.ok && outcome.message !== undefined)
        .map((outcome) => (
          <div key={`${outcome.name}:detail`} className={styles.outcomeFailDetail}>
            {outcome.name}：{messageText(outcome.message!, props.t)}
          </div>
        ))}
    </div>
  )
}
