# dsh-remote 连接与访问

本文件承载连接形态与认证矩阵、口令通道、连接状态机与持久化、直连访问模型（绑定地址 / 访问主机名 / 可达性分类）、心跳健康、自动恢复，以及相应的陷阱与已确认决策；部署与版本治理见 [deploy.md](deploy.md)，环境同步见 [sync.md](sync.md)，面板交互见 [panel.md](panel.md)。

## 结构

- `src/index.ts`：连接相关路由——`GET /state`（状态快照，面板轮询与心跳的驱动源）、`POST /save`、`POST /delete`、`POST /test`（表单无状态探针：不占连接操作位、不改阶段、不要求先保存，并回传远端候选绑定地址）、`POST /connect`、`GET /ssh-hosts`（`~/.ssh/config` 只读扫描，选择器用）、`POST /secret`（现场补录的口令只进宿主内存）；生产 ssh 面由 `createSshTransport(dshHomePath())` 提供（exec / tar 共用同一套目标参数与环境），TCP 可达性探测由 `instanceReachable` 注入。
- `src/engine.ts`：连接状态机（阶段 + 进行中操作 + running 事实）与全部操作流程（连接、同步、升级、重启、心跳、自动恢复；部署与版本部分见 deploy.md）；`beginOp` 同步抢占互斥锁，长操作 fire-and-forget，面板轮询 `GET /state` 跟踪；口令解析 `secretOf` = 落盘口令优先、其次本次运行的会话口令表（`sessionSecrets`，`rememberSecret=false` 时的唯一落点），密码登录没有可用口令时 `beginOp` / `remoteInventory` 抛 `SecretRequiredError`（路由 409，面板据此弹补录框）。
- `src/ssh.ts`：ssh 执行器（node:child_process 直接 spawn + 错误分类 `classifySshFailure` 与失败摘要 `summarizeOutput`）、`bash -lc` 登录 shell 包装、tar-over-ssh 单通道、连接目标 → ssh 参数 / 环境组装（`buildSshInvocation`）、口令通道（`createAskpass`）。转发相关的句柄 / 参数 / 孤儿清扫已随直连改造整体删除。
- `src/sshconfig.ts`：`~/.ssh/config` 只读扫描（`readSshConfig`：`Host` 段取首值语义、通配 / 否定段跳过、`Match` 截断、`Include` 就地展开——`~` / `${ENV}` / glob / 深度与环检测），只供选择器展示「配置里声明的」hostname / user / port / 密钥 / 跳板。
- `src/connections.ts`：`$DSH_HOME/dsh-remote.json`（v3）持久化与保存请求校验（见「持久化」）；访问配置校验（`normalizeBindAddress` / `normalizeAccessHost`）。
- `src/launch.ts`：启动行宽松解析（`parseLaunchFromLog` / `parseLaunchUrl`，取端口 + token）与访问 URL 组装（`buildAccessUrl`，IPv6 加方括号）。
- `src/gateway.ts`：远端实例的 HTTP 通道——启动 token 换 authority 绑定 Cookie（`exchangeInstanceCookie`）与官方网关 RPC（`callRemoteGateway`，`POST /api/<namespace>/<method>`）；实例版本判定与插件同步共用。

## 连接形态与认证矩阵

