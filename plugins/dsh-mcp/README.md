# @weilence/dsh-mcp

DSH web 插件：在官方 Plugins 页 Installed 侧栏贡献独立的**「MCP 服务器」**分区，分区标题右侧 `+` 菜单提供**「JSON 导入」**——粘贴业界标准 MCP 服务器 JSON，预览解析结果后逐台导入为 Connectors 自定义 MCP 服务器（官方 `connectors` Remote 写 profile patch 行，写入即挂载，无需 HMR / 重启）；在会话头部右侧工具区增加 **MCP 服务器** 入口，查看 MCP 管理器当前登记的服务器、实时状态与详情，并可逐台探测工具。

## 功能

- **入口**：Plugins 页 Installed 侧栏的「MCP 服务器」分区标题右侧 `+` 菜单 →「JSON 导入」（DSH 0.4 的官方 Connectors 动作区不再向第三方开放追加按钮）。Connectors 捆绑包未启用时不出现本分区。
- **粘贴解析**：支持 `{"mcpServers": {...}}` 包装、`{"名称": {...}}` 直接映射与单个服务器对象（名称从 command / URL 自动推导）三种等价写法；stdio 与 streamable-http 两种传输形态，`type: sse` 归一为 streamable-http 并备注。
- **导入前预览**：逐台展示传输形态与端点；转换备注（被忽略的键、自动命名、SSE 弃用）；问题清单（名称非法、缺 command / url、`${PLUGIN_ROOT}` 占位符）；名称冲突预检（与现有服务器或粘贴批内重名，按官方凭据引用前缀归一判定）；官方保存校验会拒绝的静态形态（空键名、`__jsExpr` 保留键、非法 url）提前提示。
- **逐台写入**：每台写入前先从官方服务器列表流取当前 revision（乐观并发，与官方 Connectors 页同源），再经 `connectors.saveServer` 新建 `mcp-server-<名称>` 行——官方做行 schema 校验、凭据处理并立即挂载；一台失败不影响其余，失败原因（官方拒绝原文）逐台展示在结果清单里。导入结束后，每台成功写入的服务器旁提供**「在 Connectors 中查看」**：经官方 `pluginNavigation.openSection` 直接打开该服务器的详情页（导航服务缺席时不显示该入口）。
- **导入进行中不可关闭弹窗**：官方无法中止写入，结果只在此弹窗展示。

## MCP 服务器状态

- **入口**：会话头部右侧工具区（`conversation.session.header.utilities`）的图标按钮，打开的弹窗挂在常驻 `shell.overlay` 槽位。入口常驻；`remote:mcpManager` 缺席时弹窗明确提示不可用。
- **列表**：订阅官方 `ctx.remote.mcpManager.watch` 流，实时展示 MCP 管理器当前登记的服务器——包含配置条目、插件注册条目与服务器行，停用、失败和已移除但仍在清理的条目也按状态列出并标注。工具数、连接时间、重连次数、下次重试时间、最近错误、OAuth 授权阶段等信息在详情里给出。
- **探测**：详情内手动点击「探测」才调用 `ctx.remote.mcpManager.probe`，以一次独立连接返回服务器身份与工具名（截断时注明数量），同时展示连接关闭与清理结果；不触碰活动实例，OAuth 条目可能按官方语义刷新过期令牌。
- **限制**：只列出 MCP 管理器治理的服务器——静态 `@deepseek-ai/dsh-mcp-client` 行与 agent preset 作用域内的实例不在其中；官方 `mcpManager` Remote 不提供传输方式、URL / command 等配置字段。

## 映射与限制

- 官方 ServerDraft 形态固定，JSON 里官方行写不进的键（`disabled`、`toolCallTimeoutMs`、`failOnStartupError`、`reconnect` 及其他未知键）**忽略并逐键备注**，不静默丢弃。
- `auth` 固定为 `none`：不从 JSON 猜测鉴权形态；`Authorization` 头作为普通 header 原样落行（官方校验在无鉴权形态下放行），headers / env 值明文进 patch 行（与粘贴来源一致）。需要凭据引用化或 OAuth 的服务器，导入后到官方表单里编辑。
- 名称沿用官方约束 `^[A-Za-z0-9_-]{1,32}$`，决定模型侧工具名前缀 `mcp__<名称>__*`。

## 从 0.1.x 迁移

0.1.x 的「MCP 管理」侧栏面板（两份 `.mcp.json` 的查看 / 编辑 / 动态挂载）已移除；磁盘上已有的 `~/.dsh/mcp.json` 与 `<工作区>/.mcp.json` 原样保留、不再被读写，也不再自动挂载。要迁移其中的服务器：复制文件内容 → Plugins 页 Installed 侧栏「MCP 服务器」分区的 `+` 菜单「JSON 导入」粘贴导入。注意迁移备注里被忽略的键（如 `toolCallTimeoutMs`、`reconnect`）如仍需要，导入后在 profile patch 里手工补回。

## 前置条件

- 官方 Connectors 捆绑包已启用（`remote:connectors` Remote 在位）。
- profile 能保存自定义服务器：configuration editor、plugin manager、credentials 与 MCP manager 四个服务齐备；不满足时弹窗内明确提示。
- 查看 MCP 服务器状态需要官方 MCP 管理器 Remote（`remote:mcpManager`）在位；不在位时入口仍显示，弹窗说明原因。

## 安装

```bash
dsh plugin --profile <name> add @weilence/dsh-mcp
```

安装后重启宿主生效；宿主启用 HMR 时刷新页面即可在 Plugins 页 Installed 侧栏的「MCP 服务器」分区 `+` 菜单看到「JSON 导入」。
