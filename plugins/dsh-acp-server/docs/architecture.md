# 官方代码复用与适配架构

## 版本基线

- 检查的是 npm 公开发布的 `@deepseek-ai/dsh-acp@0.4.0-rc.1`（tarball 内含 `lib/`、`src/`、`lib/types/`），与 Desktop 0.4.0-rc.1 安装包内自带的 `@deepseek-ai/dsh-acp` 版本一致（安装包 asar 内读到同名同版本）。
- 发布包依赖 `@agentclientprotocol/sdk@1.4.0` 与 `zod@4.6.6`；本插件运行时依赖固定为两者，不使用上游 master 的更新 SDK 形态。上游 master 的 `packages/acp/acp/src/index.ts` 与已发布源码在 SDK 导入、类型和实现细节上可能继续演进，本次只以发布包为契约。
- 发布版 `@deepseek-ai/dsh-acp` 的公开入口只导出 `name`、`inject`、`Config`、`apply`，以及未类型化的 `./src/*` TypeScript 源码子路径；没有导出可复用的 `AcpSession`、`AcpModelControl` 或消息投影函数。

## 为什么不能直接调用官方 apply

已核对发布版 `apply(ctx, config)`：

1. `apply` 只接受一个 `config.stream`，每条连接调用一次只能在子 scope 内挂载官方 stdio server，但会话工厂 `AcpSession.create/resume` 直接调用 `ctx.agents.create/resume`，绕开 `sessionController` 的预设、工作区归组、归档门控与所有权判定。
2. 官方 `resumeSession` 对 `sessions.has(id) || activating.has(id) || ctx.sessions.get(id) !== undefined` 一律拒绝；`newSession` 不登记到 Desktop 工作区注册表；`listSessions` 只列官方持久化列表并排除活跃会话。
3. 官方 `AcpSession.close` 会取消并 dispose Agent、flush 后销毁会话资源；客户端连接关闭时 `quiesce` 会关闭所有官方拥有的 Agent。这不符合「连接断开不得关闭 Desktop 或取消用户其它任务」以及在 Desktop 中继续保留/查看会话的要求。
4. 官方 `approval/request` 处理只针对官方 `owns` 的 Agent；无法覆盖通过 `sessionController` 管理、可能同时在 Desktop UI 打开的会话。
5. `apply` 依赖 `ctx.effect` 的生命周期钩子并捕获 `sessionPersistence`；在每条连接上重复挂载会重复注册全局事件监听与审批瀑布监听，且无法按本插件的 scope/挂载规则做隔离。

因此本插件不调用官方 `apply`，也不把 `dsh-acp` 的 `AcpSession` 或官方 acp-app startup profile 加载进 Desktop。官方 SDK 仍作为协议客户端/服务端实现被完整复用，最小适配层只负责「Desktop 会话服务 ↔ ACP 请求/事件」之间的事实转换。

曾评估用 `ctx.plugin`/子 scope 为每条连接挂载官方 `apply(ctx, { stream })`：公开入口只有 `apply`，其内部始终用传入 ctx 的 `agents`/`sessions`/`llm` 直接创建并独占 Agent，没有可注入的会话工厂或受控 Desktop `sessionController` 适配点；子 scope 只会隔离事件监听，不能改变其 ACP-owned 生命周期和连接结束时的 Agent 销毁语义，也不能满足「不关闭/不取消 Desktop 用户任务」的要求，因此没有采用。

## 复用比例与具体方式

