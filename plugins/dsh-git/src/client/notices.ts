/** 一次性通知的通道：emit 时按事件时间取词定格，由 client.tsx 注册的 shell.overlay 常驻显示点
 *  （ResidentNoticeSlotEntry）订阅播放——面板随标签卸载不影响横幅播完。 */
import { NoticeRelay } from '@dsh-plugins/client-ui'

export const notices = new NoticeRelay<string>()
