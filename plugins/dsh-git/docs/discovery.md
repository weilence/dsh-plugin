# dsh-git 仓库发现

本文件承载 dsh-git 仓库发现的规格与陷阱、取舍：仓库判定与扫描、路由 wire 契约、两处显示位置的注册、仓库面板；提交历史见 [docs/history.md](history.md)，测试覆盖见 [docs/tests.md](tests.md)。

## 定位

- 「Git 仓库」页：递归发现当前会话目录、以及会话所属工作区已保存环境各目录下的全部 Git 仓库，在仓库间切换浏览 VS Code 同款的泳道式提交历史——目录本身不是 Git 仓库也能找到子目录里的仓库。页面按配置挂在两处：右侧栏标签、聊天上方的会话视图标签行（默认只开会话视图）。
- 仓库发现链路纯读文件系统（不依赖 git 二进制）；分支与远端摘要读自 `.git/HEAD` 与 `.git/config` 静态内容，不执行 `git status` 类动态查询；剪枝目录内部的仓库不会被列出。

## 结构导览

- `src/index.ts`：host half，`apply` 注册 repos / log / files / sync / status / diff / action 七条桥接路由（各读取与写操作链路见 docs/history.md）。
- `src/scan.ts`：仓库扫描与三类判定（`scanGitRepositories`、`PRUNED_DIRS`）。
- `src/shared.ts`：host 与 client 共用的路由常量与 wire 类型（与提交历史共用）。
- `src/client.tsx`：client half——两处入口的注册随 placement store 重建、插件详情页配置面板；`inject` 含 `workspaces` 并把官方工作区服务注入正文，用于读取会话归属与默认环境。
- `src/client/placement.ts`：显示位置的模块级 store（localStorage 持久化，见 docs/history.md「配置面板」）。
- `src/client/ReposBody.tsx`：仓库面板主体——扫描、仓库选择、工具行（仓库选择器 / 引用选择器 / 搜索）、自动刷新、工作区状态与提交图的容器，两处入口共用。
- `src/client/DiffTab.tsx` / `diffAddress.ts`：右侧栏文件差异标签正文与 `dsh-resource://git-diff/...` 地址编解码。
- `src/client/ReposBody.module.css`：仓库面板样式。
- `src/client/api.ts`：client 侧经 `@dsh-plugins/shared/api` 对 host 四条路由的请求封装（与提交历史共用）。

## 仓库判定与扫描

