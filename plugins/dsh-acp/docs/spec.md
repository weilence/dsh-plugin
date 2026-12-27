# docs/spec.md — 定位与强制约定

本文件承载 dsh-acp 的定位、运行模型与强制约定；架构复用、传输、测试与使用细节按文末「文档索引」读取 docs/ 其余文件。

## 定位

面向已经运行的 DeepSeek Harness Desktop runtime 的本地 ACP v1 桥接插件（`@weilence/dsh-acp`，host-only，无 client bundle、无面板、无 HTTP 路由）：

- 外部标准 ACP 客户端通过一个小型 stdio 代理 CLI 连接 Desktop 进程内的本插件，由插件把 ACP 会话映射到 Desktop 的 `sessionController`、工作区注册表与审批链。
- 不启动 `dsh --profile acp` 新 runtime，不把官方 acp-app startup profile 加载进 Desktop，不创建第二条 Agent 运行路径。
- 状态（随机令牌、generation、enabled、endpoint、pid、桥接归属会话 id）持久化在 `$DSH_HOME/dsh-acp-server/`（可用 `stateDir` 覆盖）；不写入 Desktop 会话文件，不读写用户凭据。
- 包名与仓库目录由 `@weilence/dsh-acp-server` / `plugins/dsh-acp-server` 更名为 `@weilence/dsh-acp` / `plugins/dsh-acp` 后，内部插件 ID（`name` 导出与 `cordis.patch.yml` 行 id `dsh-acp-server`）、默认状态目录 `dsh-acp-server`、`state.json`/`owned.json` 格式、ACP 协议与握手均保持不变，复用既有令牌与归属记录；旧 CLI 别名 `dsh-acp-server` 保留。

## 运行模型

- host half 在 loader 树中占一条以包名为 name 的插件行，`inject = ['sessionController', 'sessionPersistence', 'workspaceRegistry', 'sessions', 'agents', 'llm']`。
- 监听端点为 Windows 命名管道或 POSIX Unix 域套接字，不接受 TCP 端口；每条已认证连接创建独立的官方 SDK `AgentApp` 与 NDJSON 流，连接之间不共享 JSON-RPC 请求状态。
- 会话身份与生命周期归属仍由 Desktop 所有：创建走 `ctx.sessionController.create`，恢复/解析走 `resolveAgent`，提示走 `prompt`（`mode: 'queue'`），取消走 `cancel`，列表与状态走 `list`/`state`，持久化头走 `ctx.sessionPersistence.stat`。本插件不调用 `ctx.agents.create/resume/dispose`，不直接 append Session 日志，不给同一 session 创建第二个 Agent。
- 工作区归组：新建时按规范化 cwd 查找已存在 workspace 的默认环境资源；主目录命中走 `sessionController.create({ workspaceId })`，附加资源命中先 `create({ cwd })` 再 `workspace.attachSession`；未命中只用 cwd 创建，不新建、重命名或删除用户工作区。
- 默认 `scope: 'owned'`：只列出、接入本桥接创建或接管过且记录在 `owned.json` 的会话。显式 `scope: 'shared'` 才允许列出、接入未归属的现有 Desktop 会话（包括运行中、排队中和待审批输入）。两种 scope 都允许同一已有会话被多个 ACP 连接与 Desktop 同时列出、恢复和排队提示，不再因会话忙碌或已挂载而拒绝；旧 `scope: 'idle'` 已移除并显式报错，需要共享时配置 `shared`。

## 强制约定

