import type { ReactNode } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatTokenCount } from './format'
import styles from './ModelTable.module.css'

export interface ModelTableRowData {
  name: string
  id: string
  badge?: string
  ctx?: number
  out?: number
  input?: readonly string[]
  reasoning: string
  /** 追加在该行末尾的操作控件。 */
  action?: ReactNode
}

export interface ModelTableProps {
  rows: readonly ModelTableRowData[]
}

export function ModelTable(props: ModelTableProps) {
  const hasAction = props.rows.some((row) => row.action !== undefined)
  return (
    <table className={styles.modelTable}>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.id} className={styles.model}>
            <td className={styles.modelCell}>
              <span className={styles.modelNameRow}>
                <span className={styles.modelName}>{row.name}</span>
                {row.badge ? <Tag>{row.badge}</Tag> : null}
              </span>
              <span className={styles.modelId}>{row.id}</span>
            </td>
            <td className={styles.modelMetrics}>
              <span>{row.ctx === undefined ? 'ctx —' : `ctx ${formatTokenCount(row.ctx)}`}</span>
              <span>{row.out === undefined ? 'out —' : `out ${formatTokenCount(row.out)}`}</span>
            </td>
            <td className={styles.modelMetrics}>
              <span>{row.input === undefined || row.input.length === 0 ? '—' : row.input.join('+')}</span>
              <span>{row.reasoning}</span>
            </td>
            {hasAction ? <td className={styles.modelAction}>{row.action}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
