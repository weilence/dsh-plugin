# docs/spec.md — 运行模型与强制约定

本文件承载 dsh-remote 的定位、运行模型与强制约定；部署、连接、同步、面板与测试的细节按文末「文档索引」读 docs/ 其余文件。

## 定位

侧栏「远程开发」全局面板插件（`@weilence/dsh-remote`）：经 OpenSSH 在远端机部署并管理一套完整 dsh web 实例（连接内含远端部署），实例绑定远端具体网卡地址、浏览器直连访问（扫码配对 / 设备管理交给实例自带的官方「远程连接」设置），并提供环境同步（skills / MCP / 插件 / 全局指令）。

## 运行模型

本插件在本机侧只做编排：连接库持久化在 `$DSH_HOME/dsh-remote.json`（v3，损坏即弃不迁移），运行态（阶段 / running 事实 / pid）只驻内存、宿主重启即回 idle；远端实例是 systemd 用户服务（单元固定 `dsh-web.service`，`--host <绑定地址> --port <端口>` 写进单元），独立于任何本地连接常驻，**本机侧没有任何常驻进程**——因此没有「断开」操作，「删除连接」只清本机侧。连接、心跳自动恢复、手动升级远端、手动重启实例、同步自身装毕的重启都复用同一条幂等的 `runConnect` 全流程（部署段 + systemd 启动 + 直连健康检查与可达性分类 + 实例版本判定），不要实现旁路的部分流程。

## 强制约定

- 口令只允许出现在三处——勾选「记住」时的 `dsh-remote.json`（0600）、引擎会话口令表、ssh 子进程环境；其余任何出口（`/state`、响应、进度、错误详情、日志）不得出现明文，`RemoteConnection` 只暴露 `secretState`。
- 实例必须绑定**具体的非回环地址**（官方 webserver 拒绝通配绑定；直连模型下回环绑定没有访问方），绑定地址与端口一起写进 systemd 单元；明文 HTTP 是已接受的安全取舍（凭据保护 = 启动 token + authority 绑定 Cookie + Host/Origin 栅栏），TLS 由用户自前置反代解决。
- 本机 dsh 版本探测失败直接中止部署，禁止回退安装 npm latest。
- 插件打包只走 `pnpm pack`，禁止自拼 tar——catalog:/workspace: 依赖 spec 靠它落成具体 range。
- 实例端口由本插件选定并写进 systemd 单元，不用 `--port 0`；复用连接禁止重新探测端口。
- 版本双口径不可混用：`/version` 自报与实例判定只用模块加载定格的快照（`localDshVersion` / `localPluginVersion`），部署对齐目标与漂移基准只用现读（`currentDshVersion`）。
- 同步只往远端新增/覆盖，永不删除远端内容（skills 的覆盖收敛为勾选技能清自己的目录后整体重写，替换边界只作用于勾选条目自身）；同步域的事实与写入全部经远端实例接口（官方网关 + 本插件远端路由），不经 ssh——ssh 只保留连接与部署域。
- systemd 条件不满足（systemctl / loginctl 缺失、用户总线不可达、linger 开不了）显式报错，禁止 nohup 回退。

## 文档索引

- [docs/deploy.md](deploy.md)：部署与版本治理——前置条件、部署段、systemd 单元与端口策略、就绪等待、双口径、升级与 drift、payload 打包传输。
- [docs/connection.md](connection.md)：连接与隧道——认证矩阵与口令通道、状态机与持久化、本地隧道、心跳健康、自动重连、dsh-sessions 传输通道。
- [docs/sync.md](sync.md)：环境同步——四类同步、比对判据、同步面板交互。
- [docs/panel.md](panel.md)：面板交互——连接卡片、toast 常驻显示点、连接表单与口令补录、国际化插件特有约定。
- [docs/tests.md](tests.md)：测试地图——每个测试文件覆盖什么，单测 / 集成如何运行。
- [README.md](../README.md)：面向用户的功能、前置条件与安装。

全仓约定（双 half 架构、多语言、面板原语、测试分层等）见根 AGENTS.md 文档索引所列的根 docs/ 文档。
