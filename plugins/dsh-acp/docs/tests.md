# 测试地图与隔离方式

## 运行方式

```bash
# 单测（无需构建产物、无需 Socket）
pnpm --filter @weilence/dsh-acp test

# 集成测试（真实本地命名管道/UDS、真实 @agentclientprotocol/sdk@1.4.0、mock Desktop 服务）
pnpm --filter @weilence/dsh-acp build
pnpm --filter @weilence/dsh-acp test:integration
```

全仓 CI 的 `pnpm -r test` 只跑 `test/unit/`；集成测试按仓库约定在重要改动/发版前手动执行，且依赖已构建的 `lib/proxy.js`（缺失时测试会显式失败）。全部测试使用临时目录与 mock 宿主，无网络、无真实模型、无真实用户 session/凭据；监听只落在 Windows 命名管道（或 POSIX 临时 UDS），测试结束清理服务、子进程和临时目录。

## 单测（test/unit）

- `protocol.test.ts`：提示内容收窄（文本/resource_link/空/图片/音频/嵌入资源）、assistant 文本与思考投影、tool call/result 投影与非法参数回退、回合结束原因映射、列表游标往返/拒绝畸形值、cwd 绝对路径校验、`sameDirectory`、state/owned 解析与无令牌泄漏错误、DSH_HOME 优先级、令牌比较与类型守卫。
- `package.test.ts`：包名、目录元数据与 `dsh-acp` / `dsh-acp-server` 双 CLI 入口别名。
- `model-control.test.ts`：模型/推理配置分组与值编码、切换模型与推理档位、provider 默认档、非法模型/档位/配置 id/非字符串值拒绝、无模型选择空配置。
- `store.test.ts`：首次随机令牌生成与复用、0600/0700 权限（非 Windows 校验）、轮换递增 generation/旧令牌失效、启停往返、endpoint 更新保留令牌、损坏状态文件显式失败且不覆盖、归属文件缺失/去重/损坏。
- `transport.test.ts`：Windows 命名管道命名与随机性、POSIX socket 命名、长路径回退 tmpdir。

## 集成测试（test/integration）

- `auth.test.ts`：无令牌/错误令牌/畸形握手拒绝；正确令牌完成 ACP initialize；maxConnections=1 时额外连接得到 busy；超 maxFrameBytes 的帧关闭连接而桥接继续服务；状态目录不存在时创建隔离状态。
- `sessions.test.ts`：
  - 包名更名兼容性：在临时状态目录写入合成的旧 `state.json` 与 `owned.json`，验证既有令牌、generation 与归属会话无需迁移即可认证、列表和 resume（不使用真实凭据或配置）；
  - `initialize` 能力字段如实、`session/load`/`session/delete` 返回方法错误、非空 mcpServers/additionalDirectories 拒绝、非绝对 cwd 拒绝且不创建会话；
  - `session/new` 主目录命中工作区 id、附加资源 attachSession、未知目录只用 cwd 且不新建工作区、configOptions 内容；
  - `session/set_config_option` 模型/推理切换、非法值拒绝、未挂载会话拒绝；
  - prompt 思考/文本实时 update、tool_call → request_permission（仅 allow-once/reject-once）→ tool_call_update 顺序与结果、unknown/reject 选项不放行、空/不支持内容拒绝；同一会话可排队多条提示、本连接在途时 close busy、空闲时 close 解绑；
  - `session/cancel` 只取消自己已认领的活跃回合；无本连接 pending 时忽略，不取消宿主 Desktop 任务；
  - `session/list` 分页游标、cwd 过滤、包含已挂载会话、排除 subagent/未归属（owned scope），默认 owned 只恢复归属会话；`scope: 'shared'` 可列出/接入运行中、排队中、空闲现有 Desktop 会话，子会话与错误 cwd 仍拒绝；旧 `scope: 'idle'` 显式报错；
  - 多连接与断开：同一归属会话可被多个客户端同时 resume/挂载；A 断开不取消其运行中的宿主 prompt、不关闭会话/Agent、不关闭 Desktop；C 可在运行中接入并排队提示；B 只收自己会话的更新、不混入 A；审批归属连接断开后退回 Desktop 审批链；
  - 多客户端共享：同一会话 A 的慢回合运行中 B 排队提示，B 取消队列项只调用 `updateQueue` 不取消 A；A 取消自己的活跃回合时 B 的排队提示继续运行；B close 只解除 B 挂载、不再收会话更新；更新按会话共享给已挂载连接；
  - Desktop/ACP 共享：Desktop 运行中的会话可被列出/resume 并排队 ACP 提示，复用同一 Agent；Desktop 回合的工具审批交还 Desktop UI，ACP 提示回合的审批只发给发起连接；
  - 令牌轮换断开现有连接并拒绝旧令牌；停用关闭监听与连接并清空 endpoint；启用后可重新连接（状态轮询与实时认证路径）。
- `proxy.test.ts`：真实构建的 `lib/proxy.js` 子进程：CLI 帮助使用 `dsh-acp` 并提示旧别名、stdout 全部为合法 JSON-RPC 2.0 ACP 帧、initialize/session/new/session/prompt 端到端、令牌不出现在 stdout/stderr；CLI status/rotate/disable/enable 不输出令牌，停用后 proxy 退出 1 且 stdout 为空，状态文件缺失显式失败。

## 未在本次环境验证

- 未把插件安装进运行中的 Desktop，未重启 Desktop，未调用真实模型；因此 Desktop 真实 `sessionController`、Desktop UI 审批链、真实工作区注册表与持久化后端的行为由契约类型 + mock 宿主覆盖，真正的桌面端到端需用户确认安装后在隔离 profile 验证。真实宿主取消时“已认领未开步消息退回 inbox”的竞态只用 fake 的等价队列/丢弃事件模拟，未在真实 Desktop 上验证。
- 当前环境为 Windows：实际跑过的是命名管道实现；POSIX UDS 路径通过平台分支单测与 `chmod` 条件单测覆盖，未在 Linux/macOS runner 上实际监听。
- 未对第三方客户端（Dot/Orca/Zed 等）做 UI 级连接测试；只通过匹配版本的官方 SDK 客户端与真实 stdio 代理完成协议级 smoke test。
- 图片/音频/嵌入资源、MCP 服务器挂载、usage_update 与 config_option_update 推送未实现或按不支持拒绝；共享会话的更新按会话广播，不做按连接的内容隔离，见 README 支持矩阵。
