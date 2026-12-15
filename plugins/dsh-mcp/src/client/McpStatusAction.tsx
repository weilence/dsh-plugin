/** 会话头部右侧的 MCP 服务器入口：只发起打开请求，弹窗挂在 shell.overlay 常驻单元。 */
import { Button, IconHubOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales'
import type { RequestsBridge } from './requests'
import styles from './McpStatusAction.module.css'

export interface McpStatusActionInjected {
  bridge: RequestsBridge
}

export type McpStatusActionProps = PropsRuntime<'conversation.session.header.utilities'> &
  PropsLocale<typeof NS> &
  InjectFace<McpStatusActionInjected>

export function McpStatusAction(props: McpStatusActionProps) {
  const label = props.t('mcp.action')
  return (
    <Tooltip label={label} side="bottom" delayMs={500}>
      <Button size="sm" className={styles.trigger} aria-label={label} onClick={() => props.bridge.open()}>
        <IconHubOutlineRegular size={16} />
      </Button>
    </Tooltip>
  )
}
