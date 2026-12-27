# 测试地图与隔离方式

## 运行方式

```bash
# 单测（无需构建产物、无需 Socket）
pnpm --filter @weilence/dsh-acp-server test

# 集成测试（真实本地命名管道/UDS、真实 @agentclientprotocol/sdk@1.4.0、mock Desktop 服务）
pnpm --filter @weilence/dsh-acp-server build
pnpm --filter @weilence/dsh-acp-server test:integration
```

全仓 CI 的 `pnpm -r test` 只跑 `test/unit/`；集成测试按仓库约定在重要改动/发版前手动执行，且依赖已构建的 `lib/proxy.js`（缺失时测试会显式失败）。全部测试使用临时目录与 mock 宿主，无网络、无真实模型、无真实用户 session/凭据；监听只落在 Windows 命名管道（或 POSIX 临时 UDS），测试结束清理服务、子进程和临时目录。

## 单测（test/unit）

- `protocol.test.ts`：提示内容收窄（文本/resource_link/空/图片/音频/嵌入资源）、assistant 文本与思考投影、tool call/result 投影与非法参数回退、回合结束原因映射、列表游标往返/拒绝畸形值、cwd 绝对路径校验、`sameDirectory`、state/owned 解析与无令牌泄漏错误、DSH_HOME 优先级、令牌比较与类型守卫。
- `model-control.test.ts`：模型/推理配置分组与值编码、切换模型与推理档位、provider 默认档、非法模型/档位/配置 id/非字符串值拒绝、无模型选择空配置。
- `store.test.ts`：首次随机令牌生成与复用、0600/0700 权限（非 Windows 校验）、轮换递增 generation/旧令牌失效、启停往返、endpoint 更新保留令牌、损坏状态文件显式失败且不覆盖、归属文件缺失/去重/损坏。
- `transport.test.ts`：Windows 命名管道命名与随机性、POSIX socket 命名、长路径回退 tmpdir。

## 集成测试（test/integration）

- `auth.test.ts`：无令牌/错误令牌/畸形握手拒绝；正确令牌完成 ACP initialize；maxConnections=1 时额外连接得到 busy；超 maxFrameBytes 的帧关闭连接而桥接继续服务；状态目录不存在时创建隔离状态。
- `sessions.test.ts`：
  - `initialize` 能力字段如实、`session/load`/`session/delete` 返回方法错误、非空 mcpServers/additionalDirectories 拒绝、非绝对 cwd 拒绝且不创建会话；
  - `session/new` 主目录命中工作区 id、附加资源 attachSession、未知目录只用 cwd 且不新建工作区、configOptions 内容；
  - `session/set_config_option` 模型/推理切换、非法值拒绝、未挂载会话拒绝；
  - prompt 思考/文本实时 update、tool_call → request_permission（仅 allow-once/reject-once）→ tool_call_update 顺序与结果、unknown/reject 选项不放行、空/不支持内容拒绝、并发 prompt 拒绝、进行中 close busy；
  - `session/cancel` 只取消本桥接在途 prompt，无在途 prompt 不调用宿主 cancel；
  - `session/list` 分页游标、cwd 过滤、排除已挂载/subagent/未归属（owned scope），默认 owned 只恢复归属会话，`scope: 'idle'` 可列出/恢复空闲 Desktop 会话但拒绝运行/排队/子会话/错误 cwd；
  - 两连接并发：A 断开不取消其运行中的宿主 prompt、不关闭会话/Agent、不关闭 Desktop；B 继续收自己的更新且不混入 A；A 空闲后 C 可重新恢复并继续 prompt；
  - 审批路由：已挂载走 ACP 权限请求（allow/reject/cancel，未知选项拒绝），未挂载交还 Desktop UI 审批链；
  - 令牌轮换断开现有连接并拒绝旧令牌；停用关闭监听与连接并清空 endpoint；启用后可重新连接（状态轮询与实时认证路径）。
- `proxy.test.ts`：真实构建的 `lib/proxy.js` 子进程：stdout 全部为合法 JSON-RPC 2.0 ACP 帧、initialize/session/new/session/prompt 端到端、令牌不出现在 stdout/stderr；CLI status/rotate/disable/enable 不输出令牌，停用后 proxy 退出 1 且 stdout 为空，状态文件缺失显式失败。

## 未在本次环境验证

- 未把插件安装进运行中的 Desktop，未重启 Desktop，未调用真实模型；因此 Desktop 真实 `sessionController`、Desktop UI 审批链、真实工作区注册表与持久化后端的行为由契约类型 + mock 宿主覆盖，真正的桌面端到端需用户确认安装后在隔离 profile 验证。
- 当前环境为 Windows：实际跑过的是命名管道实现；POSIX UDS 路径通过平台分支单测与 `chmod` 条件单测覆盖，未在 Linux/macOS runner 上实际监听。
- 未对第三方客户端（Dot/Orca/Zed 等）做 UI 级连接测试；只通过匹配版本的官方 SDK 客户端与真实 stdio 代理完成协议级 smoke test。
- 主动接管运行中的 Desktop 会话、多 ACP 客户端共享同一会话的并发编辑、图片/音频/嵌入资源、MCP 服务器挂载、usage_update 与 config_option_update 推送未实现或按 busy/不支持拒绝，见 README 支持矩阵。
