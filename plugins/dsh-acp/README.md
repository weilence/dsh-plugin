# @weilence/dsh-acp

让外部标准 ACP v1 客户端（Dot、Orca、Zed 等支持 Agent Client Protocol 的编辑器/客户端）直接连接**已经运行的 DeepSeek Harness Desktop runtime**的 host-only 桥接插件。

它不会启动新的 `dsh --profile acp` 实例，也不会复制 Agent runtime：每条已认证本地连接创建一个独立的官方 SDK ACP server，会话创建、恢复、提示、取消、模型配置与归属都经 Desktop 的 `sessionController`、工作区注册表与宿主审批链完成。

> **安装确认**：本次改动未安装进生产 Desktop、未重启 Desktop、未修改生产 Desktop profile。安装会修改正在使用的 Desktop profile；**必须先得到用户明确确认**后才能在真实 Desktop 中执行安装。本次在 `develop` 分支开发并用临时 stateDir + 隔离 mock 宿主测试。

## 前置条件与兼容性

- DSH Desktop `0.4.0-rc.1`（`engines.dsh: ">=0.4.0-rc.1 <0.5.0"`），Node `>=24.22.3`（宿主与运行代理的环境）。
- 已核对：`@deepseek-ai/dsh-acp@0.4.0-rc.1`（Desktop 0.4.0-rc.1 安装包内版本一致）发布包源码与 `@agentclientprotocol/sdk@1.4.0` + `zod@4.6.6`；协议为 ACP v1。
- 上游 `master` 可能已随更新 SDK 演进；本插件只以已发布的 0.4.0-rc.1 源码/类型与匹配 SDK 为准，不依赖 master 的未发布形态。
- 支持真实文本会话、模型/推理档位、工具调用更新与一次性权限审批；完整能力与限制见下方「功能矩阵」与 [docs/architecture.md](docs/architecture.md)。

## 包名更名与兼容性

本包由 `@weilence/dsh-acp-server` 更名为 `@weilence/dsh-acp`，仓库目录为 `plugins/dsh-acp`，首选 CLI 命令为 `dsh-acp`。

- 默认状态目录仍为 `$DSH_HOME/dsh-acp-server`，`state.json` / `owned.json` 格式不变；既有令牌、generation、启停状态与归属会话无需迁移，可直接继续使用。
- 内部插件 ID 与 `cordis.patch.yml` 行 id 保持 `dsh-acp-server`，不引入新的并行插件身份；迁移时请先卸载旧包再安装新包，避免两个包争用同一插件 ID 或状态目录。
- ACP 协议、代理握手、认证与本地端点未变；旧 CLI 别名 `dsh-acp-server` 仍映射到同一个 `lib/proxy.js`，客户端可逐步切换。

## 安装（需用户确认）

```bash
# 先确认用户同意安装到生产 Desktop 的 profile；不要在未确认时执行。
dsh plugin --profile <你的 Desktop profile> add @weilence/dsh-acp
```

安装后需按 Desktop 的正常流程重启/重载宿主才能加载 host half（本次开发没有重启 Desktop）。包尚未发布到 npm，本地可从仓库构建并用 `node <插件目录>/lib/proxy.js` 作为代理命令。

## 启动代理与 CLI

插件随 Desktop 启动后在后台监听本地端点，通常不需要手动启动服务。外部 ACP 客户端只需把下面的 stdio 代理配置为它的 ACP command：

```bash
# 默认：连接当前 $DSH_HOME/dsh-acp-server/state.json 指向的 Desktop 桥接
dsh-acp

# 等价写法（包未发布或走本地构建产物时）
node /path/to/plugins/dsh-acp/lib/proxy.js

# 自定义状态目录（不继承 DSH_HOME 时用，dir 不是令牌）
dsh-acp --state-dir /path/to/state-dir
```

代理只负责读取状态文件、本地连接认证与 stdio↔本地端点的 NDJSON 字节转发；stdout 只承载 ACP 协议帧，令牌不会出现在参数、stdout、stderr、URL 或日志中。

常用管理命令（输出都不包含令牌；变更由运行中的 Desktop 插件约 200ms 内同步）：

