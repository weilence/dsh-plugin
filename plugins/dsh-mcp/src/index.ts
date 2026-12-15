import type { Context } from '@deepseek-ai/cordis'

/**
 * host half no-op：本插件的功能全部在 client half（Connectors 页动作区的
 * 「JSON 导入」，经官方 connectors Remote 把粘贴的服务器写成 profile patch
 * 的自定义 MCP 行）。host half 不占用任何宿主服务；按仓库约定保留一条以
 * 包名为 name 的插件行——client bundle 进 boot 依赖宿主已激活的插件行。
 */
export function apply(_ctx: Context): void {}
