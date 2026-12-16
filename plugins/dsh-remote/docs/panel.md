# dsh-remote 面板交互

本文件承载连接卡片的展示与动作、徽标、toast 常驻显示点、迁移观察窗口、连接 / 编辑表单与口令补录、国际化插件特有约定；同步弹窗的交互见 [sync.md](sync.md)，部署与版本治理见 [deploy.md](deploy.md)，连接与访问见 [connection.md](connection.md)。控件原语与 toast 通道的通用约定见[根 docs/panel.md](../../../docs/panel.md)「面板交互约定」，本文件只留插件特有事实。

## 连接卡片

- 连接为可展开卡片：op 进行中是 spinner（官方 StateDot ongoing，占按钮区最左位与动作按钮中心对齐，文字进度 pill 让位），hover 经 OpHoverCard 浮层展示 progress 步骤时间线——官方 MenuSurface 材质 + CSS anchor positioning（锚名经内联 style 下发，`position-anchor` + safe 对齐回退）+ body portal，z-index 1100（官方 HoverCard 的卡片 z-100 压不过框架浮层故弃用），移出后 250ms grace 供指针移入面板。
- error 阶段是「连接失败」入口（按 progress.kind 取词：连接 / 同步 / 自动恢复 / 自动重连 / 升级 / 重启失败），点击开 Dialog：错误摘要 + 步骤时间线 + detail 全文。
- 其余阶段显示阶段 pill；running 且 `running.health` 非空时由心跳结论徽标**替代**阶段 pill（实例重启中 / 无响应 / 状态未知，拍板理由见「已确认决策」），hover 带 systemd 详情、展开区显示观测时间与日志尾部；`running.drift` 非空时再叠加版本漂移徽标（远端可升级 / 本机版本落后，hover 带两侧版本号说明）。
- info 事实行：node / npm / dsh / 插件版本（`running.machine` 定格 + `running.instance` 心跳实时）；卡片 note 显示**访问地址** `http://<host>:<port>`（IPv6 加方括号，不含 token）；**不展示打开用的 token URL**（拍板理由见「已确认决策」）。
- 动作按钮按阶段渲染：运行中只有「打开」（连接成功不自动开页，经卡片「打开」按钮进入访问地址 `http://<绑定地址|访问主机名>:<端口>/?token=…`；地址行只显示不含 token 的部分）；`running.health` 非空时出现「重新连接」（复用 `POST /connect` 全流程：幂等、实例已停即被拉起，口令缺失走既有补录弹窗）；drift=remote-behind 时出现「升级远端」（ConfirmDialog 明示两侧版本与「远端实例会重启、进行中的会话会中断」，确认后随即关窗、进度走卡片 spinner）；插件同步以 build-blocked 失败（错误 kind + `pendingBuilds` 回传）时动作区出现**常驻「允许脚本并重试」**（ConfirmDialog 明示批准语义，确认后按原勾选重发 `POST /sync` + `approveBuilds`，闭环见 sync.md）；运行中另有**常驻「重启实例」**（ConfirmDialog 明示重启影响，确认后 `stop` + 完整连接——排障出口，兼作旧版插件内容的生效手段）；非运行中只有「连接」；「删除」运行中也可用（本地全清，远端实例保留）；行上带同步下拉（hover 展开四项菜单，见 sync.md）。
- store 的 op 迁移检测只对**非用户发起**的完成投递事件 toast：看门狗 recover 走 starting → running 迁移，但用户没有点过连接——发「已自动恢复」与手动连接区分；用户点连接 / 升级的完成不发 toast（spinner 终态、阶段 pill 与版本事实行已是常驻反馈）。
- 事件类一次性 toast（自动恢复 / 自动重连 / 同步完成与失败）走共享 toast 套件（通道约定见[根 docs/panel.md](../../../docs/panel.md)「面板交互约定」）：store 持 `NoticeRelay`（`store.toasts`，描述子载荷跨语言切换存活），由注册在宿主壳层 `shell.overlay` 槽位的常驻显示点 `RemoteNoticesToast`（共享套件 `ResidentNoticeToast` + 插件窄 t 解析）订阅渲染并自清——显示点永不卸载，触发面（面板 / 弹窗）关闭前后完成的反馈都能播完，重复投递换 nonce 重开计时，无残留无重放；面板内不再渲染 Toast。操作类成功反馈（创建 / 保存 / 删除）不投递 toast——卡片增删与更新本身就是反馈。
- 迁移记忆只在面板观察窗口内存活：stopPolling（面板卸载）清 `prevPhase` / `prevOps` 并关 observing，`refresh` 的迁移检测与 `schedulePoll` 同被该窗口守卫（关闭后在途的 refresh 不记录迁移、不补发事件 toast、不再起定时器）——拍板理由见「已确认决策」。
- 测试按钮在新增 / 编辑表单里（卡片上没有）：不保存、不要求名称、只校验目标字段，结果行内常驻在表单（成功摘要 / 失败原因，下一次测试开始时清空，不走 toast）；失败需全文时看「连接」的失败详情弹窗。
- 新增 / 编辑表单：三段登录方式（`SegmentedControl`：SSH 别名 / 密码 / 密钥文件）+ 按段显示的地址 / 端口 / 用户 / 密钥路径 / 口令（官方 `SettingsSecretField` 写-only：已配置状态 + 留空不改 + 「清除已保存的口令」）+ 「记住口令」勾选（默认不勾）+ 别名选择弹窗（`SearchBox` 过滤，行内别名可点、元信息与路径保持文本可选）+ **访问配置区**（三种登录方式共用）：「绑定地址」（占位「自动探测远端网卡地址」，hint 明示明文 HTTP 与防火墙放行）与「访问主机名（可选）」；表单「测试」的成功结果附带远端候选绑定地址清单，供填写参考。
- 口令补录弹窗：密码登录的连接没有可用口令时（典型：没勾「记住」而宿主重启过），点「连接」「升级远端」「重启实例」或同步菜单先弹 Dialog 现场补录（`POST /secret` 只进内存，补完继续原动作）。
- client 侧 HTTP 封装自定义头 `x-dsh-remote`（请求校验与封装的通用约定见[根 docs/architecture.md](../../../docs/architecture.md)「双 half 架构」/「共享代码与内联机制」）。

