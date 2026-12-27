# @weilence/dsh-acp-server

让外部标准 ACP v1 客户端（Dot、Orca、Zed 等支持 Agent Client Protocol 的编辑器/客户端）直接连接**已经运行的 DeepSeek Harness Desktop runtime**的 host-only 桥接插件。

它不会启动新的 `dsh --profile acp` 实例，也不会复制 Agent runtime：每条已认证本地连接创建一个独立的官方 SDK ACP server，会话创建、恢复、提示、取消、模型配置与归属都经 Desktop 的 `sessionController`、工作区注册表与宿主审批链完成。

> **安装确认**：本插件尚未安装进任何生产 Desktop，也未重启 Desktop。安装会修改正在使用的 Desktop profile；**必须先得到用户明确确认**后才能在真实 Desktop 中执行安装。本次只在隔离 worktree 内开发并用临时 stateDir + mock 宿主测试。

## 前置条件与兼容性

- DSH Desktop `0.4.0-rc.1`（`engines.dsh: ">=0.4.0-rc.1 <0.5.0"`），Node `>=24.22.3`（宿主与运行代理的环境）。
- 已核对：`@deepseek-ai/dsh-acp@0.4.0-rc.1`（Desktop 0.4.0-rc.1 安装包内版本一致）发布包源码与 `@agentclientprotocol/sdk@1.4.0` + `zod@4.6.6`；协议为 ACP v1。
- 上游 `master` 可能已随更新 SDK 演进；本插件只以已发布的 0.4.0-rc.1 源码/类型与匹配 SDK 为准，不依赖 master 的未发布形态。
- 支持真实文本会话、模型/推理档位、工具调用更新与一次性权限审批；完整能力与限制见下方「功能矩阵」与 [docs/architecture.md](docs/architecture.md)。

## 安装（需用户确认）

```bash
# 先确认用户同意安装到生产 Desktop 的 profile；不要在未确认时执行。
dsh plugin --profile <你的 Desktop profile> add @weilence/dsh-acp-server
```

安装后需按 Desktop 的正常流程重启/重载宿主才能加载 host half（本次开发没有重启 Desktop）。包尚未发布到 npm，本地可从 worktree 构建并用 `node <插件目录>/lib/proxy.js` 作为代理命令。

## 启动代理与 CLI

插件随 Desktop 启动后在后台监听本地端点，通常不需要手动启动服务。外部 ACP 客户端只需把下面的 stdio 代理配置为它的 ACP command：

```bash
# 默认：连接当前 $DSH_HOME/dsh-acp-server/state.json 指向的 Desktop 桥接
dsh-acp-server

# 等价写法（包未发布或走本地构建产物时）
node /path/to/plugins/dsh-acp-server/lib/proxy.js

# 自定义状态目录（不继承 DSH_HOME 时用，dir 不是令牌）
dsh-acp-server --state-dir /path/to/state-dir
```

代理只负责读取状态文件、本地连接认证与 stdio↔本地端点的 NDJSON 字节转发；stdout 只承载 ACP 协议帧，令牌不会出现在参数、stdout、stderr、URL 或日志中。

常用管理命令（输出都不包含令牌；变更由运行中的 Desktop 插件约 200ms 内同步）：

```bash
dsh-acp-server status   [--state-dir <目录>]   # enabled / generation / endpoint / pid（不含 token）
dsh-acp-server rotate   [--state-dir <目录>]   # 轮换随机令牌，递增 generation，断开现有连接
dsh-acp-server disable  [--state-dir <目录>]   # 停用监听并断开现有连接
dsh-acp-server enable   [--state-dir <目录>]   # 重新启用监听
```

默认状态目录为 `$DSH_HOME/dsh-acp-server`（未设置 `DSH_HOME` 时为 `~/.dsh/dsh-acp-server`）。`state.json` 含认证令牌，权限 0600（目录 0700）；请不要分享该文件。轮换后已有代理进程不会自动重连，重启代理即读取新令牌。Windows 传输为随机命名管道；POSIX 为状态目录下 0600 的 Unix 域套接字；不监听 TCP/局域网。

## ACP 客户端配置示例

