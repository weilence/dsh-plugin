# dsh-remote 测试地图

本文件承载本插件的测试地图：每个测试文件覆盖什么、单测 / 集成如何运行；单测与集成的划分判据（是否 spawn 真外部进程 / 走真 socket）、默认只跑单测与集成手动执行的时机见[根 docs/testing.md](../../../docs/testing.md)「测试约定」。

## 如何运行

- 单测：`pnpm --filter @weilence/dsh-remote test`（默认，跑 `test/unit/`；四项检查随之只覆盖单测）。
- 集成（手动）：`pnpm --filter @weilence/dsh-remote test:integration`，现仅 `test/integration/pack.test.ts` 真 pnpm pack；重要改动与发版前应跑一遍。

## 单测（test/unit/）

- `launch.test.ts`：`dsh web:` 启动行的宽松解析。
- `patchDoc.test.ts`：两层 patch 层扫描（insert 行读取）。
- `shared.test.ts`：一致性谓词与 canonicalJson；MCP 行配置签名（`editableMcpConfig` 口径 / `mcpSignature`）、`mcpStatus` 四态（任侧签名缺失为 unknown）、凭据前缀归一 `mcpRefKey` 与摘要 `mcpRowSummary`；`compareDshVersion` 的 semver 序（prerelease 逐标识、前导 v 与 build 元数据不参与、畸形回 null）与 `dshDrift` 三态；`accessHostDisplay` 的 IPv6 方括号。
- `localenv.test.ts`：技能摘要折叠（`foldSkillDigest`）；勾选技能文件收集（`collectSkillFiles` 目录包与单文件并集、base64 编码、隐藏段跳过）；MCP 行扫描与草稿映射（`scanMcpRows` 识别官方行插件的 insert 行 / 覆盖行 fold / `unsupported` 三类禁选归类 / 配置不合法回退行 id，`mcpConfigToDraft` 的 stdio / http 映射与 args 归一）。
- `localproc.test.ts`：`decodeLocalOutput`（win32 + 936 的 GBK 字节解出原文、UTF-8 不被回退误转、65001 / 未知 / null 码页保持 UTF-8、非 win32 不回退）；`codepageLabel` 常见码页映射与 65001 / 未知归 null；`parseCodepageOutput` 从 chcp 本地化输出解析数字（无数字 / 空回 null）；`resolveWindowsCommand` 目录优先于扩展名、跳过缺失项与空目录段、全缺回 null；`resolveWindowsPnpm` 按 PATH 找绝对路径、找不到 / PATH 缺失回 null。
- `hostversion.test.ts`：`readHostDshVersion` 从宿主入口解析宿主 app-boot 版本（同机另一目录的旧副本不影响）、pnpm 符号链接布局下按真实路径解析、入口缺省 / 包缺版本回 null。
- `service.test.ts`：单元内容与启动 / 停止 / 轮询 / 端口探测 / 端口读取 / 网卡地址探查 / 存活核实命令的确定性文本断言——Type=exec、登录 PATH 注入、显式 `--host` 与可选 `--trusted-host`、显式 --port、% 与引号转义、标记行、候选端口表、核实命令只读不 start/restart/stop。
- `sshconfig.test.ts`：Host 字段、通配与 Match 截断、同名合并、Include 展开与环、缺失文件。
- `ssh.test.ts`：`buildSshInvocation` 的三种目标与 extra 参数位置；口令场景无 BatchMode；失败分类含 host-key；askpass 环境与 hook 自检真跑子进程。
- `connections.test.ts`：目标与访问配置校验（地址 / 端口 / 用户 / 密钥文件存在性；bindAddress 必须 IP 字面量、accessHost 走主机名形态、缺省自动）；口令落点规则（记住 / 会话 / 清除 / 切认证方式不沿用）；v3 持久化与旧版本损坏即弃 + 0600 写盘；`toRemoteConnection` 脱敏与访问配置投影。
- `gateway.test.ts`：`exchangeInstanceCookie` 与 `callRemoteGateway` 对真本地 http server——同 authority Cookie 校验矩阵（缺失 / domain / 错误 Path / 重复 / 错误 location 各自拒绝）、认证失败（401 / 500 / 302）不跟随跳转、Cookie 不跨 authority；网关 RPC 的请求头与载荷形态、信封 ok true / false 两态、非 JSON / 坏信封 / 接口跳转各按实际原因失败；`callInstanceRoute` 的本插件路由通道（裸 JSON 载荷、octet-stream 二进制上传、HTTP 状态与原文透传、跳转拒绝）；`openRemoteStreamFirst` 的流通道（真 ws 服务端校验握手 Cookie / origin、open 帧形状、item 首帧后 cancel 收尾；假 socket 的 error 帧透传 / 首帧前 end / 超时各按显式失败收口）。
- `probe.test.ts`：`parseToolProbe` 的探查合并输出解析——三个工具齐全时拿到各自版本、工具缺失时对应字段为 null（错误文本不冒充版本）、输出畸形（无标记行 / 空输出）按整体不可用处理。
- `pack.test.ts`：`packPackage` 的本机拦截分支——win32 解析不到 pnpm 时抛可读的显式错误、不经 shell；包根有 package.json 而无任何 JS 产物时显式报错且发生在 spawn 之前（端到端打包语义由集成的 `pack.test.ts` 真 pnpm 覆盖）。
- `engine.test.ts`：用 fake ssh / 可达性 / 扫描依赖做全链集成——
  - 连接含部署段：tgz 推送与版本对比、token 解析；systemd 启动段——单元 stdin 落盘断言 / 无 systemctl、linger 失败、总线不可达、start 失败的分类报错（无 nohup 回退）/ 服务事实缺失部署段中止。
  - 实例版本判定组：复用直连 / 自报版本落后回环 systemctl stop / 旧插件 404 回环 / 非 404 失败显式报错不盲目重启 / 重启后仍不匹配只回环一次 / 复用实例健康检查不过自愈回环。
  - 版本漂移与手动升级组：部署段远端较新不降级（无 npm install、machine.dsh 记远端实际值、step dsh-newer）/ 远端较旧（含 prerelease 序）npm 装目标版本 / pnpm 全局管理的 dsh 走 `pnpm add -g`（不碰 npm 全局安装）/ 安装命令成功但读回 dsh -V 仍是旧版本 → 显式报错且不进入启动段 / 远端原本未装 dsh 时用安装后读回的路径生成单元 / 实例自报新于目标不经 stop 直接接受并种下 local-behind / 心跳漂移实时刷新（落后显形、追平清空）与本机现读升级（fake 可变的 `setCurrentDsh`）/ startUpgradeRemote 完整升级流（装新版本、旧实例 stop 收敛、回 running、progress.kind=upgrade）/ 升级失败 error / 互斥与缺口令 / startRestartRemote 无漂移也显式重启（远端 half 重启路由触发 + 完整连接、progress.kind=restart、零 ssh stop）/ 重启互斥与缺口令。
  - 四类同步（事实与写入经实例接口，自身同步段例外走 ssh，见 sync.md「自身同步」）：提交即执行（已一致项勾选即强制重推——skills 经 sync-skills 路由按技能分组整体重写、全局指令经 sync-prompt 路由强制重写，未勾选零路由调用不删除）；同步入口在启动 token 401 时先经连接流程重读 token 再写入；skills 组：路由负载形状（根 + 技能分组文件清单）、实例未运行显式 gateway-failed、远端插件旧版 404 显式报错指引重连升级；prompts 组：路由载荷原文、实例未运行指引先连接、本机缺失显式失败；MCP 经官方 Connectors 组：逐台现取 watchServers 首帧写 saveServer（远端已有前缀等价名行走编辑、否则新建、远端独有条目零接触）、conflict 重取一帧重试一次（再 conflict 原样失败）、refused 不重试且一台失败不影响其余台（失败汇总 + 成功台记 lastSync + 运行态保留）、不可同步行引擎侧过滤、实例未运行显式 gateway-failed；插件安装的官方网关组：payload 经实例路由上传（name / pkg 清理参数在 query、当前文件保留语义在远端 half）、installBundle 的 payload 绝对路径 spec（部署定格 `$HOME`）与 registry 精确版本 spec、远端已有同包先卸后装（already-installed → removeBundle + installBundle）、build-blocked 失败携带 `pendingBuilds` 且批准重试随请求传 `approvedBuilds`、实例未运行显式 gateway-failed、官方诊断进 message 与 pnpm 原文进 detail；自身勾选 → ssh 部署通道装毕重启实例（packPlugin + pushFile + `dsh plugin add` + `systemctl stop` + `ensureRunning`，零远端路由零网关调用）/ 自身与插件同勾 → 自身置首先装重启、其余经新实例网关安装 / 旧无 scope 名 `dsh-remote` 不可经同步安装；互斥；运行中同步失败不丢连接；remoteInventory 组：skills/prompts 走 sync-facts、插件走官方 `listBundles`（只列激活中 bundle）、MCP 走流式网关，启动 token 401 空闲时自动重连后读取、插件网关 / MCP 流抛错按类 null 降级、实例未运行四类全部 null 且零 ssh。
  - 直连访问组：部署段直通 → start → poll → access → health → running（running 定格 accessUrl / bindAddress / accessHost / port）；连接声明的绑定地址覆写探测值（`--host` + `--trusted-host` 进单元、URL 用主机名）/ 远端无可绑定地址且无覆写显式报错；健康检查不过时按 TCP 可达性分流——不可达 `instance-unreachable`（防火墙指引、零 stop 动作）/ 可达而 HTTP 不应答 → 复用实例自愈一轮再失败显式报错；单元端口与实际监听不一致以实际端口组装访问地址并记 port-drift。
  - 心跳组（`fakeClock` 推进假时钟驱动 `heartbeat()`）：健康不动作不建连 / 每拍顺路问 /version 刷新实例自报身份（展示实时、不触发动作）/ /version 401（启动 token 已随远端进程重启轮换）→ 复用连接全流程重读当前 token 并更新 accessUrl / 10s 节流与 3 次判死阈值 / active → 无响应保留运行态退避 60s / activating → 重启中不动手 / inactive → 自动收敛走全流程回 running（op=recover）/ 收敛失败 error（progress.kind=recover）/ 收敛 3 次超限判死 / 核实 ssh 失败 unknown 不动作。
  - 其他：`probe` 无状态探针（三段版本 + 候选绑定地址）；会话口令三态与重启后补录；真 `bash -n` 语法校验全部远端命令——join 拼接缺分号只在真 shell 暴露，mock 全绿不等于命令合法；mock 按命令子串（`__NODE__` / `grep -m1` / `is-active` / `systemctl --user stop`）区分。