| 层                                                                                    | 来源                                                                       | 本插件做法                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACP v1 JSON-RPC 2.0、方法名、params/response schema 校验、超时/取消信号、请求 id 关联 | `@agentclientprotocol/sdk@1.4.0` 运行时                                    | 直接使用 `agent()` / `methods` / `ndJsonStream` / `RequestError` / `PROTOCOL_VERSION`，不重写协议栈；每条连接独立 `AgentApp`                                                                                                                                                                                         |
| 传输流                                                                                | SDK `ndJsonStream` + 本插件 `transport.ts`                                 | SDK 负责 NDJSON 编解码与消息序列化；本插件负责命名管道/UDS、认证握手、帧上限、连接上限、写超时与反压写入                                                                                                                                                                                                             |
| 模型/推理配置                                                                         | 发布版 `@deepseek-ai/dsh-acp/src/model-control.ts`（约 180 行）            | 按原逻辑移植为 `src/model-control.ts`：模型值编码、provider 分组、推理档位与 provider 默认档、串行化与下一回合选择；仅把 `brandString` 换成类型边界断言，错误类型改为本地 `ModelConfigError`，不改变语义                                                                                                             |
| 消息/工具更新投影                                                                     | 发布版 `src/updates.ts`、`src/content.ts`、`src/codec.ts` 相关纯规则       | 按原逻辑移植为 `src/protocol.ts`：assistant reasoning/text 块 → `agent_thought_chunk`/`agent_message_chunk`，tool call/result → `tool_call`/`tool_call_update`，回合结束原因映射，resource_link 文本降级，空提示/不支持内容拒绝；不引入 `tokenMeter`（不上报 `usage_update`），不读取附件库（图片输入/输出均不声明） |
| 会话列表游标                                                                          | 发布版 `src/index.ts` 的 cursor 规则                                       | 按同样的 base64url JSON + 规范化校验与 keyset 比较移植，排序键改用宿主 `SessionSummary.updatedAt`                                                                                                                                                                                                                    |
| 会话生命周期、所有权、scope、工作区、审批、断开处理                                   | 本插件 `src/adapter.ts`、`src/index.ts`                                    | 自实现薄适配，只调用 Desktop 公开服务与事件；不复制官方 `AcpSession`、MCP mount、attachment 或权限实现                                                                                                                                                                                                               |
| 认证、凭据状态、代理 CLI                                                              | 本插件 `src/store.ts`、`src/transport.ts`、`src/proxy.ts`、`src/shared.ts` | 自实现，与 ACP 协议层解耦；代理不依赖任何 `@deepseek-ai/*` 运行时包                                                                                                                                                                                                                                                  |

按最终源码计，协议/传输栈完全由官方 SDK 承担；从发布版 `dsh-acp` 移植的模型配置与投影/游标纯逻辑共约 370 行（约占生产源码 2150 行的一成七），其余约八成为 Desktop 适配、所有权/scope、审批路由、认证与本地传输实现。移植代码保留来源说明，许可与版权声明见包内 `THIRD_PARTY_NOTICES.md`。没有使用 `@deepseek-ai/dsh-acp/src/*` 的运行时导入：发布包只提供 TypeScript 源文件子路径，宿主运行的是编译后的 ESM 插件，直接加载 `.ts` 源码依赖 Node 类型剥离能力且不属于稳定运行入口；`apply` 本身又不适用于受控 Desktop 会话。

## 适配器结构

- `src/index.ts`：Cordis `apply`，配置校验、状态协调器与监听器生命周期；插件卸载只清理桥接资源与 endpoint，不触碰 Desktop 会话/Agent。
- `src/adapter.ts`：`AcpBridge`。每个已认证连接创建 `AgentApp` 与连接状态；维护桥接归属集合、每会话挂载关系、每会话输出队列、pending prompt、模型控制缓存；注册/清理宿主事件监听。
- `src/model-control.ts`：模型与推理档位的 ACP `set_config_option` 实现。
- `src/protocol.ts`：提示内容收窄、更新投影、停止原因、列表游标、目录比较与 cwd 校验。
- `src/transport.ts`：`LocalAcpServer`，本地端点监听、认证握手、帧/连接/写超时限制与 Web Stream 适配。
- `src/store.ts`：`state.json` / `owned.json` 原子写入（tmp + rename + 0600/0700）、令牌轮换与启用停用、状态文件轮询。
- `src/proxy.ts`：独立 stdio 代理与 CLI 子命令。

## 会话生命周期

### 创建与归组（session/new）