- 连接目标是判别联合：`alias`（SSH 别名，认证完全交给 `~/.ssh/config`，该别名须已能免交互登录，本插件不为它补密码）或 `direct`（host / port / user / auth=key|password / identityFile，私钥路径支持 `~/`）。
- 三种登录方式：SSH 别名 / 密码 / 密钥文件（可带私钥口令）；密码与私钥口令共用同一个 `secret` 槽，但认证方式切换且未重填口令时不沿用旧值（取舍见「已确认决策」）。
- 口令生命周期：只有勾选「记住」才写盘（0600 + tmp/rename），否则口令只进引擎内存的会话口令表；宿主重启后会话口令丢失，点「连接」等操作弹现场补录框；保存允许没有口令（用户点了「清除已保存的口令」），操作前引擎抛 `SecretRequiredError`（409）；别名不接受面板口令（`/secret` 直接 400）。口令出口的强制约束见「陷阱」。
- ssh 参数矩阵（`buildSshInvocation`）：别名 = `BatchMode=yes` + 原样别名；密钥无口令 = `-i <file> -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -o BatchMode=yes`；密钥有口令 = 同上去掉 BatchMode、加 `NumberOfPasswordPrompts=1` 与口令通道；密码 = `-o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive -o NumberOfPasswordPrompts=1` + 口令通道；直连统一 `StrictHostKeyChecking=accept-new`（未知主机自动记录，变更时硬失败），目标前一律加 `--` 终止选项。
- 口令通道 = `SSH_ASKPASS_REQUIRE=force` + `SSH_ASKPASS=<宿主可执行文件>` + `ELECTRON_RUN_AS_NODE=1` + `NODE_OPTIONS=--require "<hook>"` + 口令环境变量；hook 在 `<DSH_HOME>/dsh-remote/askpass.cjs`，首次使用写盘（0600）并自检（Windows 约束与缘由见「陷阱」）。
- ssh / tar / pnpm 经 node:child_process 直接 spawn（pnpm 在 Windows 是 .cmd，走 shell 并给路径加引号）；远端命令统一 `bash -lc` 包装（缘由见「陷阱」）。

## 访问模型（直连暴露）

- **实例绑定具体地址**：部署段探查远端网卡（`hostname -I` → `__ADDRS__` 标记，`parseCandidateAddresses` 过滤出非回环 IPv4），绑定地址 = 连接声明的 `access.bindAddress` 覆写优先，否则取候选第一个；两者皆无显式报错（直连模型要求具体地址）。官方 webserver 拒绝通配绑定（`--host 0.0.0.0` 不支持），绑定值必须是 IP 字面量（host 侧 `normalizeBindAddress` 以 `isIP` 权威校验）。
- **访问主机名（可选）**：连接声明的 `access.accessHost` 非空时写进单元 `--trusted-host <accessHost>`——Host/Origin 栅栏只认绑定 IP 字面量、回环与信任名单，用主机名访问必须带它；访问 URL 的 host 段随之使用主机名。
- **访问地址 (accessUrl)** = `http://<accessHost ?? bindAddress>:<实例真实监听口>/?token=<启动 token>`（`buildAccessUrl`，IPv6 加方括号）。它是浏览器「打开」的入口，也是心跳版本查询与插件同步网关调用的基地址；token 是凭据，面板不展示 URL 原文、「打开」按钮直接消费。
- **端口仍由本插件选定并写进 systemd 单元**（见 deploy.md）：重启落回同一地址与端口，浏览器 Cookie 的 authority（绑定 host:port）保持有效，已登录会话无缝续用。
- **安全取舍**：实例以明文 HTTP 绑定到网络上（非回环），凭据保护 = 启动 token + 30 天 authority 绑定 Cookie + Host/Origin 栅栏；TLS 不在本插件范围（需要加密时用户可自前置反代）。表单 hint 明示「仅在可信网络使用；远端防火墙 / 云安全组需放行实例端口」。
- **扫码配对与设备管理是远端实例自带的能力**：部署出的实例是完整 dsh web（官方 web bundle 挂载 `dsh-client-remote-connection`），owner 首次经访问地址登录后，即可在实例自己的设置 → 「远程连接」里生成一次性二维码、复制登录链接、审批配对与管理设备——非回环公告地址下二维码登录解锁（回环绑定会隐藏它，这正是旧隧道形态废掉该能力的原因）。本插件不重复实现任何配对逻辑。

## 连接生命周期