任何支持通过 stdio 启动 ACP agent 的客户端，把 command 指向代理即可（下面只是通用示例，字段名以你安装的客户端版本文档为准）：

```json
{
  "command": "npx",
  "args": ["-y", "@weilence/dsh-acp-server"],
  "env": {}
}
```

包未发布或使用本地 check-out 时：

```json
{
  "command": "node",
  "args": ["C:/path/to/plugins/dsh-acp-server/lib/proxy.js"],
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
      "args": ["C:/path/to/plugins/dsh-acp-server/lib/proxy.js"],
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
      name: '@weilence/dsh-acp-server'
      config:
        scope: owned # owned（默认，仅桥接归属会话）或 idle（额外允许空闲 Desktop 会话）
        maxConnections: 8 # 同时活跃的已认证连接上限
        maxFrameBytes: 8388608 # 单帧/单行字节上限（默认 8 MiB）
        handshakeTimeoutMs: 5000
        writeTimeoutMs: 30000
        sessionListPageSize: 100
        # stateDir: C:/Users/you/.dsh/dsh-acp-server
```

`scope` 的语义：

- `owned`（默认）：`session/list` 与 `session/resume` 只涉及本桥接通过 `session/new` 创建或在 `idle` 下接管过的会话（记录在 `owned.json`）。其他 Desktop 会话不可见、不可恢复。
- `idle`：额外允许列出和恢复**空闲**的现有 Desktop 会话；正在运行、排队、有待审批输入、或已挂载其他 ACP 连接的会话一律明确 busy 拒绝，不提供 active session 接管。接管成功的会话会写入桥接归属记录；不会修改 Desktop 工作区、会话日志或设置。

## 功能支持矩阵

| ACP v1 能力                                                          | 状态         | 说明                                                                                                                                                                                                                 |
| -------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                                                         | ✅           | 协议版本 1；`agentCapabilities.sessionCapabilities = { list, resume, close }`；`loadSession` 未声明；`promptCapabilities.image/audio/embeddedContext = false`；`mcpCapabilities.http/sse = false`；`authMethods: []` |
| `authenticate`                                                       | ✅（no-op）  | 仅协议兼容；本地服务认证由传输握手令牌完成                                                                                                                                                                           |
| `session/new`                                                        | ✅           | 经 `sessionController.create`；cwd 必须是已存在绝对目录；按已有工作区主目录/附加资源归组，未知目录不新建工作区；启动时返回 `configOptions`                                                                           |
| `session/list`                                                       | ✅           | 经 `sessionController.list` 被动读取；分页游标、cwd 过滤；排除 subagent、已挂载会话；`owned` 默认只看归属，`idle` 额外列出空闲 Desktop 会话                                                                          |
| `session/resume`                                                     | ✅（受控）   | 归属/空闲 scope 规则；cwd 必须匹配记录；运行/排队/待输入/已挂载返回 busy；不创建第二个 Agent；返回 `configOptions`                                                                                                   |
| `session/prompt`                                                     | ✅（文本）   | 接受 text 与 `resource_link`（转带标记文本，对齐官方）；拒绝空提示、图片、音频、嵌入资源；同一会话只允许一条桥接在途提示；`mode: 'queue'`；返回 `stopReason`                                                         |
| `session/update`                                                     | ✅（部分）   | `agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`（文本内容）；不发送图片内容、`usage_update`、`plan` 或 `config_option_update` 推送                                                     |
| `session/cancel`                                                     | ✅（受控）   | 只取消本桥接在该会话的在途 prompt；无 ACP prompt 时忽略，不取消 Desktop 用户任务                                                                                                                                     |
| `session/close`                                                      | ✅（仅解绑） | prompt 在途时返回 busy；否则只解除本连接挂载，不关闭/删除 Desktop 会话或 Agent                                                                                                                                       |
| `session/set_config_option`                                          | ✅           | `model` 与 `reasoning_effort` select；经官方逻辑移植实现，修改作用于该会话 Agent 的下一次模型选择；非法选项返回 invalidParams                                                                                        |
| 一次性审批                                                           | ✅           | `approval/request` 转发为 `session/request_permission`（仅 `allow-once` / `reject-once`）；只精确放行 `allow-once`，未知选项拒绝/取消，不自动接受；未挂载交还 Desktop 审批链，无 answerer fail closed                |
| 工作区归组                                                           | ✅           | 主目录命中 `create({ workspaceId })`；附加资源命中 `create({ cwd })` + `workspace.attachSession`；不新增/改名/删除工作区                                                                                             |
| `session/load`、`session/delete`、`session/fork`、`session/set_mode` | ❌           | 未实现也未 advertise；调用返回方法错误                                                                                                                                                                               |
| 图片/音频/嵌入资源提示、MCP 服务器、`additionalDirectories`          | ❌           | 明确 capability=false 并拒绝非空请求                                                                                                                                                                                 |
| ACP 之外扩展方法、文件/终端/凭据 RPC、HTTP/TCP 接口                  | ❌           | 不注册、不监听；仅本机命名管道/UDS + 随机令牌                                                                                                                                                                        |
| 多连接/请求隔离                                                      | ✅           | 每连接独立 `AgentApp`/JSON-RPC 状态；同一会话同时只挂载一条 ACP 连接；断开只清理本连接 ACP 资源                                                                                                                      |