```bash
dsh-acp status   [--state-dir <目录>]   # enabled / generation / endpoint / pid（不含 token）
dsh-acp rotate   [--state-dir <目录>]   # 轮换随机令牌，递增 generation，断开现有连接
dsh-acp disable  [--state-dir <目录>]   # 停用监听并断开现有连接
dsh-acp enable   [--state-dir <目录>]   # 重新启用监听
```

默认状态目录为 `$DSH_HOME/dsh-acp-server`（未设置 `DSH_HOME` 时为 `~/.dsh/dsh-acp-server`；目录名保持不变以兼容既有状态）。`state.json` 含认证令牌，权限 0600（目录 0700）；请不要分享该文件。轮换后已有代理进程不会自动重连，重启代理即读取新令牌。Windows 传输为随机命名管道；POSIX 为状态目录下 0600 的 Unix 域套接字；不监听 TCP/局域网。

## ACP 客户端配置示例

任何支持通过 stdio 启动 ACP agent 的客户端，把 command 指向代理即可（下面只是通用示例，字段名以你安装的客户端版本文档为准）：

```json
{
  "command": "npx",
  "args": ["-y", "@weilence/dsh-acp"],
  "env": {}
}
```

包未发布或使用本地 check-out 时：

```json
{
  "command": "node",
  "args": ["C:/path/to/plugins/dsh-acp/lib/proxy.js"],
  "env": { "DSH_HOME": "C:/Users/you/.dsh" }
}
```

Zed 的 `settings.json` 示例（自定义外部 agent 的键名在不同 Zed 版本可能略有变化，请对照其文档）：

```json
{
  "agent_servers": {
    "DeepSeek Harness (Desktop)": {
      "type": "custom",
      "command": "node",
      "args": ["C:/path/to/plugins/dsh-acp/lib/proxy.js"],
      "env": { "DSH_HOME": "C:/Users/you/.dsh" }
    }
  }
}
```

Dot / Orca 等客户端选择「自定义 ACP agent」或配置 `command`/`args` 时同样填上面的命令即可；无需 URL、端口或额外认证 header。ACP 的 `initialize` 会返回 `authMethods: []` 与 `authenticate` no-op（仅为协议兼容），**真正的本地服务认证是代理在握手行发送的随机令牌**，客户端看不到也不需要传递令牌。

## 插件配置（profile 行）

可在 profile 的 `cordis.patch.yml` 行内配置（缺省值已足够启动；改配置需按正常流程重启宿主）：

```yaml
- insert:
    - id: dsh-acp-server
      name: '@weilence/dsh-acp'
      config:
        scope: owned # owned（默认，仅桥接归属会话）或 shared（显式允许现有 Desktop 会话，含运行中/排队中）
        maxConnections: 8 # 同时活跃的已认证连接上限
        maxFrameBytes: 8388608 # 单帧/单行字节上限（默认 8 MiB）
        handshakeTimeoutMs: 5000
        writeTimeoutMs: 30000
        sessionListPageSize: 100
        # stateDir: C:/Users/you/.dsh/dsh-acp-server
```

`scope` 的语义：

- `owned`（默认）：`session/list` 与 `session/resume` 只涉及本桥接通过 `session/new` 创建或在 `shared` 下接管过的会话（记录在 `owned.json`）。其他 Desktop 会话不可见、不可恢复。
- `shared`：显式允许列出和接入现有 Desktop 会话，包括正在运行、排队、待审批输入或已挂载其他 ACP 连接的会话。接入使用宿主现有 live Agent，不创建第二个 Agent；接入成功的会话会写入桥接归属记录；不会修改 Desktop 工作区、会话日志或设置。
- 两种 scope 都不再因会话忙碌或已挂载而拒绝，多个 ACP 连接与 Desktop 可同时观察/接入同一会话并排队提示。默认仍为 `owned`，不会隐式放宽到现有 Desktop 会话；旧 `scope: 'idle'` 已移除并会启动报错，需要共享时请显式配置 `shared`。

## 功能支持矩阵