- 连接 = 部署段 + systemd 启动 + 直连健康检查 + 实例版本判定（部署与版本部分见 deploy.md）；已装齐时部署段立即完成。
- **健康检查**：直连访问地址取任意 HTTP 响应（远端对无凭据 `GET /` 应答 401，401 也算活；有界重试 HEALTH_RETRY × 1s）。失败先分网络与实例：`instanceReachable`（宿主进程向 `bindAddress:port` 发起 TCP 连接，5s 超时）不通 → `instance-unreachable` 错误并给出防火墙 / 安全组 / 路由指引（SSH 可用而端口不通几乎总是防火墙问题，重启实例无益）；TCP 通而 HTTP 不应答 → 实例侧问题，复用实例重启收敛一轮、新启动实例显式报错。
- **自动恢复（recover）**：心跳判死后的唯一自动动作——实例被 systemd 判为 `inactive / failed` 时重跑 `runConnect` 全流程（op kind `recover`）；隧道中断没有对应物了（本机没有常驻转发进程），网络抖动只体现为心跳结论，实例侧收敛逻辑不变。
- 删除连接：本地全清（记录 + 会话口令），运行中可删，远端实例与已装产物不动。

## 心跳语义（heartbeat）

- 由 host 的 `GET /state` 搭面板轮询驱动（无后台定时器，面板关掉即停）：只探 running 连接、同一连接不并发、10s 节流。
- 每拍即「测试链接」的完整查询，全部直连访问地址（不新开 ssh）：`GET /`（401 也算活）+ `GET /dsh-remote/version`（实例自报身份写进 `running.instance` 供面板行实时刷新；网络层问不到保留上次自报）+ 版本漂移重算（见 deploy.md「版本治理」）。
- **启动 token 轮换自动收敛**：`/version` 的认证交换返回 401 说明远端实例进程重启过、旧 `accessUrl` 里的启动 token 已失效（`GET /` 对旧 token 同样回 401，所以仅凭存活探测分辨不出），此时心跳在操作位空闲时起 `recover` 并复用 `runConnect` 全流程重新读取当前 token、更新 `running.accessUrl`；同步入口在操作位内、`POST /remote-inventory` 在空闲时也先做同一认证检查。不另写读日志取 token 的旁路。
- 连续 3 次失败才建一条 ssh 跑只读的 `buildHealthCommand`（ActiveState / SubState / NRestarts + 日志尾部压平成 `|`，不 start 不 restart——要不要收敛由 engine 决定）分类：`activating/reloading/deactivating` 标 `restarting` 短退避；`active` 标 `unresponsive` 退避 60s 不重启；`inactive/failed` 走 `recover()`（op kind `recover`，重跑 `runConnect` 全流程，成功回 running）；读不到状态 / ssh 失败 / 密码连接缺口令一律标 `unknown` 不动作。
- 同一轮掉线最多收敛 3 次（连续两轮健康探测才清零计数），超限 `declareDown` 判死（清运行态、error 带 systemd 事实）；结论写进 `running.health`（健康时为 null 不显示）；op 非空即跳过探测。

## 持久化

- 连接库持久化在 `$DSH_HOME/dsh-remote.json`（**v3**：连接库 + 同步 manifest）：连接目标为判别联合（alias / direct），每条连接带 `access`（`bindAddress` / `accessHost`，null = 自动探测 / 用绑定地址）；落盘形态 `StoredConnection` 多 `secret` 与 `rememberSecret`（只有勾选「记住」才写盘）；`RemoteConnection` 只暴露 `secretState` 三态（saved / session / none），口令值永不出 host；写盘 0600 + tmp/rename。**损坏即弃**：文件缺失 / JSON 解析失败 / `version !== 3` / 记录形状不对一律回空库——不做任何旧版本迁移（直连模型的连接记录带访问配置，旧形态没有可保留的等价信息）。运行态（阶段 / running 事实）只驻内存，宿主重启即回到 idle；本机没有需要清扫的常驻进程。
- 口令只允许出现在三处：勾选「记住」时的 `dsh-remote.json`（0600）、引擎的会话口令表、ssh 子进程环境；`/state`、保存响应、进度步骤、错误详情、日志里都不得出现明文；`RemoteConnection` 只有 `secretState` 三态（saved / session / none），`toRemoteConnection` 必须整字段投影而不是展开 `StoredConnection`。

## 陷阱（连接与访问）