- `client-store.test.ts`：op 迁移检测的事件 toast（自动恢复、同步完成与失败摘要；用户发起的连接 / 升级完成与写操作不投递 toast）；表单测试结果落 `testResult` 行内（含候选绑定地址的展示变体）；口令弹窗门控与补录后续动作（连接 / 同步 / 升级 / 重启四入口）；build-blocked 批准重试按原勾选重发并携带 approveBuilds；ssh config 懒加载；面板关闭边界（跨关闭窗口完成的连接迁移、关闭期间完成的同步与关闭瞬间在途的 refresh 都不补发 toast）。
- `sync-view.test.ts`：SyncDialog 的 rowsOf 投影与 `selfSyncNeedsConfirm` 确认门（plugins 勾选自身才确认）；MCP 行的分层说明行 / 不可同步与远端继承行禁选（problem 红字）/ 远端停用与启动失败进说明行。
- `panel.test.tsx`：面板渲染文本；三段登录表单与口令状态；访问配置区（绑定地址 / 访问主机名 + 明文 HTTP 提示）；补录弹窗与未连接同步的引导弹窗；事件 toast 经 `store.toasts` 投递而面板内不渲染；表单测试结果行内；运行中卡片的访问地址行；版本漂移徽标与升级入口 / 确认弹窗；重启实例按钮常驻与确认弹窗；心跳结论替代「运行中」pill 与异常时的「重新连接」入口；宿主语言切换。
- `host.test.ts`：假 ctx + 临时目录两层 patch（含官方行插件的 mcp-server 行）做路由的请求-响应集成测试（含 `/test` 无状态探针、`/local-rows` 清单含 scoped 自身行与 MCP 行、`/upgrade` 与 `/restart` 与 connect 同构的状态码、缺口令 409、`/secret` 只进内存、`/ssh-hosts` 形状）；远端 half 的同步路由（`DSH_HOME` 重定向到临时根：sync-facts 的两根摘要与全局指令摘要、sync-skills 按技能清目录整体重写 + 越根路径 / 坏技能名 400、sync-prompt 原子写、payload 上传落盘 + 同包清理（相似名包不误删）、restart-instance 先应答）。

## 集成（test/integration/，手动运行）

- `pack.test.ts`：真跑 `pnpm pack --config.ignore-scripts=true` 校验产物命名、错误上抛与「prepack 不执行」（Windows / 无 pnpm 跳过）。

## 测试辅助

- `i18n.ts`：单测取词辅助 `makeT`（与宿主同一种插值语义，含 common 词条快照），非测试文件。
