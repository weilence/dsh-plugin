# dsh-mcp 陷阱

本文件承载实证事实、易错点、禁止事项与排查线索；行为规格见 [docs/spec.md](spec.md)，取舍理由见 [docs/decisions.md](decisions.md)。

- 易错——凭据引用前缀归一必须用官方同一表达式：`MCP_${name}_` 整体大写后把 `[^A-Z0-9_]` 折叠为 `_`，**含边界字符一起折叠**，不能只归一名称本体：`a-b` 与 `A_B` 同主（`MCP_A_B_`），但 `context7` 与 `CONTEXT-7` 不同主（`MCP_CONTEXT7_` ≠ `MCP_CONTEXT_7_`）——减号位置不同，折叠结果不同。名称占用与批内重复判定都走 `credentialPrefix`。
- 易错——`connectors.saveServer` 的 revision 在每台写入后立即失效（列表变更触发新帧）：批量导入必须逐台现取首帧 revision，复用上一台的 revision 会收到 `connectors/conflict`。
- 实证——官方 Remote 线上编码**按形参数量校验实参**：`saveServer` 声明 `(draft, revision, id)` 三个参数，`id` 类型上可选但调用必须显式传满三个实参（新建行传 `undefined`，官方表单同款）；只传两个会被拒——`client api: connectors/saveServer expected 3 argument(s), got 2`，发生在进 host 之前，不是业务拒绝。
- 禁止——绕过官方 `saveServer` 直接编辑 profile patch：会跳过官方行 schema 校验、凭据引用归属与回滚语义（写入后行起不来时官方会恢复 patch）。
- 易错——0.4 起 `connectors.actions` 槽位已移除，不能再向官方 Connectors 分区追加按钮；导入入口由 `@deepseek-ai/dsh-client-ui-plugin-manager/client` 提供的公开 `pluginSections` 服务注册为独立分区，`ctx.remote.connectors` 方法面仍只做 type-only 的 `@deepseek-ai/dsh-client-ui-connectors/remote` 引用（`RemoteResult` 包装、流句柄）。构建期 type import 被擦除，运行时 require 不落这些入口——若改成值导入，client bundle 会 require 宿主模块表外的模块而启动失败。
- 易错——分区快照必须做引用稳定的 `HostObservable`：标题与菜单文案按当前语言缓存，语言变化时失效缓存并通知观察者。弹窗不要挂进分区或随 Plugins 页卸载：离开页面会让分区订阅失效，进行中的导入会连弹窗一起消失；必须挂 `shell.overlay` 常驻单元，经请求桥联动。
- 易错——官方 `watchServers` 流的 `for await` 提前 return 即取消订阅（`RemoteStreamHandle` 的约定）：取首帧的 `currentList` 依赖这个语义，不要为「读一帧」改挂常驻流。
- 易错——Connectors 分区条目的 id 是 `server:<服务器行 id>`，自定义 MCP 服务器行 id 为 `mcp-server-<名称>`：跳转必须传 `openSection('connectors', 'server:mcp-server-<名称>')`，只传名称或漏掉前缀会定位不到条目。导航服务可能缺席或随插件重载消失，必须经 client 侧来源可选跟踪，不能在安装时写死引用。
- 内联依赖事实——client 产物内联本仓 workspace 包（`@dsh-plugins/client-ui`、`@dsh-plugins/shared`）；第三方运行时 import 只有 react（宿主模块表供给）。`@deepseek-ai/dsh-client-ui-connectors` 等平台包一律 devDependencies + catalog 同版本，只做类型引用。
- 易错——`ctx.remote.mcpManager.watch()` 返回 `RemoteStreamHandle`（`AsyncIterable` + `send` / `end` / `dispose`）：打开弹窗时订阅、关闭 / 重试 / 切换 / 卸载时调用 `dispose`；迭代抛错或意外结束都不能静默停在旧列表，需在弹窗内展示原因并允许重试。
- 易错——管理器 Remote 可用性用 `ctx.inject(['remote:mcpManager'], …)` 跟踪并写入 client 侧来源，但入口与弹窗的 slot 注册必须在该条件作用域之外；否则管理器缺席时整个入口消失，违背入口常驻约定。`remote:`、`uiSession:` 是 0.4 的关联服务键写法；`ctx.remote.xxx` / `ctx.uiSession.xxx` 的属性访问仍保留点号。
- 易错——官方 `mcpManager` Remote 只覆盖管理器治理的服务器与状态（`watch` / `probe` / `restart`），静态 `dsh-mcp-client` 行、agent preset 作用域实例和传输方式 / URL / command 配置都不在其中；不要靠猜管理器内部状态补齐这些字段。
- 易错——`mcpManager.probe` 返回 `RemoteResult<McpProbeResult>`：`answer.ok === false` 是请求级拒绝；`answer.ok === true` 后还要看 `value.ok` 区分连接 / 列工具成功与失败，并单独展示 `closeConfirmed` 与 `cleanupError`。
- 易错——`conversation.session.header.utilities` 的槽位类型来自 `@deepseek-ai/dsh-client-ui-conversation/client` 的 type-only import（devDependencies + catalog，产物不产生运行时 require）；只靠其他包的间接类型不会在本包的类型封闭面里稳定带入该 slot key。