- **口令场景不能设 `BatchMode=yes`**：它是「终端前没有人」开关——password / keyboard-interactive 认证方法被整条跳过，加密私钥的加载循环在空口令试解失败后直接 `quit`（见 `sshconnect2.c` 的 `load_identity_file`），根本不会进入 `read_passphrase`，askpass 也就不会被调用。有口令可递时必须去掉 BatchMode，靠 `PreferredAuthentications` + `NumberOfPasswordPrompts=1` 保证只走预期认证并只重试一次；没有口令可递时反而要用 BatchMode 防止 ssh 等一个永远不存在的终端。
- Windows 的 `CreateProcess` 不能把 `.cmd` / 脚本当 `SSH_ASKPASS`（实测 `spawn` 直接 EINVAL）——Win32-OpenSSH 用 `posix_spawnp` 起 askpass，只认可执行映像。因此 hook 走 `NODE_OPTIONS=--require`：`SSH_ASKPASS` 指向宿主自身可执行文件，Electron 宿主需 `ELECTRON_RUN_AS_NODE=1` 才会以 Node 模式运行；hook 读到环境变量后立刻写 stdout 并 `process.exit(0)`（不 exit 的话 Node 会把 ssh 传来的提示词当成入口脚本解析而报错）；NODE_OPTIONS 里的 hook 路径用正斜杠并加双引号（路径可能含空格，反斜杠会被 NODE_OPTIONS 解析器当转义吃掉）；首次使用做一次自检，机制失效时给出明确错误而不是让 ssh 报含混的 Permission denied。
- `ssh` 的命令级失败摘要必须走 `summarizeOutput`（cleanLines 会剔除本机 ssh 客户端横幅）：直接 `stderr.trim()` 会让 OpenSSH 10 的 post-quantum 警告顶掉真实原因（已在 `classifySshFailure` 修正）；pnpm 的真实错误常打在 stdout，失败详情须合并两路输出，并剔除本机 ssh 客户端横幅（OpenSSH 10 对无 post-quantum KEX 服务端打 `** … **` 提示）对 stderr 的污染。
- 远端命令统一 `bash -lc` 包装：非交互 ssh 不读用户 profile，nvm 装的 node / npm 全局 bin 可能不在 PATH 中。
- `dsh plugin` 的 `--profile` 必须在子命令前（Commander requiredOption 先于 variadic args）。
- `SshExecOptions.stdin` 是 `string | Uint8Array`：tgz 走二进制原始字节，ssh 通道本身二进制安全。
- **刻意不做 ControlMaster 连接复用**：宿主环境实测连接 poll 的长会话两次挂死（就绪行早已写入日志、slave 等不到数据直到本地超时；加 ServerAliveInterval 保活也未能幸免），同形态独立复现（裸 ssh / node spawn / mux 全组合、新启动静默等待 124s 命中）均未重现——宿主进程环境的差异不可穷尽，按确定性优先移除；建连开销由批量执行路径消化（部署段探查标记行一次拿全 + poll 远端有界循环 + verify/pid 附带）。
- **心跳的判死与收敛都必须基于 systemd 的显式事实**：直连探测失败只说明「不通」，不说明「死了」（宿主休眠、网络抖动、防火墙、systemd 正在 5s 重启窗口都在其中）——连续 3 次失败后也要先跑只读的 `buildHealthCommand` 看到 `inactive/failed` 才动手；`active` 是进程卡死（重启丢现场，只报告不动手）、`activating` 是正在拉起（等一等就回来）、读不到状态 / ssh 不通 / 密码连接缺口令一律 `unknown` 不动作。自动收敛复用 `runConnect` 全流程而不是裸 `systemctl start`——部署段幂等且带上版本对齐。
- **连接期的健康检查失败必须先分网络与实例**：TCP 可达性探测（`instanceReachable`）是「防火墙/路由问题」与「实例病了」的分界——前者重启实例无益，显式 `instance-unreachable`；后者才走复用实例的收敛回环。判据反了会把防火墙问题误报成实例崩溃（触发无谓重启）或把病实例误报成网络问题（错过自愈）。
- 健康检查按状态码判定存活会把正常的未登录访问误判为失败（实际发生过：远端对无凭据 `GET /` 应答 401）——任何 HTTP 响应都算活。
- 单元 active 且内容未变时 launch 复用旧实例（`reuse:`），重试连接走 `is-active` 判定不叠加新进程；**复用实例健康检查不过（TCP 可达）= 实例病了**（旧就绪行还在、HTTP 不应答）——重启自愈一轮回环；新启动实例失败属环境问题，报错不自愈。
- **绑定地址是远端机器事实，DHCP 变更会改写单元**：连接探查按最新实况重建单元（cmp 检出 → restart）——地址变了单元就变，重启使既有浏览器 Cookie 的 authority 失效，用户需重新登录；固定地址的场景（服务器 / 静态 DHCP）不受影响。覆写值校验为 IP 字面量，`hostname -I` 为空且无覆写时显式报错，不静默回退。
- 返回空库的分支必须用字面量新建对象，不得展开共享默认值——浅拷贝会共享 `connections` 数组引用，一次 push 污染所有读到空库的调用方（已修过一次，勿再引入）。

