import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImportOutcome } from '../importer'
import type { JsonRow } from '../mcpConfig'
import { messageText, type McpT } from './locales'
import styles from './ImportDialog.module.css'

/**
 * 逐台写入清单：未写完的行显示等待态，已落的结果显示写入 / 失败原因。
 * 导入完成后若有导航服务，成功行提供「在 Connectors 中查看」。
 */
export function ImportOutcomeList(props: {
  rows: readonly JsonRow[]
  outcomes: readonly ImportOutcome[]
  t: McpT
  onInspect?: (name: string) => void
}) {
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
              <>
                <span className={styles.outcomeOk}>{props.t('import.resultImported')}</span>
                {props.onInspect !== undefined ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className={styles.inspect}
                    onClick={() => {
                      props.onInspect?.(row.serverName)
                    }}
                  >
                    {props.t('import.viewInConnectors')}
                  </Button>
                ) : null}
              </>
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
