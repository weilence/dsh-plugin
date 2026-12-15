/** Connectors 页动作区的「JSON 导入」按钮：只发起打开请求，弹窗挂在 shell.overlay 常驻单元。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales'
import type { RequestsBridge } from './requests'
import styles from './ImportAction.module.css'

/** 完整组件 props：connectors.actions 槽位运行时份额 + locale 标准 seat + 注入面。 */
export type ImportActionProps = PropsRuntime<'connectors.actions'> &
  PropsLocale<typeof NS> &
  InjectFace<{ bridge: RequestsBridge }>

export function ImportAction(props: ImportActionProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={styles.action}
      title={props.t('action.importJsonHint')}
      onClick={() => props.bridge.open()}
    >
      {props.t('action.importJson')}
    </Button>
  )
}
