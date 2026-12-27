# dsh-mcp 行为规格

本文件承载 @weilence/dsh-mcp 的功能与行为规格：是什么、怎么表现；取舍理由见 [docs/decisions.md](decisions.md)，易错与禁止事项见 [docs/traps.md](traps.md)，测试见 [docs/tests.md](tests.md)；全仓约定见根 AGENTS.md 文档索引，本文只记插件特有事实。

## 插件定位

- Plugins 页 Installed 侧栏独立「MCP 服务器」分区的**「JSON 导入」**：粘贴业界标准 MCP 服务器 JSON，逐台导入为 Connectors 自定义 MCP 服务器（profile patch 的 `mcp-server-<名称>` 行，装载 `@deepseek-ai/dsh-mcp-manager/server` 行插件）。全部写入经官方 `connectors` Remote 的 `saveServer`——行 schema 校验、凭据处理、revision 乐观并发、写入即挂载都是官方语义，本插件不自建持久化、不自建挂载、不写任何文件。DSH 0.4 的官方 Connectors 分区没有可追加动作的扩展槽，本插件的入口是相邻的独立分区。
- 会话头部右侧工具区（`conversation.session.header.utilities`）的**「MCP 服务器」**入口：打开常驻弹窗，经官方客户端 `mcpManager` Remote 的 `watch` 流查看受管服务器实时状态，点单台查看完整状态与 OAuth 授权态，并按需用 `probe` 查看服务器身份与工具名。
- 宿主 half 为 no-op（无服务占用），按仓库约定保留以包名为 name 的插件行；功能全部在 client half。
- 0.1.x 的两份 `.mcp.json` 管理面板已整体移除；存量文件原样保留、不再读写（迁移路径见 README）。

## 入口与装配

- client half 声明 `inject = ['slots', 'locale', 'remote']`；在 `ctx.inject(['pluginSections', 'remote:connectors'], …)` 条件作用域里通过 `scope.pluginSections.register` 注册独立分区——Connectors 捆绑包未启用（Remote 缺席）时不注册分区。
- 分区快照：`id: dsh-mcp`、`order: 1`、中文分区标题「MCP 服务器」（沿用 `mcp.action` 词条），`entries: []`，`action: { id: 'mcp-import', label, items: [{ id: 'import-json', onSelect: 打开导入弹窗 }] }`；`src/client/import-section.ts` 生成随语言变化重建的 `HostObservable`，只在 Plugins 页订阅时挂监听。
- `shell.overlay`（常驻槽）：持有导入弹窗本体，经 `src/client/requests.ts` 的请求桥从分区 `+` 菜单接收打开状态。分区只在 Plugins 页挂载，弹窗与进行中的导入不能随页面 / 路由切换卸载。
- `conversation.session.header.utilities`（list 槽）：`id: dsh-mcp.status`、`order: -4`（官方 session-panel 为 -10、liveshare 为 -7、schedule 为 -5、溢出菜单为 0），图标按钮点击只发起打开请求。`ctx.inject(['remote:mcpManager'], …)` 只把可用的管理器写入 client 侧来源；入口注册在该条件作用域之外，管理器 Remote 缺席时按钮常驻、弹窗内明确提示不可用。
- `shell.overlay` 另持有 MCP 状态弹窗（`id: dsh-mcp.status-dialog`），经独立的请求桥接收打开状态；弹窗打开期间订阅列表流，关闭、切换、重试或卸载时释放订阅，探测请求随选择切换 / 关闭 / 卸载中止。
- 官方 Plugins 页导航服务 `pluginNavigation` 由 `ctx.inject(['pluginNavigation'], …)` 可选跟踪并写入 client 侧来源，导入弹窗据此决定是否提供跳转；服务消失时入口随之消失，不阻塞导入与结果展示。
- 多语言词典 `dsh-mcp` 走宿主 locale 服务（机制见根 `docs/i18n.md`）；取消 / 关闭走 common 词条。

## 解析方言（`src/mcpConfig.ts` 的 `fromStandardJson`）

- 三种等价写法：`mcpServers` 包装 / `{"名称": {...}}` 直接映射 / 单个服务器对象（名称从 command 或 URL 推导，清洗进 `^[A-Za-z0-9_-]{1,32}$`）。
- 传输形态按 `type` 归一（`stdio` / `streamable-http` / `http`，`sse` 归一为 streamable-http 并备注弃用），`type` 缺省按 command / url 推断。
- 只映射官方行能落盘的键：stdio 取 `command` / `args` / `env` / `cwd`，HTTP 取 `url` / `headers`；跨传输形态的专属键、`disabled`、`toolCallTimeoutMs`、`failOnStartupError` 与一切未知键**忽略并逐键备注**（官方 ServerDraft 形态固定，没有透传通道）。
- `${PLUGIN_ROOT}` 类占位符条目进 problems（官方行没有解析语境）；顶层结构问题抛带词典描述子的 `ConfigError`；单台问题进 problems 不影响其余。

## 预览（弹窗第二阶段）