- 三类判定：目录含 `.git` 目录（standard）；含 `.git` 文件（linked，按 `gitdir:` 指针解析真实 git 目录，相对 / 绝对路径均可）；目录直接含 HEAD + objects + refs（bare）。
- 分支解析 `HEAD`（`ref: refs/heads/` 前缀剥离；detached 40 位十六进制给短提交号）；远端解析 `config` 的 `[remote "origin"]` url；扫描发现链路全部读文件、不 spawn git（见 [spec.md](spec.md)「数据链路分界」）。
- 扫描语义：发现仓库后继续下探工作树（能发现嵌套仓库与子模块），但不进入 `.git` 内部、剪枝目录（`node_modules` 等，`scan.ts` 的 `PRUNED_DIRS`）与裸仓库内部；符号链接目录不跟随（dirent 判定天然如此）。
- 多根扫描（0.4 多目录工作区）：`scanGitRepositories` 的 `extraRoots` 并入主根之后——被前面根包含的额外根跳过（主根已覆盖），外层额外根保留（可覆盖兄弟目录），仓库按绝对路径跨根去重且保留首次发现的结果（`scanRoot` 记录来源、`relPath` 相对它）；每个根独立使用深度 / 目录 / 仓库预算，任一截断即整体 `truncated`；主根不可读仍抛错，额外根不可读跳过，不影响其余根。
- 深度 / 目录 / 仓库三上限（默认 6 / 20 000 / 500）超限置 `truncated`；深度之外未访问不算截断。
- `relPath` 是 wire / 展示字段，统一 `/` 分隔：`path.relative` 结果 `split(sep).join('/')`（Windows 产出 `\` 须规范化，为何不可替换字面反斜杠见下方「陷阱」）。

## 路由与 wire 契约

- 七条路由：`POST /plugins/dsh-git/repos`（扫描）、`POST /plugins/dsh-git/log`（提交图）、`POST /plugins/dsh-git/files`（单提交文件变更）、`POST /plugins/dsh-git/sync`（传入 / 传出差异清单）、`POST /plugins/dsh-git/status`（工作区状态）、`POST /plugins/dsh-git/diff`（单文件差异内容）、`POST /plugins/dsh-git/action`（写操作）。扫描入参 `{ cwd, roots? }`：`cwd` 必填且必须可读；`roots` 是可选的额外根列表（环境目录），每项必须是非空绝对路径，非数组 / 非字符串 / 相对路径 400，已删除或不可访问的目录跳过；响应 `{ root, roots, repos, truncated }`，`roots` 为实际覆盖顺序（去重、跳过被包含项），每个仓库带 `scanRoot`。
- 路由统一经共享包 `registerBridgeRoute` 注册：认证由宿主路由默认 `required` 准入在分发前完成（`requestRejection` 已并入该准入），插件侧随后校验回环 Host 头 → 方法 → 可信来源（`sec-fetch-site`）与子协议头（POST 校验 `x-dsh-git: 1`）。
- 目录参数先 `stat` 预检；log 的 limit 非法直接 400；files 的 hash 校验 4–40 位十六进制；diff 要求仓库相对文件路径（按 `/` 分段，拒绝前导 `/`、空段、`.` / `..` 与 NUL；反斜杠按 POSIX 合法文件名字符保留，工作区读取另做仓库根包含校验）及 `{ kind: 'working' }` 或 `{ kind: 'commit', hash, base? }` 来源；status 入参 `{ repo }` → `GitWorkingTree`（上游 / 领先落后 / 文件两列状态，形状见 docs/history.md「工作区状态链路」）。
- host 与 client 的路由常量和 wire 类型集中在 `src/shared.ts`；client 侧封装在 `src/client/api.ts`（请求头区分子协议的机制见根 docs/architecture.md）。

## 仓库面板（ReposBody）

- 两处入口、一个正文：右侧栏走两段式注册——标签类型进 `ctx.sidebarRightTabs.register`（`extension` 优先带缺省，指南入口 order 40 排在官方 files / terminal / browser 之后），正文进 keyed 槽位 `sidebar.right.pane.tab`（key = 类型 id `@weilence/dsh-git`）；会话视图进 list 槽位 `conversation.view`（条目 id = 类型 kind `git-repos`，order 10 排在 Chat 之后，`label` thunk 跟随宿主语言）。两处都由同一个 `injectBody` 注入 `formatTime` / `formatRelative` / `openResource`（后者转发 `ctx.sidebarRight.openResource`）。另注册 `git-diff` 标签类型（id `@weilence/dsh-git/diff`，匹配 `dsh-resource://git-diff/**`）与同键正文，不受 placement 影响。
- 入口随 placement store 重建：`ctx.effect` 内订阅，变化时**只重建变化的一处**（右侧栏 = 标签类型 + `slots.inject` 正文，会话视图 = `slots.inject` 条目）——未变的一处若也释放重注，宿主名单会先去掉再加回该条目，已激活的视图随之卸载重挂。标签类型决定 `openTab` 认不认这个 kind，会话视图条目决定标签行有没有这一格——两处都不能靠正文渲染空壳替代。
- `ReposBody` 的 props 只取 `ScopeStandardProps<'session'>` 的 `sessionId` / `useSessions`：`SlotComponent` 是普通函数类型、参数逆变，带某一 seat 专属 owner props 的宽类型注册不进另一个 seat。
- 会话视图标签行由宿主在注册视图 ≥ 2 时显示（Chat 固定首位），只渲染激活的视图，每会话的视图偏好由宿主持久化；`.viewArea` 与右栏标签体同为 flex 纵向列，正文 `height: 100%` 布局两处通用。
- 0.4 起 `conversation.view` 的正文由 View 自己占满剩余高度并延伸到输入框下方：根节点设 `z-index: 1; flex: 1 1 0; min-height: 0; overflow: hidden`，面板自己滚动；不再声明已被 0.4 移除的 `data-conversation-composer-overlay`。两处共用的 `.body` 默认 `margin-block: 1px calc(-1 * var(--dsh-composer-height, 0px))`，`[data-conversation-content] .body` 才用 `152px` 回退，右侧栏因此不会被负下边距裁切。宿主仍在对话滚动体上实时发布 `--dsh-composer-height`，`CommitGraph` 的 `.wrap` 以 `[data-conversation-content]` 祖先限定预留 `calc(var(--dsh-composer-height, 152px) + 16px)`（152px 是首帧回退）避免被输入框盖住。根节点 `isolation: isolate` 让面板内部 z-index 不外溢（标签行的激活条仍压在面板顶边之上）。
- 扫描根取 `PropsRuntime` 标准份额 `sessionId` 对应的 `SessionSummary.cwd`（主目录），并以同一会话在工作区列表里的归属找到默认环境，将环境资源目录交给宿主并入扫描；无 cwd 显示原因、不发请求；`useSyncExternalStore` 订阅 `workspaces.list` / `workspaces.environments`，工作区归属或环境目录变化即重扫；扫描、读提交、读工作区各自以序号防串台。
- 仓库选择默认「会话目录所在仓库 → 首个仓库」；重扫后选中仓库消失则回落，未消失不换。仓库选项文案沿用 `name` / `name（relPath）`，多根扫描时 `scanRoot` 不在主目录的仓库追加 ` — <扫描根绝对路径>` 以区分同名仓库与根目录仓库。
- 工具行一行放下三件：**仓库选择器**（共享 kit 的 MenuSelect 药丸锚点）、**引用选择器**（MenuSelect，锚点带分支图标——未筛选时显示当前分支，兼作身份显示；筛选中显示所选引用并以主色淡底标出。菜单首项「全部提交」，其后分「分支」「标签」两组（MenuSelect 的 `group`：组前分隔线 + 官方 MenuLabel 标题行）——分支组本地分支在前（HEAD 置顶并带「当前」标记）、远端分支在后，选项由 `refOptions` 从 host 随页返回的全部引用（`GitRefs`）推导，键带 `branch/` / `remote/` / `tag/` 前缀防同名混淆）、**搜索框**（官方 `Input`，按提交信息或作者搜索：输入即时回显，`useDebouncedValue` 防抖 200ms 后才向服务端查询）。两个选择器按内容宽度靠左（下限 64px、上限 40%、超长截断），搜索框占满右侧剩余宽度（下限 96px）；选择器的布局类经 MenuSelect 的 `rootClassName` 挂在 Menu 的锚点包裹层上（缘由见下方「陷阱」），`className` 只管按钮皮肤（筛选生效的底色）。
- 引用选择器的当前分支取扫描信息的 `GitRepoInfo.branch`（`.git/HEAD` 静态读取，不额外调 git）；detached（`branch` 缺省、`head` 为短提交号）时锚点显示 `短提交号（detached）`，菜单照常可选。引用筛选与仓库根一起存（`refPick`），换仓即失效——筛选不会无声套到新仓库上；搜索词则保留。
- 搜索与引用筛选在 host 侧走 git 参数（`--author` / `--grep` 两路合并、引用给 refname），client 以防抖值从第一页重读；无匹配时正文给「没有匹配的提交」+「清除筛选」，没有页脚。
- 没有刷新按钮：窗口重新获得焦点立即重读、面板打开期间每 30 秒轮询（`REFRESH_INTERVAL_MS`），三条链路（扫描 / 提交图 / 工作区）同步重读。刷新不闪 loading——三条链路的状态都带所属键（扫描带 cwd、提交图 / 工作区带仓库根），同一目标重读时保留已显示的结果、读到后原位替换，只有首次加载与换目标才进「正在扫描 / 正在读取」。
- 工作区状态（`readWorkingTree`）与提交图同节奏拉取，失败只行内提示（`role=alert`）不影响提交图；节点本体见 docs/history.md「泳道布局与行几何」。
- 仅非标准形态（裸仓库 / 关联工作树）在工具行下显示形态标记行；仓库根路径不显示（下拉已含仓库名与相对路径）。
- `formatTime` / `formatRelative` 注入 ReposBody（均事件时间取词，跟随宿主语言；相对时间用 `Intl.RelativeTimeFormat`）。
- 空仓库显示空态；git 不可用、非 git 目录等失败原因行内常驻展示。
- `@deepseek-ai/dsh-client-ui-sidebar-right` 在 `pnpm-workspace.yaml` catalog 中随平台版本升级（插件 devDependencies 一律 `catalog:`，见根 docs/release.md）。