## 国际化（插件特有）

- 词典通用约定（命名空间 `dsh-remote`、zh 键集事实源、注册与 seat 合成）见[根 docs/i18n.md](../../../docs/i18n.md)「多语言约定」。
- `PanelMessage`（`{key, params}` 或 `{text}`）是 store / 弹窗投影的消息描述子：跨语言切换存活的 toast（自动恢复 / 重连、同步摘要）整句入词典、不把可译片段当参数拼接，渲染期经 `messageText` 取词；Host errMsg / ssh 输出 / 条目名等外部事实用 text 原样展示、不翻译不吞。
- 取消 / 关闭 / 删除 / 保存用 common 词条；`ConfirmDialog` / `Dialog` 的 `cancelLabel` / `closeLabel` 由调用方传入，不内嵌文案；单测取词用 `test/i18n.ts` 的 `makeT`（见 [tests.md](tests.md)）。

## 已确认决策（面板）

以下为已拍板的行为决策及理由。

- 心跳结论异常时徽标替代「运行中」阶段 pill：「运行中」与异常结论并列是自相矛盾的两个状态；健康时 health 为 null 不显示。
- 面板的迁移记忆只在观察窗口内存活（面板卸载即清）：跨关闭窗口完成的迁移是旧闻，不补发事件 toast，事实由卡片状态 pill 呈现。
- 连接行不展示打开用的 token URL：启动 token 是凭据，「打开」按钮直接消费它；连接成功也不自动开页，以 toast 提示。