- 逐台展示名称、传输形态、端点摘要（`endpointOf`）与转换备注。
- 问题清单（`IssueList`）：解析 problems + 名称冲突（`nameConflicts`，与现有服务器及粘贴批内重名，按官方凭据引用前缀 `MCP_<名称>_` 归一判定——同主名称会共用凭据引用命名空间）。
- 每行的静态保存风险（`rowProblems`，官方保存校验的纯 JSON 可判定子集）：空键名、`__jsExpr` 保留键（Loader 会当表达式执行）、url 非 http/https。
- 列表流不可用（profile 缺 configuration editor / plugin manager / credentials / MCP manager）时整页明确提示，导入按钮仍可点但逐台结果会报同一原因。

## 导入链路（`src/importer.ts`）

- 每台写入前调用 `currentList`：打开官方 `connectors.watchServers` 流取**首帧**即断开——流在每次行变更后都会重发一帧，首帧的 revision 就是当前值（多台串行写入时逐台现取，不用过期 revision）。
- `draftOfRow` 把解析行映射为官方 `ServerDraft`：`auth` 固定 `none`（不从 JSON 猜测鉴权），headers / env 以普通键值行映射（`secret: false`，值明文进 patch 行，与粘贴来源一致；Authorization 头原样保留，官方校验在无鉴权形态下放行）。
- `saveServer(draft, revision, undefined)`（新建行、无 id）：`answer.ok` 为假即官方拒绝，失败原因原样进该台结果；一台失败不影响其余。`onOutcome` 逐台回调驱动弹窗的进行时清单。
- 导入进行中弹窗不可关闭（官方无法中止写入，结果只在此展示）；结束后展示逐台成功 / 失败清单与汇总，成功行在导航服务在位时提供「在 Connectors 中查看」——调用官方 `pluginNavigation.openSection('connectors', 'server:mcp-server-<名称>')` 并关闭导入弹窗，导入进行中不提供该动作。

## MCP 状态与探测（`src/mcpStatus.ts` + `src/client/McpStatusDialog.tsx`）

- 列表来源：`followMcpServers` 调 `manager.watch()` 逐帧回调，展示 `McpManagedServerView` 的 `name`、`configured`、`status` 与 `authorization`，顺序同管理器列表。停用、失败与已移除但仍在清理的条目都列出；配置已移除的条目前置「已从配置移除」说明。
- 列表流通路：`watch` 抛错或意外结束（非弹窗主动释放）都转成行内错误并提供「重试」；重试重建订阅，打开期间管理器 Remote 出现或消失时自动重新订阅或转入不可用提示。
- 状态详情：`describeMcpServer` 把每种 `McpManagedServerStatus` 映射为状态标签语气与详情行（工具数、连接时间、尝试次数、下次重试时间、最近错误、连接关闭确认与清理错误）；`describeAuthorization` 按 OAuth 阶段展示并保留授权地址与错误原文。
- 探测：详情按钮按需调用 `manager.probe(name, signal)`，返回的 `RemoteResult` 先判请求级成败，再按探测结果的 `ok` 区分成功（服务器身份、工具名、截断数量与清理结果）与失败（连接 / 读取工具阶段的原文与耗时）；已移除、未配置的条目禁用探测。
- 限制：管理器只治理其登记的服务器，静态 `@deepseek-ai/dsh-mcp-client` 行与 agent preset 作用域内的实例不在列表中；官方 `mcpManager` Remote 不暴露传输方式、URL / command 等配置字段，故弹窗不展示这些字段。

## 结构导览

- `src/index.ts`：host half no-op（保留插件行）。
- `src/mcpConfig.ts`：标准 MCP JSON 解析（方言、备注、问题分流）与端点摘要，纯函数。
- `src/importer.ts`：官方 ServerDraft 映射、凭据前缀归一、名称冲突与静态保存风险预检、逐台导入编排，纯函数（Remote 面类型来自 `@deepseek-ai/dsh-client-ui-connectors` 的 `/remote` 声明合并）。
- `src/mcpStatus.ts`：受管服务器状态 / 探测结果的词典消息映射，以及列表流订阅 `followMcpServers`。
- `src/client.tsx`：装配（词典注册 + 管理器来源跟踪 + 条件作用域 + 分区注册 + 导入与 MCP 状态各自的槽位）。
- `src/client/import-section.ts`：Installed 分区快照源（本地化标题、`+` 菜单项、语言变化失效与订阅生命周期）。
- `src/client/ImportDialog.tsx`：导入弹窗（shell.overlay 常驻单元，阶段机 input → preview → importing → done）。
- `src/client/McpStatusAction.tsx`：会话头部右侧的 MCP 状态入口按钮（conversation.session.header.utilities 单元）。
- `src/client/McpStatusDialog.tsx`：MCP 状态弹窗（shell.overlay 常驻单元：列表 ⇄ 详情、OAuth 授权态与按需探测）。
- `src/client/ImportOutcomeList.tsx`：逐台写入结果清单（等待 / 写入 / 失败原因；完成后的成功行可带查看动作）。
- `src/client/navigation-source.ts`：官方 Plugins 页导航服务的 client 侧可用性来源（引用稳定、订阅生命周期归观察者）。
- `src/client/manager-source.ts`：管理器 Remote 的 client 侧可用性来源。
- `src/client/requests.ts`：动作单元 → 常驻单元的打开请求桥（导入与 MCP 状态各持一个实例）。
- `src/client/locales.ts`：词典与消息描述子（`PanelMessage`，渲染期取词）。