| ACP v1 能力                                                          | 状态         | 说明                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                                                         | ✅           | 协议版本 1；`agentCapabilities.sessionCapabilities = { list, resume, close }`；`loadSession` 未声明；`promptCapabilities.image/audio/embeddedContext = false`；`mcpCapabilities.http/sse = false`；`authMethods: []`                                            |
| `authenticate`                                                       | ✅（no-op）  | 仅协议兼容；本地服务认证由传输握手令牌完成                                                                                                                                                                                                                      |
| `session/new`                                                        | ✅           | 经 `sessionController.create`；cwd 必须是已存在绝对目录；按已有工作区主目录/附加资源归组，未知目录不新建工作区；启动时返回 `configOptions`                                                                                                                      |
| `session/list`                                                       | ✅           | 经 `sessionController.list` 被动读取；分页游标、cwd 过滤；包含已挂载会话、排除 subagent；`owned` 默认只看归属，`shared` 额外列出运行中/排队/空闲的现有 Desktop 会话                                                                                             |
| `session/resume`                                                     | ✅（共享）   | `owned`/`shared` scope 规则；cwd 必须匹配记录；会话运行/排队/待审批/已挂载均可接入；多个连接可同时挂载同一会话；复用宿主 Agent，不创建第二个；返回 `configOptions`                                                                                              |
| `session/prompt`                                                     | ✅（文本）   | 接受 text 与 `resource_link`（转带标记文本，对齐官方）；拒绝空提示、图片、音频、嵌入资源；同一会话可排队多条（可跨连接）提示，每条只等待自己 `rpcId` 对应回合；`mode: 'queue'`；返回 `stopReason`                                                               |
| `session/update`                                                     | ✅（部分）   | `agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`（文本内容）；不发送图片内容、`usage_update`、`plan` 或 `config_option_update` 推送                                                                                                |
| `session/cancel`                                                     | ✅（精确）   | 只取消本连接拥有的提示：已认领的活跃回合仅在归属匹配时调用宿主 cancel；未认领队列项用 `updateQueue` 精确移除自己的项；无本连接 pending 时忽略，不影响 Desktop/其他客户端                                                                                        |
| `session/close`                                                      | ✅（仅解绑） | 仅本连接在该会话有在途 prompt 时返回 busy；否则只解除本连接挂载，不影响其他连接，也不关闭/删除 Desktop 会话或 Agent                                                                                                                                             |
| `session/set_config_option`                                          | ✅           | `model` 与 `reasoning_effort` select；经官方逻辑移植实现，修改作用于该会话 Agent 的下一次模型选择；非法选项返回 invalidParams                                                                                                                                   |
| 一次性审批                                                           | ✅           | `approval/request` 仅对归属某个存活 ACP 提示回合的请求转发为 `session/request_permission`（仅 `allow-once` / `reject-once`）；只精确放行 `allow-once`，未知选项拒绝/取消，不自动接受；Desktop/其他客户端/无法归属的审批交还 Desktop 链，无 answerer fail closed |
| 工作区归组                                                           | ✅           | 主目录命中 `create({ workspaceId })`；附加资源命中 `create({ cwd })` + `workspace.attachSession`；不新增/改名/删除工作区                                                                                                                                        |
| `session/load`、`session/delete`、`session/fork`、`session/set_mode` | ❌           | 未实现也未 advertise；调用返回方法错误                                                                                                                                                                                                                          |
| 图片/音频/嵌入资源提示、MCP 服务器、`additionalDirectories`          | ❌           | 明确 capability=false 并拒绝非空请求                                                                                                                                                                                                                            |
| ACP 之外扩展方法、文件/终端/凭据 RPC、HTTP/TCP 接口                  | ❌           | 不注册、不监听；仅本机命名管道/UDS + 随机令牌                                                                                                                                                                                                                   |
| 多连接/请求隔离                                                      | ✅           | 每连接独立 `AgentApp`/JSON-RPC 状态与输出队列；同一会话可同时挂载多个 ACP 连接并与 Desktop 共享；断开只清理本连接 ACP 资源；更新按会话广播，完成/审批/取消按提示归属连接                                                                                        |

