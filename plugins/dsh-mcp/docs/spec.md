# dsh-mcp 行为规格

本文件承载 @weilence/dsh-mcp 的功能与行为规格：是什么、怎么表现；取舍理由见 [docs/decisions.md](decisions.md)，易错与禁止事项见 [docs/traps.md](traps.md)，测试见 [docs/tests.md](tests.md)；全仓约定见根 AGENTS.md 文档索引，本文只记插件特有事实。

## 插件定位

- 官方 Connectors 页（Plugins 页标签）动作区的**「JSON 导入」**：粘贴业界标准 MCP 服务器 JSON，逐台导入为 Connectors 自定义 MCP 服务器（profile patch 的 `mcp-server-<名称>` 行，装载 `@deepseek-ai/dsh-mcp-manager/server` 行插件）。全部写入经官方 `connectors` Remote 的 `saveServer`——行 schema 校验、凭据处理、revision 乐观并发、写入即挂载都是官方语义，本插件不自建持久化、不自建挂载、不写任何文件。
- 宿主 half 为 no-op（无服务占用），按仓库约定保留以包名为 name 的插件行；功能全部在 client half。
- 0.1.x 的两份 `.mcp.json` 管理面板已整体移除；存量文件原样保留、不再读写（迁移路径见 README）。

## 入口与装配

- client half 声明 `inject = ['slots', 'locale', 'remote']`；在 `ctx.inject(['remote.connectors'], …)` 条件作用域里注册两个槽位——Connectors 捆绑包未启用（Remote 缺席）时不注册任何入口，组合里出现 Remote 时作用域自动进入（与官方 Connectors 页同款装配）。
- `connectors.actions`（list 槽）：`id: dsh-mcp.import-json`、`order: -2`（官方 import-servers 为 -1、add-server 为 0），outline 小按钮，点击只发起打开请求。
- `shell.overlay`（常驻槽）：持有导入弹窗本体，经 `src/client/requests.ts` 的请求桥从动作单元接收打开状态——动作行随 Connectors 标签页视图切换卸载，弹窗与进行中的导入不能随之卸载。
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
- `saveServer(draft, revision)`（新建行、无 id）：`answer.ok` 为假即官方拒绝，失败原因原样进该台结果；一台失败不影响其余。`onOutcome` 逐台回调驱动弹窗的进行时清单。
- 导入进行中弹窗不可关闭（官方无法中止写入，结果只在此展示）；结束后展示逐台成功 / 失败清单与汇总。

## 结构导览

- `src/index.ts`：host half no-op（保留插件行）。
- `src/mcpConfig.ts`：标准 MCP JSON 解析（方言、备注、问题分流）与端点摘要，纯函数。
- `src/importer.ts`：官方 ServerDraft 映射、凭据前缀归一、名称冲突与静态保存风险预检、逐台导入编排，纯函数（Remote 面类型来自 `@deepseek-ai/dsh-client-ui-connectors` 的 `/remote` 声明合并）。
- `src/client.tsx`：装配（词典注册 + 条件作用域 + 两个槽位）。
- `src/client/ImportAction.tsx`：动作按钮（connectors.actions 单元）。
- `src/client/ImportDialog.tsx`：导入弹窗（shell.overlay 常驻单元，阶段机 input → preview → importing → done）。
- `src/client/requests.ts`：动作单元 → 常驻单元的打开请求桥。
- `src/client/locales.ts`：词典与消息描述子（`PanelMessage`，渲染期取词）。