## 陷阱

- `relPath` 规范化只能 `split(sep).join('/')`，不可对字符串替换字面反斜杠——POSIX 上反斜杠是合法文件名字符，字面替换会破坏路径。
- 扫描发现链路不得 spawn git（见 [spec.md](spec.md)「数据链路分界」）。
- 事件时间取词的固定点位：`formatTime` / `formatRelative`——取词时机写错文案会定格（机制见根 docs/i18n.md）。
- MenuSelect 的父级布局约束（flex / min-width / max-width）必须经 `rootClassName` 挂 Menu 的锚点包裹层——它才是父级 flex 里的 flex 项。挂到锚点按钮上时百分比相对包裹层求值：包裹层按内容撑开后，按钮被 `max-width: 40%` 压成自身宽度的 40%，图标与文案整个截掉、只剩箭头（实际发生过）。
- `@deepseek-ai/dsh-client-ui-conversation` 只作 type-only 引用（`SlotMap` 合并让 `conversation.view` 成为合法槽位键），同时列入 `dsh.client.inject` 保证会话视图插件先声明槽位。
- 额外扫描根只来自会话所属工作区的默认环境；未归入工作区的会话只扫主目录（会话日志里可能残留的旧环境记录在客户端不可见，也不在扫描范围内）。`workspaces` 是 client `inject` 的必需服务；环境目录是宿主存储的物理路径，额外根是否被包含 / 包含主根由宿主按路径关系归一，客户端不自行比较路径大小写或分隔符。

## 取舍

- 扫描语义：发现仓库后**继续下探**工作树（能发现嵌套仓库与子模块），但不进入 `.git` 内部、剪枝目录与裸仓库内部；深度之外未访问不算截断——用户已确认。多根扫描把会话所属工作区环境的目录一并纳入，仓库跨根去重并保留主根 / 环境的顺序。
- 工具行（用户定）：仓库选择器、引用选择器、搜索框一行放下，搜索框右侧不再有引用筛选下拉；引用选择器继承原下拉的全部选项，未筛选时锚点兼作当前分支的身份显示；刷新按钮去掉，以焦点 + 30 秒轮询的自动刷新代替；概览小字（提交数 / 贡献者 / 标签 / 时间跨度）去掉；不再有「显示作者 / 时间」勾选；仓库根路径仍不显示——用户已确认。
- `engines.dsh` 随平台版本协同升级（规则见根 docs/release.md）：`sidebarRightTabs` 与 `conversation.view` 槽位的要求随之覆盖。
- 显示位置默认**只开会话视图**（右侧栏关）——用户已确认。