## 行为边界与已知限制

- **显式共享，默认受限**：默认 `owned` 只开放桥接归属会话；要接入现有 Desktop 会话（包括运行中/排队中）必须显式配置 `scope: 'shared'`。旧 `idle` 不会静默变成共享范围，而是明确报错。
- **共享会话与并发**：Bridge 会话是真实 Desktop 会话，Desktop UI 与多个 ACP 客户端可同时接入同一会话并排队提示；接入复用宿主 live Agent，不创建第二条运行路径。会话更新按会话广播给所有已挂载连接（共享观察），但每条 prompt 的响应、权限请求与取消只归属发起连接。宿主没有按连接隔离同一会话消息视图的 API；需要独占编辑体验时请在客户端/Desktop 侧协调。
- **断开不取消任务**：客户端连接断开时，该连接 pending 的响应被本地结算取消，但宿主中已入队/运行的 Agent 工作不会调用 `sessionController.cancel`，会继续运行并可由其他已挂载连接观察。`session/close` 仅解除本连接挂载；只有显式 `session/cancel` 才请求取消本连接自己的活跃回合或移除自己的排队项。
- **宿主 API 限制与安全替代**：`sessionController.cancel({ sessionId })` 没有 turn/请求选择器，只能取消当前活跃回合且保留 inbox；`approval/request` 本身不带 turn/会话号。本桥接用 `agent/inbox/claimed` 的 `rpcId`+回合号、`tool/call` 的 `callId`+回合号与 `session/event` 精确归属；归属不明确时不取消宿主、不向猜测的连接请求审批，而是等待自己的回合或交还 Desktop 审批链。取消排队项需要可定位的 `itemId`（来自 inbox 事件或 `state.queue` 的 `rpcId`）；若定位不到，取消会延迟到该提示被认领后只取消自己的回合，可能短暂开始执行。宿主取消在回合未开步时可能把已认领消息退回队列，本桥接会移除被取消提示退回的项以避免重跑（尽力而为）。
- **文本范围**：不读取附件存储，因此不输出 assistant/tool 中的图片块；不声明图片输入；不发送 usage 更新。
- **配置**：不覆盖部署级默认模型/预设，使用 Desktop 已有的 `sessionController.create` 默认策略；`session/set_config_option` 修改 Agent 当前会话选择。
- **传输**：Windows 命名管道由 libuv 使用默认安全描述符创建，安全边界依赖随机管道名 + 256-bit 令牌 + `state.json` 0600/用户目录权限（未额外注入自定义 Windows DACL）；POSIX UDS 额外 `chmod 0600`、目录 `0700`。无认证连接/错误令牌/超限帧/超额连接都会被拒绝并关闭。
- **测试范围**：本次只在 Windows 上用隔离 mock Desktop（不调用真实模型）+ 真实匹配 SDK + 真实本地管道/子进程代理验证，覆盖 Desktop/ACP 同时共享、多个 ACP 客户端、运行中/排队会话、取消/审批/关闭/断开隔离；未安装生产 Desktop、未重启、未在 Linux/macOS runner 实际监听 UDS、未做第三方客户端 UI 级验证。详见 [docs/tests.md](docs/tests.md)。
- **Linux/macOS**：代码路径支持 UDS（路径过长回退 tmpdir），但当前环境只执行了平台分支单测；生产使用前应在目标平台按 [docs/tests.md](docs/tests.md) 跑集成测试。

## 文档

- [docs/spec.md](docs/spec.md)：定位、运行模型与强制约定。
- [docs/architecture.md](docs/architecture.md)：官方 `dsh-acp` / SDK 复用比例、适配器结构、会话/审批/并发语义、与官方实现的差异和兼容风险。
- [docs/transport.md](docs/transport.md)：本地端点、握手协议、令牌生命周期、状态文件权限与代理 CLI 细节。
- [docs/tests.md](docs/tests.md)：单测/集成测试地图、隔离方式、未验证范围。
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)：官方 MIT 版权与许可声明。

仓库级约定见根 [AGENTS.md](../../AGENTS.md) 与 [docs/](../../docs/)。