- 会话管理只走官方公开服务：`sessionController` / `workspaceRegistry` / `sessionPersistence` / 宿主事件；不得绕开宿主所有权、writer 锁、归档或预设策略。`resolveAgent` 返回的同一 Agent 直接复用，不保留第二次创建路径。
- `session/resume` 必须依次检查 scope 归属、持久化 header（subagent 拒绝、cwd 必须匹配），之后才 `resolveAgent` 并返回配置；`resolveAgent` 复用宿主现有 live Agent，不创建第二个 Agent，也不再检查 running/queue/pendingInput 或已挂载。检查失败不得 attach。
- `session/prompt` 以每次提示独立的 pending 工作，按本次 `requestId` 关联 `agent/inbox/claimed` 的 `rpcId` 与回合号；同一会话可同时存在多个客户端或同一客户端的在途/排队提示，各自只认自己回合的 `turn/end` / `agent/error`。更新按会话广播给所有已挂载连接；每个连接维护独立的输出队列。收到 `session/cancel` 时只处理该连接自己的 pending：已在途回合必须同时满足 `turnOwners` 归属、`activeTurn` 一致、Agent 仍是当前实例时才调用 `sessionController.cancel`；尚未认领的队列项通过 `updateQueue({ itemId, action: 'remove' })` 精确移除。无法安全定位队列项时不调用宿主 cancel，保留取消意图，等该提示被认领后再仅取消自己的回合；无本连接 pending 时忽略，不取消 Desktop 或其他客户端的任务。
- 客户端断开只清理本连接的 ACP 资源（挂载关系、该连接的 pending、SDK 连接），不关闭 Desktop、不 dispose Agent、不取消已在宿主运行的回合、不删除会话；`session/close` 仅在**本连接**有在途 prompt 时明确拒绝 busy，否则只解除本连接挂载，不影响其他连接。
- 审批只在请求 Agent 仍是 `ctx.agents.get(id)` 返回的同一实例、`callId` 能映射到本桥接追踪的 `tool/call` 回合、且该回合属于某个仍存活且已挂载的 ACP 提示时接管 `approval/request`（使用 `prepend`）：只向该提示的发起连接发 `session/request_permission`，其他连接与 Desktop 不受影响；无法识别归属时调用 `next()` 交还 Desktop 审批链。选项固定为 `allow-once` / `reject-once`；只有精确 `allow-once` 映射为 `allowed-once`，`cancelled` 映射为 `cancelled`，其余一律 `rejected`；请求失败或归属连接已关闭时调用 `next()` 交还 Desktop 审批链（无 answerer 时按宿主语义 fail closed）。不得自动接受、不得推断持久授权。
- 能力如实声明：`promptCapabilities` 的 image/audio/embeddedContext 全为 false；`mcpCapabilities` 的 http/sse 为 false；只声明 `list` / `resume` / `close`，不声明 `loadSession`、delete、fork、mode。未实现方法不注册 handler；非空 `mcpServers` 与 `additionalDirectories` 显式拒绝。
- 传输认证独立于 ACP：握手令牌只来自受保护状态文件，不通过命令行参数、环境变量、URL、日志、stdout 或错误消息传递；代理 stdout 只能出现 ACP NDJSON 协议帧。握手失败、超限帧、超时与停用一律关闭连接。
- 令牌轮换递增 generation 并踢掉现有连接；停用关闭监听器与现有连接并清空 endpoint；启用重新监听。状态同步由 `fs.watchFile` 轮询加每次认证实时读取状态文件双重保证（轮询间隔 200ms 仅用于撤销已连接会话）。
- 不向外部暴露 shell、文件读写、凭据或内部 RPC；不添加 ACP 以外的扩展方法；不监听 `0.0.0.0` 或局域网地址。

## 文档索引

- [docs/architecture.md](architecture.md)：官方代码复用、适配器结构、会话/审批/并发生命周期、与官方 `dsh-acp` 的差异及兼容风险。
- [docs/transport.md](transport.md)：本地端点、握手协议、状态文件、令牌轮换/停用/启用、代理 CLI 与安全边界。
- [docs/tests.md](tests.md)：单测/集成测试地图、隔离 mock 宿主与运行方式、未验证范围。
- [README.md](../README.md)：安装、客户端配置示例、功能支持矩阵与已知限制。

全仓约定（双 half 架构、catalog、测试分层、格式与提交规范）见根 AGENTS.md 与 docs/ 索引。
