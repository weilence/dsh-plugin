import { accessHostDisplay } from './shared'

export interface RemoteLaunch {
  /** 实例实际监听的端口（与单元 --port 比对，偏差只记录不阻断）。 */
  remotePort: number
  /** 鉴权 token（重启必换）。 */
  token: string
}

// 只认 URL 行：非回环绑定时 dsh 会先打一条同前缀的明文警告
// （`dsh web: listening on <ip> over plain HTTP; ...`），它不是就绪行、也带不出
// 端口与 token——宽松到 `(\S+)` 会把它误当启动行。
const LAUNCH_LINE = /^dsh web: (http:\S+)/m

/** 从日志文本中提取第一条启动行并解析 URL；无有效行（或缺 token）返回 undefined。 */
export function parseLaunchFromLog(log: string): RemoteLaunch | undefined {
  const match = LAUNCH_LINE.exec(log)
  return match === null ? undefined : parseLaunchUrl(match[1])
}

/** 宽容解析单个启动行 URL：只取端口与 token，host 忽略——真实监听口以单元为准，
 *  访问地址由部署段探查的绑定地址组装（公告根在非回环绑定下即绑定地址根）。 */
export function parseLaunchUrl(raw: string): RemoteLaunch | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:') return undefined
  const remotePort = Number(url.port)
  if (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535) return undefined
  const token = url.searchParams.get('token') ?? ''
  if (token.length === 0) return undefined
  return { remotePort, token }
}

/** 组装浏览器直达实例的访问 URL：绑定地址（或访问主机名）+ 端口 + 启动 token。
 *  IPv6 字面量按 URL 权威形态加方括号。 */
export function buildAccessUrl(host: string, port: number, token: string): string {
  return `http://${accessHostDisplay(host)}:${port}/?token=${token}`
}
