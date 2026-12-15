# dsh-mcp 已确认决策

本文件承载已确认的行为决策与取舍理由（为什么是这个行为）；行为表现见 [docs/spec.md](spec.md)，实证与禁止事项见 [docs/traps.md](traps.md)。

- 功能从「MCP 管理面板」改为「Connectors 页动作区的 JSON 导入」：官方 Connectors 已是自定义 MCP 服务器的宿主内管理面（patch 行、凭据、OAuth、启停），0.1.x 的两份 `.mcp.json` 是第二事实源——同名冲突、两处启停、两套凭据语义的维护成本大于收益；JSON 导入补的正是官方导入（Codex / Claude Code 文件扫描）没有的「粘贴任意标准 MCP JSON」能力。
- 全部写入经官方 `connectors.saveServer`，不自建路由、不改 patch：官方侧有行 schema 校验、凭据引用与回滚、revision 乐观并发、写入即挂载；绕过任何一层都要自己重造并偏离官方语义。
- 每台写入前现取列表流首帧拿 revision：流的每次行变更后都会重发一帧，首帧即当前值；批量串行写入时上一台的成功会让缓存的 revision 立即失效，逐台现取是最简单且不会过期的做法。
- `auth` 固定 `none`、headers / env 明文落行：JSON 里没有可信的鉴权形态信息，猜 `token` / `oauth` 会写出连不上的配置；`Authorization` 头原样保留在 `auth: none` 下官方校验放行。凭据引用化（`secret` 行 + `${credential:…}`）与 OAuth 是官方表单的能力，需要时导入后到表单里编辑。
- 官方行写不进的键忽略并逐键备注，不静默丢弃：`ServerDraft` 形态固定没有透传通道，静默丢键会让「导入成功」掩盖配置丢失；逐键备注把取舍如实交给用户。
- 导入进行中不可关闭弹窗：官方无法中止写入，关掉弹窗等于丢弃尚未展示的逐台结果。
- 弹窗挂 `shell.overlay` 常驻、动作行只发请求：connectors.actions 单元随 Connectors 标签页视图切换卸载，弹窗随行卸载会丢掉进行中的导入与结果。
- host half 保持 no-op 插件行：client bundle 进 boot 依赖宿主已激活的插件行（仓库强制约定），host 侧确实无事可做。
