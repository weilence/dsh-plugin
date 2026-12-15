import { IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** 侧栏「订阅账号」入口图标：只按侧栏请求的尺寸渲染字形，按钮与无障碍名由侧栏外壳负责。 */
export function AccountsPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconUserOutlineRegular size={size} />
}