## 已确认决策（连接与访问）

以下为已拍板的行为决策及理由。

- **直连暴露替代本地隧道（2026-12 拍板，B 方案）**：实例绑定远端具体网卡地址，浏览器直达 `http://<addr>:<port>`；本地 `ssh -N -L` 转发子系统（转发句柄、首选端口段 13080–13111、转发租约 `forwards.json`、孤儿清扫、转发中断自动重连与风暴抑制）整体删除。动机：官方 web 设置的「远程连接」菜单（`dsh-client-remote-connection`，QR 配对 / 登录链接 / 设备管理）要求非回环可达地址——回环 + 隧道形态下二维码登录被官方面板隐藏，设备管理名存实亡；隧道子系统是插件最大的复杂度与事故面，而它存在的唯一理由是「实例只绑回环」。代价（已知且接受）：跳板机 / 仅 VPN 可达的拓扑不再支持（连接显式报 `instance-unreachable`）；明文 HTTP 落到网络（token + Cookie + Host 栅栏保护，TLS 需自前置反代）。
- 移除「断开」操作：远端实例作为 systemd 用户服务常驻（linger + 崩溃自动拉起）；下次连接按单元复用秒连、token 不变；「删除连接」只清本机记录、已保存口令，远端实例与已装产物保留。
- 跨机会话传输通道（`ctx.remoteTransport`）随直连改造**整体删除**：接收端（dsh-sessions 的导入路由）早已不存在，通道是死代码；dsh-sessions 导入域恢复时再以直连访问地址的形态重建。
- 别名连接不补密码、也不接受面板口令（`/secret` 直接 400）：给别名塞密码会覆盖配置里的认证顺序，且 `ProxyJump` 的口令提示会拿到同一份口令（跳板机与目标机口令可能不同），失败原因极难排查——需要密码时用「密码」方式新建连接，或把密钥配进 `~/.ssh/config`。
- 认证方式切换且未重填口令时不沿用旧值：私钥口令与登录密码不是一回事（两者共用同一个 `secret` 槽）。
- 密码连接允许没有口令（「清除已保存的口令」后保存放行）：操作前引擎抛 `SecretRequiredError` 走补录弹窗——不把注定失败的认证算成连接失败。
- 连接参数永远由 ssh 自己解析配置：`~/.ssh/config` 扫描层（sshconfig.ts）只供选择器展示，不模拟 `Match` 与默认值继承——摘要常缺 `Host *` 的 User / Port，属展示层近似。
- 不做第二套远端状态存储：连接库持久化在 `dsh-remote.json`，运行态只驻内存（宿主重启即回 idle）——直连模型下本机没有常驻进程，「重启即 idle」天然无幽灵状态。
- 心跳对 `active`（进程在但不应答）只报告不自动重启：重启丢现场，退避 60s 观察；`inactive/failed` 才自动收敛（复用 `runConnect` 全流程，不裸 `systemctl start`）。
