# dsh-sessions 菜单与弹窗域

本文件承载菜单与弹窗域——会话行「…」菜单条目与弹窗分发（`src/client.tsx`、`src/client/*`，host 侧路由见 docs/surgery.md）——的行为语义、陷阱与取舍。磁盘手术域见 [docs/surgery.md](surgery.md)，测试地图见 [docs/tests.md](tests.md)。

## 菜单条目

- 侧栏会话行「…」菜单（官方 `sidebar.workspaces.session.menu.item` 槽位）提供两项，均带前置图标：迁移到工作区（`IconWorkspaceTreeOutlineRegular`）、迁移预设（`IconAgentPresetOutlineRegular`）；官方内置条目（置顶 / 重命名 / 分叉 / 复制 ID / 归档·恢复 / 删除类日常操作）由宿主提供，本插件不重复。
- 菜单条目组件在打开时读官方会话快照做前置闸门：子会话禁用两项迁移；官方行快照 `running`（回合进行中）或 `retainedBy` 任一来源计数大于零（本客户端正持有引用，含正在查看）时，会话必然已加载，同样禁用并给「已加载」原因。快照未及加载或盲区（已加载但空闲且未被本客户端持有，如刷新页面前已打开、或另一窗口加载）时条目保持可用，弹窗探针与 host 侧闸门仍会拦——客户端闸门只是前置反馈，不是安全边界。
- 宿主对打开过的会话长期持有（官方 RPC 面没有卸载入口，归档只停活动不清内存），因此已加载的唯一出路是重启宿主；禁用原因与弹窗提示都只指向重启。
- 行身份的 `displayTitle` 无标题时为空串，弹窗标题与会话 ID 兜底。
- 归档会话在侧栏按归档过滤灰显可见，两项操作对归档会话同样可用（归档会话不在宿主内存中，天然满足闸门）。

## 弹窗分发

- 行随菜单关闭而卸载，弹窗必须挂在行外：两项操作共用一个请求桥（`src/client/requests.ts`），`shell.overlay` 常驻条目（`src/client/dialogs.tsx`）按 `kind` 分发迁移弹窗 / 预设弹窗，请求按 `kind:sessionId` 换 key 重挂。
- 两弹窗打开时各探一次官方 `session.state`（`src/client/loaded.ts` 的 `useLoadProbe`，经注入面携带 `ctx.remote` 探针）：`active` ⇔ 宿主为该会话持有活 agent，与 host 侧 `assertNotLoaded` 所查的官方 `SessionStore` 同源等价，且读取是被动读、不激活会话。`active` 为真时禁用确认按钮并给行内常驻原因；探测期间禁用提交；探测失败按「未知」放行（网络/异常场景不误伤），host 侧守卫继续兜底。探针随弹窗重挂重新执行，不做弹窗存续期订阅（提交与确认之间的窗口由 host 侧守卫拦截）。
- 成功反馈的横幅由常驻条目自身持有（`src/client/dialogs.tsx` 的 `success` 态）：Toast 经 body portal 渲染、视觉位置与宿主无关，但 React 归属决定存活——弹窗成功（含归属未完成的补救指引）后自关，横幅挂在不随弹窗卸载的条目上播完 5 秒自清（官方 plugin-manager 的 PluginRefreshToast 同款模式）；nonce 作 key，同文案连续成功也重开计时。
- 失败与校验反馈行内常驻于弹窗 footer（`role="alert"`，重试或改选时清空），弹窗保持打开供直接重试——与仓库根 docs/panel.md 的通道约定一致（成功走 Toast、错误与校验反馈行内常驻、失败原因不随弹窗消失）。
- 通知通道划分通则见仓库根 docs/panel.md；跨语言切换须存活的提示用消息描述子 `{key, params} | {text}`，渲染期取词（见仓库根 docs/i18n.md）。

## 迁移弹窗的目标目录

- 弹窗版式：标题下是带会话名的简短说明；目标工作区用整行 `MenuSelect`（`modalAutofocus` 作为初始焦点，锚点显示工作区名，选中后下方给出完整路径），当前所在工作区作为标签行右侧的静态元信息（可访问名与 title 带完整路径）；目标目录为单选文件行列表（官方无独立 Radio 原语，行样式对齐工作区编辑弹窗的文件夹行：隐藏的原生 radio + 自绘圆点，强制色模式回退原生 radio；每行显示文件夹名、主目录 quiet Tag / 不可用 warning Tag，以及可选中复制的完整等宽路径文本；忙碌或未就绪时整行带禁用外观）；底部提示块收拢迁移约束。未选目标工作区时目录区显示虚线占位提示。
- 选择目标工作区后列出该工作区 `defaultEnvironmentId` 对应的已保存环境目录（`environment` 帧驱动更新；环境快照未到达时以工作区主目录兜底），默认第一项主目录；目录列表随 `useSyncExternalStore` 订阅更新，换工作区或环境资源被移除后，已选目录不在列表里则回落到主目录。
- 环境目录出现或变化、以及窗口回到前台时通过 `ctx.workspaces.checkResources(resources)` 向宿主复查可用性；`unavailableDirectories` 里的目录以 warning Tag「不可用」标出并禁用（图标换成警告三角），当前选中不可用时确认按钮禁用并给行内错误原因（`migrate.directoryUnavailableHint`）。检查失败（`checkResources` 返回 false 或拒绝）不阻止提交，也不假定目录可用。
- 提交只传所选目录路径给 `migrateSessionToWorkspace`，弹窗的可用性检查仅是前置提示；host 侧迁移仍会重新校验目录存在且属于目标工作区已保存环境。目标目录只允许该环境的目录，不提供任意目录选择。

## 会话列表刷新

- 迁移成功后客户端全量刷新官方会话列表（`sessions.refresh`）；刷新失败提示刷新页面查看新工作区。

## 官方快照事实

- 菜单闸门全部来自官方客户端快照（`useSessions` 全局标准席位），不读聊天内容；subagent 回退行仅存在于 byId。
