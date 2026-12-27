import type { Context } from '@deepseek-ai/cordis'

/**
 * host half no-op：本插件的功能全部在 client half（Installed 侧栏「MCP 服务器」分区的
 * 「JSON 导入」经官方 connectors Remote 写自定义 MCP 行；会话头部右侧的
 * 「MCP 服务器」入口经官方 mcpManager Remote 查看列表、状态与探测）。
 * host half 不占用任何宿主服务；按仓库约定保留一条以包名为 name 的插件行——
 * client bundle 进 boot 依赖宿主已激活的插件行。
 */
export function apply(_ctx: Context): void {}