## 行为边界与已知限制

- **不接管运行中的 Desktop 会话**：active/running/queued/已挂载会话在 `resume` 时明确返回 busy/unsupported。先支持安全新建与空闲会话继续；运行中接管需 Desktop 宿主提供更强的协作原语，本插件不绕过所有权/写入锁。
- **共享会话与并发**：Bridge 创建的会话是真实 Desktop 会话，Desktop UI 可能同时打开它。Desktop 用户仍可向同一 Agent 发消息，ACP 客户端会看到该已挂载会话的后续已提交更新；本插件只保证自己的单条 prompt 关联、只取消自己的在途提示，不在断开或 close 时关闭/取消 Desktop 工作。需要独占请配合客户端/Desktop 使用习惯。
- **断开不取消任务**：客户端连接断开时，其 ACP 在途 prompt 的响应被本地结算取消，但 Desktop 中已入队/运行的 Agent 工作不会调用 `sessionController.cancel`，会继续运行并可在空闲后由后续连接恢复。`session/close` 仅解绑；只有显式 `session/cancel` 才请求宿主取消本桥接已认领的在途回合。
- **文本范围**：不读取附件存储，因此不输出 assistant/tool 中的图片块；不声明图片输入；不发送 usage 更新。
- **配置**：不覆盖部署级默认模型/预设，使用 Desktop 已有的 `sessionController.create` 默认策略；`session/set_config_option` 修改 Agent 当前会话选择。
- **传输**：Windows 命名管道由 libuv 使用默认安全描述符创建，安全边界依赖随机管道名 + 256-bit 令牌 + `state.json` 0600/用户目录权限（未额外注入自定义 Windows DACL）；POSIX UDS 额外 `chmod 0600`、目录 `0700`。无认证连接/错误令牌/超限帧/超额连接都会被拒绝并关闭。
- **测试范围**：本次只在 Windows 上用隔离 mock Desktop（不调用真实模型）+ 真实匹配 SDK + 真实本地管道/子进程代理验证；未安装生产 Desktop、未重启、未在 Linux/macOS runner 实际监听 UDS、未做第三方客户端 UI 级验证。详见 [docs/tests.md](docs/tests.md)。
- **Linux/macOS**：代码路径支持 UDS（路径过长回退 tmpdir），但当前环境只执行了平台分支单测；生产使用前应在目标平台按 [docs/tests.md](docs/tests.md) 跑集成测试。

## 文档

- [docs/spec.md](docs/spec.md)：定位、运行模型与强制约定。
- [docs/architecture.md](docs/architecture.md)：官方 `dsh-acp` / SDK 复用比例、适配器结构、会话/审批/并发语义、与官方实现的差异和兼容风险。
- [docs/transport.md](docs/transport.md)：本地端点、握手协议、令牌生命周期、状态文件权限与代理 CLI 细节。
- [docs/tests.md](docs/tests.md)：单测/集成测试地图、隔离方式、未验证范围。
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)：官方 MIT 版权与许可声明。

仓库级约定见根 [AGENTS.md](../../AGENTS.md) 与 [docs/](../../docs/)。
