# 本地传输、认证与代理 CLI

## 端点与状态目录

默认状态目录为 `$DSH_HOME/dsh-acp-server`（`DSH_HOME` 非空时使用它，否则 `~/.dsh`）；插件配置 `stateDir` 或代理 CLI `--state-dir` 可覆盖。包名更名后目录名保持 `dsh-acp-server` 不变，以复用既有 `state.json` 与 `owned.json`。目录内：

- `state.json`（0600）：`{ version: 1, token, generation, enabled, endpoint, pid }`。token 是每安装随机生成的 32 字节 base64url（43 字符）；generation 初始 1，每次轮换递增。
- `owned.json`（0600）：`{ version: 1, sessionIds: [...] }`，只记录本桥接创建或接管过的 sessionId，不含对话内容。
- Windows 端点：`\\.\pipe\dsh-acp-server-<随机 16 hex>`，由 `createEndpoint` 生成，不落文件。
- POSIX 端点：状态目录内 `acp-<随机 16 hex>.sock`（路径超过 96 字节时回退到 `tmpdir()/dsh-acp-<stateDir哈希>-<随机>.sock`）；监听后对 socket `chmod 0600`，状态目录 `0700`，关闭时删除 socket 文件。

不监听任何 TCP 地址，不存在局域网/0.0.0.0 选项。endpoint 不是凭据，但仍只通过状态文件与 `status` 输出暴露。

## 握手与数据帧

连接建立后、ACP 协议开始前，客户端必须在一个换行终止的 JSON 行内发送：

```json
{ "dshAcpServer": 1, "token": "<state.json 中的 token>" }
```

- 服务端在 `handshakeTimeoutMs`（默认 5000ms）内读取，握手行上限 16 KiB；令牌比较使用 SHA-256 摘要 + `timingSafeEqual`。
- 认证成功回复 `{ "dshAcpServer": 1, "ok": true }\n`；此后双向均为标准 ACP v1 NDJSON 帧（每行一个 JSON-RPC 消息），由官方 SDK 编解码。认证失败统一回复 `{ "dshAcpServer": 1, "ok": false, "error": "unauthorized" }\n` 并关闭；连接数超过上限回复 `error: "busy"` 并关闭。错误、日志、stdout 均不包含令牌或原始握手行。
- 认证前 socket 处于 paused 模式，避免握手行后的流水线字节丢失；认证后对单帧累计字节数限制 `maxFrameBytes`（默认 8 MiB），超限立即销毁连接。握手后的空闲不设超时（长回合可能持续很久），单次 socket 写入超时 `writeTimeoutMs` 默认 30000ms，写入等待回调实现反压。
- 连接数上限 `maxConnections` 默认 8；每个已认证连接对应一个独立 ACP SDK server 会话与连接状态，断开后释放状态。

## 令牌生命周期

代理和 CLI 均从状态目录读取令牌，令牌不会经过命令行参数、环境变量、URL 或日志。

```bash
# 代理模式（默认子命令，可省略 proxy）
dsh-acp [--state-dir <目录>]
node <插件目录>/lib/proxy.js [--state-dir <目录>]

# 管理与诊断（stdout 不输出令牌）
dsh-acp status  [--state-dir <目录>]
dsh-acp rotate  [--state-dir <目录>]
dsh-acp disable [--state-dir <目录>]
dsh-acp enable  [--state-dir <目录>]
```

旧命令别名 `dsh-acp-server` 仍保留并指向同一个代理入口。

- `status`：输出 `stateDir`、`enabled`、`generation`、`endpoint`（未就绪为 null）、`pid`，不含 token 字段。
- `rotate`：生成新随机令牌并递增 generation；插件状态轮询/同步在约 200ms 内断开现有连接，旧令牌立即被新握手的实时状态读取拒绝；代理下次启动自动读取新令牌。已有代理进程不会自动重连。
- `disable`：把 `enabled` 置 false；插件关闭监听器、销毁连接并把 endpoint 清空，代理启动直接失败退出；再次 `enable` 后插件重新监听并发布新 endpoint。
- 状态文件不存在或损坏时显式报错（不静默生成新身份覆盖坏文件）；没有 `show-token` 子命令，读取令牌请直接查看用户受保护的状态文件或使用客户端自身配置。

插件通过宿主 `fs.watchFile` 每 200ms 轮询状态文件同步 `generation`/`enabled`，并且每次新握手都会重新读取状态文件校验 `enabled` 与当前 token，因此撤销不依赖轮询时序。插件卸载时清理 endpoint 字段但保留 token 与归属记录，重启后 token 继续有效。

## 代理行为

`lib/proxy.js` 只做四件事：读取状态文件、连接本地端点、完成握手、把 stdin/stdout 与已认证连接做纯字节/NDJSON 转发。

- 启动前检查状态：状态文件缺失、`enabled: false`、`endpoint` 为空都以 stderr 明确提示并退出 1，stdout 保持为空。
- 认证失败、连接失败、握手超时以 stderr 说明并退出 1；成功后的 stdout 只写入服务端发来的 ACP 字节（不写日志、提示或握手响应）。
- 不解析或改写 ACP 消息，不添加额外 RPC/扩权接口，不读取凭据、文件或 shell。
- stdin 结束通过管道半关闭传入服务端，服务端断开后代理清理 stdin 并以 0 退出；stdout 被下游关闭（EPIPE）时安静退出。

## 使用示例

先在 Desktop 安装并启用插件（安装会改变正在运行的 Desktop profile，**必须先得到用户明确确认**，本次开发未执行安装、未重启 Desktop）：

```bash
dsh plugin --profile <当前桌面 profile> add @weilence/dsh-acp
```

需要覆盖默认状态目录（例如没有继承 `DSH_HOME`）时，ACP 客户端的环境里设置 `DSH_HOME`，或在启动参数中追加 `--state-dir <目录>`；不要在参数里放令牌。

```json
{
  "command": "npx",
  "args": ["-y", "@weilence/dsh-acp"],
  "env": { "DSH_HOME": "C:\\Users\\<你>\\.dsh" }
}
```

（包尚未发布时用 `node <插件目录>/lib/proxy.js` 作为 command/args；Zed 等客户端的 `agent_servers` 示例见 README。）