1. SDK 校验参数；适配器要求 cwd 为绝对路径且指向已存在目录（`realpath` 规范化），拒绝非空 `additionalDirectories` 与 `mcpServers`。
2. 在 `workspaceRegistry.list()` 的默认环境资源中按规范化 cwd 找第一个匹配 workspace；主目录命中调用 `sessionController.create({ workspaceId })`；仅附加资源命中调用 `sessionController.create({ cwd })` 后 `workspace.attachSession(sessionId)`；未命中只按 cwd 创建。绝不调用 `workspaceRegistry.create` 或修改现有工作区属性。
3. 创建成功立即把 sessionId 持久化到 `owned.json`（桥接归属）；即使后续配置发现或连接中断，会话仍留在 Desktop 且可在后续连接中按归属恢复。
4. `sessionController.resolveAgent(sessionId)` 返回同一 live Agent；用 `AcpModelControl.options()` 生成 configOptions；最后挂到当前连接并返回 `{ sessionId, configOptions }`。挂载只在连接仍打开时发生。

### 确认恢复（session/resume）

顺序固定：参数校验 → 是否已挂载其他 ACP 连接（busy）→ scope 归属（owned 默认拒绝未归属；idle 允许未归属）→ `sessionPersistence.stat` 或 live header 存在、非 subagent、cwd 匹配 → `sessionController.state` 检查 `running`、`queue`、`pendingInput` → `resolveAgent`（由宿主负责 writer 锁/子代理所有权/预设策略）→ 配置选项 → 写入归属并挂载。任一步失败都不建立挂载、不改变 Desktop 会话。

### 列表（session/list）

读取 `sessionController.list()` 的被动摘要，过滤 subagent、无绝对 cwd、当前已挂载到 ACP 的会话；`owned` scope 只保留归属集合，`idle` scope 额外保留非运行中的未归属会话。按 `updatedAt` 降序、sessionId UTF-8 字节升序排序，使用 keyset cursor 分页（默认每页 100，配置可调）。列表读取不激活冷会话。

### 提示与更新（session/prompt）

- 入参只接受文本与 `resource_link`（按官方规则变为带 `[resource_link ...]` 标记的文本）；空/仅空白、图片、音频、嵌入资源在入队前拒绝。
- 生成新的 `requestId`，建立 pending（每会话最多一条）；调用 `sessionController.prompt({ sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] }, signal)`。请求接受后等待 `agent/inbox/claimed` 中同 `rpcId` 的消息确定 turn，再等该 turn 的 `turn/end`。
- `session/event` 持续把已提交的 assistant/tool 事件投影为标准 `session/update` 通知，按 `outputTail` 串行发送；返回 prompt 响应前等待前面所有更新发送完毕，保证通知与响应顺序。`agent/error` 在无匹配 `turn/end` 时把 prompt 以内部错误拒绝；`turn/end` 的 `error` 也映射为错误响应，其余按官方 `turnEndToStopReason` 映射。
- `session/cancel` 仅作用于本连接拥有的 pending prompt；已认领 turn 时调用 `sessionController.cancel` 并等待该 turn 结束（有 cancelRequested 时返回 `cancelled`）；尚未认领时不立即取消宿主其它回合，待该提示被认领后才取消。没有本桥接 prompt 时忽略 cancel，避免外部客户端停掉 Desktop 用户正在运行的工作。
- 连接断开/令牌轮换/停用：pending 本地结算为 cancelled，不调用宿主 cancel；挂载解除，不在途/排队中的工作继续留在 Desktop（文档明确）。

### 配置（session/set_config_option）

仅允许当前连接已挂载的会话；通过 `resolveAgent` 取 live Agent（不新建第二 Agent），用按 Agent 实例缓存的 `AcpModelControl` 串行修改模型/推理档位并返回完整 `configOptions`。不从 bridge 配置覆盖模型，不主动推送 `config_option_update`（客户端可通过设置响应或重连 `resume` 获取最新值）。

### 关闭（session/close）与断开

- `session/close`：要求当前连接已挂载；若该会话有在途 prompt 返回 busy（不隐式取消、不制造并发 close/prompt 竞争）；否则仅解除挂载，不关闭/删除 Desktop 会话与 Agent，不改写任何宿主日志。
- 连接关闭（socket EOF/错误/服务关闭/轮换/停用）：清理该连接的挂载与 pending，关闭 SDK 连接；保留 `owned.json` 归属记录，允许之后重新 resume（若仍有 Desktop 工作运行，resume 会按 busy 拒绝直到空闲）。

## 审批与权限

`approval/request` 是宿主 `ApprovalService` 的 waterfall 事件；本插件用 `{ prepend: true }` 注册监听。监听只在以下条件全部满足时向 ACP 客户端发 `session/request_permission`：

- 请求的 `agent.session.id` 有已挂载的 ACP 连接且连接未关闭；
- `ctx.agents.get(agent.id) === request.agent`（确认仍是宿主当前同一 Agent）；
- `request.callId` 存在（ACP permission 需要 toolCallId）。

发送前等待该会话 `outputTail`（确保工具调用更新已发出）。选项只有 `allow-once`（`allow_once`）与 `reject-once`（`reject_once`）；响应仅当 `outcome` 为 selected 且 `optionId === 'allow-once'` 才返回 `allowed-once`，selected 其他值一律 `rejected`，`cancelled` 映射 `cancelled`。请求失败且未中止时调用 `next()` 交还 Desktop 审批链；如果 signal 已中止返回 `cancelled`；宿主无 answerer 时自然 fail closed。未挂载会话永远 `next()`，不会自动批准或绕过 `approval/policy` 的 `never`/`ask` 规则。外部客户端只能对宿主已经决定要问的请求作答，且只获得一次性授权。

## 并发、隔离与资源限制

- 每连接独立 `AgentApp`、`AgentConnection` 与 JSON-RPC 请求表；请求 id 不会跨连接共享。同一会话同一时刻最多挂载一个连接；重复 resume 明确 busy。
- 每会话一个 `outputTail` Promise 链，更新通知与 prompt 终态按提交顺序发送；连接关闭后队列惰性跳过，不向新连接泄漏旧连接的更新。
- 传输层：单连接握手超时（默认 5s）、握手行上限 16 KiB、单帧上限默认 8 MiB、连接数上限默认 8（超出返回 busy）、单次 socket 写入超时默认 30s（挂死客户端会被销毁）；写入等待 Node 回调/反压，UDS/命名管道仅在本地创建；不允许 0.0.0.0 或 TCP 监听。
- 状态目录 0700、`state.json`/`owned.json`/UDS socket 0600（POSIX，Windows 走用户目录 ACL 与 libuv 命名管道默认描述符）；令牌只存在状态文件与内存。Windows 命名管道没有显式自定义 DACL，实际边界依赖随机管道名 + 256-bit 令牌 + 用户目录权限，详见 transport 文档。

## 与官方 dsh-acp 的差异和兼容风险

- 官方 `apply` 的 `AcpSession` 自行拥有 Agent 并在连接结束时 dispose/cancel；本插件只使用 Desktop 的 `sessionController`，连接断开不触碰 Agent。这是刻意的安全语义差异。
- 官方支持 MCP 挂载、图片提示/输出、附件持久化、usage_update、config_option_update 推送、active session 拒绝之外的官方 `list` 规则；本插件 MVP 不支持这些扩展（详见 README 支持矩阵），只保证文本会话、模型/推理配置、工具更新、一次性审批与关闭/断开语义。
- 本插件默认只读写桥接归属集合；Desktop 中已有会话只有显式 `scope: 'idle'` 才能被列出/恢复，且仍要求空闲；运行中的 Desktop 会话接管返回 busy，不提供 active takeover。
- 如果 Desktop UI 与 ACP 同时打开同一桥接归属会话，Desktop 用户仍可向同一 Agent 发送提示，ACP 侧会收到该会话的已提交更新（共享会话语义）；本插件只保证自己的单条 ACP prompt 关联、cancel 只针对自己的提示、close 不关闭宿主资源。若需要完全独占，请在客户端侧配合同步或关闭 Desktop 侧编辑。
- 兼容风险：未来 DSH 平台若改动 `sessionController` 方法签名、`SessionSummary`/`SessionState` 字段、`approval/request` 事件结构、`SessionEvent` 的 assistant/tool 数据形状或 `@agentclientprotocol/sdk` 协议版本，需要同步调整 `adapter.ts`/`protocol.ts` 并更新 catalog 的 0.4.0-rc.1 版本；发布版 `dsh-acp` 的 `.ts` 源码不保证可作为运行时入口。
- 本次只在 Windows 上的隔离 mock 宿主与真实本地传输/真实 SDK 做过测试；没有把插件安装进运行中的 Desktop，没有使用真实模型，也没有在 Linux/macOS runner 上实际监听 UDS（该路径有纯函数与平台分支测试）。
