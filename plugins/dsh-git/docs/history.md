# dsh-git 提交历史

本文件承载 dsh-git 提交历史的规格与陷阱、取舍：提交图 / 文件变更 / 工作区状态 / 文件差异 / 写操作链路、泳道渲染、提交行与子行、虚拟节点、右键菜单、悬停卡片、配置面板（显示位置、文件清单、提交图偏好与悬停延时）；仓库发现与面板工具行见 [docs/discovery.md](discovery.md)。

## 定位

- 提交图对齐 VS Code 源代码管理图（本机 1.151.1 的产物实证）：泳道模型、行几何、徽标规则、分页、虚拟节点、右键菜单与悬停卡片内容均以其为准；行内展开是 VS Code 的树形子行形态。
- 提交图、文件变更、工作区状态、文件差异与写操作链路由 host half spawn git（依赖 PATH 中的 git，仓库发现链路不需要）。读命令只读（`GIT_OPTIONAL_LOCKS=0`、10s 超时）；写操作（检出 / 创建分支 / 创建标签 / cherry-pick / 删除引用）60s 超时、需要 git 的锁。搜索与引用筛选在 host 侧走 git 参数（固定字符串、不区分大小写），client 侧只做 200ms 防抖。

## 结构导览

- `src/git.ts`：spawn git 的统一入口（execFile 无 shell、超时、空仓库识别、git 缺失中文原因）。
- `src/log.ts`：提交图（分页 / 搜索 / 引用筛选）、文件变更（含基准）、传入 / 传出差异与工作区状态链路（`parseStatus` 导出供单测）。
- `src/diff.ts`：读取单个文件在指定提交 / 工作区两侧的文本，二进制判定与单侧大小上限。
- `src/actions.ts`：写操作——参数形状校验（路由层）、名称走 `git check-ref-format`、每类动作的 git 参数。
- `src/client/graph.ts`：泳道布局（`layoutSwimlanes`）、行与子行占位的 SVG 几何（`describeRow` / `describePlaceholder`）、悬停定位纯函数（`placeCard`）；常量 `ROW_HEIGHT` / `LANE_PITCH` / `DOT_RADIUS` / `CORNER_RADIUS`。
- `src/client/commits.ts`：引用徽标（`groupBadges`）、引用筛选选项（`refOptions` / `refName`）、作者头像（`authorTone` / `authorInitials`）、文件树（`buildFileTree` / `compareFilePaths`）。
- `src/client/CommitGraph.tsx`：提交图渲染——节点行、树形子行、虚拟节点、引用徽标、右键菜单、创建 / 删除弹窗、悬停卡片。
- `src/client/DiffTab.tsx` / `DiffTab.module.css` / `diffAddress.ts`：右侧栏「文件差异」标签正文（官方 `DiffBlock` 统一 diff）与资源地址编解码。
- `src/client/artwork.tsx`：自绘小图标（标签、云——官方图标集没有）。
- `src/client/CommitGraph.module.css`：提交图样式；泳道色类（`.cHead` / `.cRemote` / `.c0`–`.c4`，SVG 以 `currentColor` 取色）、`.card` 注释含 z-index 层表，`.wrap` 在会话视图里为浮在底部的输入框预留空间（缘由见 docs/discovery.md「仓库面板」）。
- `src/client/ReposBody.tsx`：标签体——三条读取链路、分页（滚到底加载、刷新按已加载条数重读）、服务端筛选、写操作执行与刷新。
- `src/client/notices.ts`：一次性通知通道（`NoticeRelay<string>`），client.tsx 在 `shell.overlay` 槽位注册常驻显示点。
- `src/client/ConfigSection.tsx` / `.module.css`：插件详情页配置面板。
- `src/client/hoverDelay.ts` / `fileLayout.ts` / `graphSettings.ts` / `placement.ts`：模块级 store（localStorage 持久化）：悬停延时、文件清单展示方式、提交图偏好（徽标模式 / 传入传出开关 / 每页条数）、显示位置。
- `src/client/useDebouncedValue.ts`：防抖值 hook——搜索框即时回显，查询按防抖后的值走。
- `src/client/useAfterMount.ts`：挂载满一定毫秒才为真的 hook——展开节点的「读取中」说明行靠它延迟出现。
- `src/client/locales.ts`：词典，命名空间 `dsh-git`，zh 是键集事实源、en 逐键补全（机制见根 docs/i18n.md）。
- `src/client/GuideArtworkGit.tsx`：指南入口的图标组件。
- `src/css-modules.d.ts`：`*.module.css` 的类型声明。

## 提交图链路（src/log.ts 的 readGitLog）

- `git log --topo-order --all`（选了引用则只给该引用的 refname）+ `--skip=N -n M+1`（探测 `hasMore`）+ `git for-each-ref` + `git rev-parse --verify --quiet HEAD`（空仓库 head 为 null），三者并行；`refs`（分支 / 远端 / 标签）与 `head` 随每页返回，与分页无关。
- 搜索词：`--fixed-strings --regexp-ignore-case`，`--author` 与 `--grep` 各查一次按哈希去重合并（作者匹配在前）——git 把两种限定当作「同时满足」（实证），VS Code 同款两路查询；两路各自分页，页边界可能重复，client 追加时按哈希去重。
- 字段分隔 `\x1f`、记录分隔 `\x1e`（subject 与多行正文 `%b` 都不会与之冲突，正文是末位字段）。
- refs 分类走 for-each-ref 的命名空间前缀（`REF_NAMESPACES`：branch→heads / remote→remotes / tag→tags），不解析 `%D`（原因见下方「陷阱」）。
- 空仓库（stderr `does not have any commits yet`）是空列表不是错误；git 缺失（ENOENT）给明确中文错误。
- wire（`GitLog`）：`commits[]`、`hasMore`、`head`、`refs`；请求（`GitLogRequest`）：`repo`、`skip?`、`limit?`（1–1000）、`query?`（≤200 字符）、`ref?`（`branch/x` / `remote/x` / `tag/x`，`refToRevision` 映射为完整 refname）。

## 文件变更链路（src/log.ts 的 readCommitFiles / readSyncChanges）

- 基准缺省：`git show --first-parent --numstat -z` 给行数、`--raw -z` 给状态字母（二进制行数是 `-`，置 undefined；合并提交展示相对第一父提交的变更，根提交相对空树）。
- 给了基准：`git diff --numstat -z base hash` + `--raw -z`，基准随结果返回（`base`）。
- 重命名记录两个字段 old 在前 new 在后（实证事实，解析须按此序，背景见下方「陷阱」）；numstat 重命名的路径字段为空、后跟 old/new 两个 NUL 字段。状态折并：T→modified、C→renamed。
- client 侧展开或悬停时按需拉取并缓存：`requested` ref 防缓存写入重触发；失败不驻留缓存，重开即重试；换仓以 `repoEpoch` 作废在途结果并清空缓存。
- 传出 / 传入（`readSyncChanges`）：`rev-parse` 本地 HEAD 与上游、`merge-base` 取合并基，各自相对合并基 `diff`；路由 `POST /plugins/dsh-git/sync` `{ repo, direction, upstream }`；只在对应节点展开时读取，同一方向只读一次（失败可重试）。

## 工作区状态链路（src/log.ts 的 readWorkingTree）

- 只读命令 `git status --porcelain=v2 -z --branch --untracked-files=all`，与提交图链路同一套 execFile 约束；`GIT_OPTIONAL_LOCKS=0` 让 status 不刷新索引。
- `parseStatus`：`# ` 头行给 `branch.upstream` 与 `branch.ab`（`+ahead -behind`）；`1` 普通变更（X 暂存列、Y 工作树列）、`2` 重命名 / 复制（`-z` 下路径字段之后紧跟独立 NUL 单元的旧路径）、`u` 未合并、`?` 未跟踪。XY 固定占记录第 3–4 字符按位置取，不按空格切整条记录；`.` / 空格为该列无变更，`T` 并入 `M`。
- wire（`GitWorkingTree`）：`upstream?` / `ahead?` / `behind?`（无上游或缺省）与 `files[]`（`path`、`oldPath?`、`staged` / `unstaged` 两列字母或 null、`untracked`）。当前分支不在这里——引用选择器的锚点取扫描信息的 `.git/HEAD` 静态读取（见 docs/discovery.md）。
- 路由 `POST /plugins/dsh-git/status` `{ repo }`，目录参数 `stat` 预检同其余路由；client 侧 `readWorkingTree(repo, signal)`，与提交图同节奏拉取（挂载 / 自动刷新 / 切仓 / 写操作后），失败只行内提示、不影响提交图。

## 写操作链路（src/actions.ts）

- 路由 `POST /plugins/dsh-git/action` `{ repo, action }`：`checkoutDetached(hash)` → `git checkout --detach`；`checkoutRef(ref)` → 本地分支 `git checkout <name>`、远端 / 标签 `git checkout --detach <完整 refname>`；`createBranch(name, hash)` → `git checkout -q -b <name> --no-track <hash>`（创建并切换，VS Code 同款）；`createTag(name, hash)` → `git tag`；`cherryPick(hash)` → `git cherry-pick`；`deleteRef(ref, force)` → 本地分支 `branch -d|-D`、远端跟踪 `branch -dr`、标签 `tag -d`。
- 路由层校验形状（哈希 4–40 位十六进制、引用键三种命名空间、名称非空不以 `-` 开头、`force` 必须是布尔）；名称的引用规则交给 `git check-ref-format`（权威规则，不另造正则），不合规则抛 `InvalidRefNameError` → 400 带 git 的 stderr；其余 git 失败 500 带 stderr 首行。
- client 侧：创建 / 删除经弹窗，失败原因行内显示（弹窗保持打开可重试）；其余动作直接执行，失败经通知通道反馈；成功 / 失败文案由提交图按动作组织，经 `notices.emit` 交常驻显示点播成横幅；`runAction` 成功后 `refresh()` 重读三条链路（HEAD / 分支 / 工作区都可能变）。

## 泳道布局与行几何（graph.ts）

- `layoutSwimlanes`（VS Code 同款）单遍扫描拓扑序（子先于父）的提交：每行持有输入 / 输出泳道 `{ id, color }`——当前提交所在的输入泳道替换成它的第一父提交（泳道沿用原色；上游分支头所在的提交把泳道换成 `remote` 色；根提交无父，泳道终止），其余输入泳道原样穿过，其他父提交追加为新泳道（父提交是上游头用 `remote` 色，否则 4 色调色板按序轮转）。HEAD 不换色，只标行种类 `head`（节点靠外环区分）。节点的泳道序号 = 它在输入里的序号（找不到即追加在末尾）。
- 虚拟节点：工作区 / 传出去插在 HEAD 行上方——把 HEAD 泳道追加给 HEAD 行（HEAD 行自己的泳道若已在输入里，追加的泳道以圆弧并入提交点），传出节点只在 `ahead > 0` 且开关开时出现；传入节点插在上游头所在行上方——上游头的泳道有来源行时来源行的输出改指向传入节点，上游头自己开的泳道则节点从零起线并把泳道追加给该行，合并提交以次父新建的泳道不插节点（VS Code 同款）。传入只在 `behind > 0` 且上游头在已加载提交里时出现。
- `describeRow(row, expanded)`：穿越线 `M x 0 V ROW_HEIGHT` 直线；本提交泳道的上半段接提交点、下半段交给父提交（展开的节点下半段 3px 粗，指示泳道穿过子行）；次父连线从该泳道左缘水平伸到提交点、再以 1/4 椭圆弧落到泳道中心的行底；重复出现的本提交泳道以圆弧并入；换道的穿越线画圆角折线（`V MID-圆角 A 圆角 圆角 … H … A … V ROW_HEIGHT`）。节点三种形：提交 r5 实心点；HEAD 实心点 + r7 细环、合并提交 r3.5 实心点 + r6.5 细环；工作区 / 传出 / 传入是 r5.5 空心环（后两者虚线描边 `VIRTUAL_DASH`）。环形节点是不透明底色盘 + 描边环两枚圆：底色盘（`.dotBackground`）恒为面板底色、盖住穿过节点的线，不随行高亮变体走——悬停 / 展开的高亮色是半透明色，底色盘跟着变会让线从环里透出来（实际发生过）；描边环的 fill（`.dotTint`）平时透明，悬停 / 展开时填行高亮色，叠在底色盘上与行底色合成一致。节点取接入它那一段的颜色——传入节点因此是 remote 色，而非下方交给上游头的调色板色。
- 提交行行高固定 26（`ROW_HEIGHT`，经 CSS 变量 `--dsh-git-row-height` 落到列表上）；子行行高 22（`DETAIL_ROW_HEIGHT`，经 `--dsh-git-detail-row-height` 落到列表上，`describePlaceholder` 的竖线按此高度生成并逐子行衔接）。泳道间距 14、提交点半径 5、线宽 1.5、圆角 6——行不可被内容撑高，图区宽度 `LANE_PITCH × (泳道数 + 1)` 逐行不同，主题起点随之右移，不做列对齐。
- `describePlaceholder(lanes, laneIndex)`：子行左侧的泳道竖线，节点所在泳道加粗。
- 筛选后的结果重算泳道（VS Code 同款）；提交图没有日期分组（用户定）。

## 提交行与子行

- 节点行（`.node`，`data-kind` / `data-hash`）：`[泳道 SVG][主题占满剩余宽度][右侧元信息组：作者名 ≤100px 省略 + 引用徽标]`，面板放不下时元信息组先于主题让位、组内作者先于徽标让位；行高亮以负外边距贴满面板内容区并带 6px 圆角；HEAD 行主题加粗；虚拟行的主题是「工作区 / 传出更改 / 传入更改」，meta 是文件数 / 冲突 / 领先落后 / 上游或提交数。没有时间列、哈希列与类型徽标（都在悬停卡片）。行悬停 / 展开时节点圆整体放大 1.2（`.dot`：底色盘、描边环、实心点同心缩放，120ms 过渡）；工作区 / 传出 / 传入的细空心环另在环内填 22% 泳道色淡底。
- 引用徽标（`groupBadges`，VS Code 同款）：引用按 HEAD 分支 → 上游分支 → 其余排序，第一个着色引用出完整徽标（图标 + 名字），其余按色调 + 图标分组为「计数 + 图标」徽标；无色调引用只在「全部」模式显示。完整徽标对应唯一引用，右键出引用菜单。
- 点击整行切换展开（`role=button`、Enter / Space），可同时展开多行；工作区节点要有变更才可展开，传出 / 传入要有对应计数；干净时不可点、不扮成按钮。提交行左键按下即预取文件清单（按下到松开的时间够本机 git 读完，松开后展开不重复请求）；展开后数据未到时行先高亮，「读取中」说明行延迟 200ms 才出现（`LoadingLine`），读到即换成文件行——几十毫秒的本地读取看不到中间态。
- 子行（`.change`，`data-detail`）：行高 22、字号 13（与节点主题同档）、横向 gap 4；泳道占位贴行左缘，内容缩进到节点图宽，平铺再加一级 `TREE_INDENT`（10px），树状每级目录缩进 10px；平铺一行一个文件、完整路径（目录淡色、重命名 `旧 → 新`），树状目录行是可折叠按钮（官方 chevron + `FileTypeIcon kind="folder"`），默认全展开；文件行 = 官方 `FileTypeIcon` + 状态字母（提交一个字母 / 工作区两列 `XY`）+ 文件名 + 行尾两个动作按钮（`IconInspectOutlineRegular` 打开工作区文件、`IconFilesDiffOutlineRegular` 查看差异，均有 `Tooltip` 与 `aria-label`），增删行数移到文件行悬停（官方 `Tooltip`，portal；二进制给说明）。读取中 / 失败 / 无变更是不带动作按钮的说明行。
- 文件动作：打开文件用 `resolveWorkspacePath(repo, path)` + `fileAddressFor(sessionId, cwd, absolute)` 得到 `dsh-resource://file/...`，交 `ctx.sidebarRight.openResource` 落内置文档预览（工作区文件侧栏）；查看差异把 `{ repo, path, oldPath?, source }` JSON 编码进 `dsh-resource://git-diff/...`，同一请求同一地址，重复点击只定位已有标签。`git-diff` 标签类型在 `client.tsx` 注册（permission/placement 无关），正文从地址解析请求，经 `readFileDiff` 读取并渲染 `DiffBlock`；加载失败可重试，二进制 / 过大 / 内容相同各有说明。
- 差异接口 `POST /plugins/dsh-git/diff` `{ repo, path, oldPath?, source }`：`source.kind='working'` 比较 `HEAD` 与当前工作区文件（未跟踪 / 无 HEAD 时旧侧为空，删除时新侧为空）；`source.kind='commit'` 新侧为 `hash`，`base` 缺省取第一父提交（根提交旧侧为空），给了 `base` 则用该提交。旧侧按 `oldPath ?? path`、新侧按 `path` 读取；一侧超过 512 KiB 返回 `{ kind: 'too-large' }`，前 8000 字节含 NUL 返回 `{ kind: 'binary' }`，否则 `{ kind: 'text', oldText, newText }`（不存在的侧为 `null`）。读取经 `git cat-file -s/-p`；工作区文件经 Node 文件系统读取。
- 排序只用 `compareFilePaths`（VS Code 资源管理器同款：逐段、大小写不敏感、数字感知、每级目录在文件之前），平铺与树状共用。
- 行内文本不可选（`user-select: none`）；行底色只覆盖本行（`.node::before`，悬停 `--dsw-alias-interactive-bg-hover`、展开 `--dsw-alias-interactive-bg-active`，规则排在 `:hover` 之后）；子行无底色。

## 右键菜单与弹窗

- 官方 `Menu`（`contextual` + `anchorPoint` + `portal`，锚点是零尺寸 span）按指针坐标弹出。提交菜单：检出（分离 HEAD）/ 创建分支… / 创建标签… / 摘取提交 / 复制提交号 / 复制提交信息；引用菜单：检出 / 删除分支 / 删除远端跟踪分支 / 删除标签（danger）。
- 复制走官方 `writeClipboard`；创建弹窗（官方 `Modal` + `Input`）名称必填、Enter 提交，服务端拒绝的原因行内显示（`aria-invalid` + `role=alert`），成功后关闭并通知；删除确认（`tone="warning"`）本地分支可勾选「强制删除」，失败原因行内显示。
- 打开菜单即取消悬停卡片。

## 悬停提交卡片

- 只有提交行驻留弹出（虚拟行不驻留）；延时默认 500ms，0–5000ms 可编辑，入口在插件详情页。
- 卡片紧贴行缘显示在行之外（行高固定，行缘即整行）；纵向——默认顶缘贴行底，下方放不下翻到行上方，上下都放不下贴视口收拢；横向对齐指针 x——右侧放得下卡片左缘对齐指针，放不下右缘对齐，两侧都放不下贴视口左缘收拢。
- 内容顺序对齐 VS Code：引用药丸（每个引用图标 + 名字，HEAD 着色）→ 头像 + 作者 + 相对时间（绝对时间）→ 主题 → 正文（`pre-line`）→ 分隔线 → 变更统计（`log.summary`，行数由缓存清单累加、二进制不计）与「复制提交号」按钮（官方 `useClipboardCopy`，成功短暂显示「已复制」）。
- 行 `onMouseMove` 持续跟踪指针 x 与行缘，弹出前移动即更新锚点；驻留进行中的移动只跟踪锚点、不重置计时；离开立即隐藏：行与卡片的 `onMouseLeave` 以 `relatedTarget` 判向——落在 `[data-hover-card]` 或落在本行 `[data-hash=…]` 时不隐藏，其余去向立即 `cancelHover`；卡片只属于一次驻留；滚动列表即隐藏。
- `position: fixed` + `createPortal` 挂 `document.body`；自身 z-index 50（层表见 `CommitGraph.module.css` 的 `.card` 注释）；无 DOM 环境降级原位渲染。渲染后 layout effect 量实测尺寸，经 `placeCard` 定位，绘制前完成无闪动。可移入交互：`pointer-events: auto` + `user-select: text`。

## 配置面板（插件详情页）

- 入口在插件详情页——设置 → 插件 → 点开「Git 仓库」卡片后的页面：`plugins.bundle.config` 槽位 keyed 包名，`ConfigSection` 面板整体无头部。
- **显示位置**（两行官方 `Switch`，即时生效）：「右侧栏标签」「会话视图标签」，两处至少保留一处：仅剩一处的开关 `disabled` 并以 `title` 给原因。值存 `client/placement.ts`。
- **文件清单**（`MenuSelect`，即时生效）：「平铺」（默认）/「树状」，值存 `client/fileLayout.ts`。
- **引用徽标**（`MenuSelect`）、**传出节点 / 传入节点**（`Switch`）、**每页提交数**（`MenuSelect`，档位 50 / 100 / 200 / 500）即时生效，值存 `client/graphSettings.ts` 模块级 store：localStorage `dsh-git.graph` 持久化 JSON、读写 try/catch 容忍存储不可用；坏数据逐字段回落默认（仅着色 / 开 / 开 / 50）。
- **悬停弹出延时**：值存 `client/hoverDelay.ts`；字段用官方 `SettingsValueField`（草稿与默认不同时「已覆盖」徽标 + 「恢复默认」），保存是唯一写入点。
- 提交图偏好与悬停延时经 `useSyncExternalStore` 同步到可同时挂载的面板。

## 陷阱

- `git log` 的 `--grep` 与 `--author` 同时给是「同时满足」而非「任一满足」（git 2.56 实证）——「信息或作者」必须两路各查一次按哈希合并；`--fixed-strings` 避免用户的正则元字符让 git 报错。
- `git show -z` 的重命名记录两个字段 **old 在前 new 在后**——mock 替身测不出字段序，只有 spawn 真 git 才暴露；解析按实证顺序，不按直觉。
- numstat 对重命名的路径字段为空，后跟 old / new 两个 NUL 字段；二进制行数是 `-`（置 undefined）。
- 这类事实必须靠 spawn 真 git 的集成测试实证（`test/integration/log.test.ts`、`status.test.ts`、`actions.test.ts`），mock 替身只会退化成「测我们对外部工具的假设」——单测 / 集成的划分标准见根 docs/testing.md。
- cherry-pick 一个空提交会被 git 拒绝（需 `--allow-empty`），集成测试的摘取场景要带真实改动；由插件进程 spawn 的 git 拿不到测试进程 env 里的作者变量，集成测试用仓库级 `user.name` / `user.email`。
- `git symbolic-ref -q HEAD` 在分离 HEAD 时以非零退出——判断分离态用 `rev-parse --abbrev-ref HEAD`（输出 `HEAD`）。
- `git status --porcelain=v2` 实证：`-z` 下头行与条目都以 NUL 终止；列字母用 `.` 表示未修改；`2` 重命名记录的旧路径是独立 NUL 单元；解析器按位置取 XY，不按空格切整条记录。
- refs 分类不可解析 `%D` 装饰串：本地分支可含 `/`，装饰串无法与远端区分——必须走 for-each-ref 的命名空间前缀（`REF_NAMESPACES`）。
- 官方图标集没有标签 / 云（远端）图形，`artwork.tsx` 自绘；单测里自绘 SVG 会混进 `findByType('svg')`，按尺寸 props 找泳道 SVG。
- 行底色不可用 `bg-layer-1/2/3`：浅色主题三层同值；展开行底色规则必须排在 `:hover` 之后。
- 悬停卡片 `position: fixed` 只解决**视觉**溢出，**命中与层叠**必须 `createPortal` 挂 `document.body`；不 portal 会被 dock 泳道单元的 z-10 层叠上下文封顶、被侧栏左缘隐形拖拽把手（z-11）截走命中（实际发生过）。
- Toast 一律经常驻显示点：`notices.emit` 是方法，传给子组件要包一层箭头函数（丢失 `this` 后 `listeners` 为 undefined）；`shell.overlay` 槽位契约来自 `@deepseek-ai/dsh-client-ui-layout`（devDependency，type-only 导入），离线安装时该包的 registry 元数据可能过期，用 `--prefer-offline`。
- 不得重新引入（用户已确认放弃的方案）：提交行划选复制与选区判定 / 按下-松开位移仲裁；悬停卡片借道宽限、轨迹 / 几何仲裁、隐藏宽限定时；行内挂原生 `title`；头部延时输入；「显示作者 / 时间」勾选；行内时间列 / 哈希列 / 类型徽标（已对齐 VS Code 进悬停卡片）；按实测宽度对齐的作者列（作者名靠右与徽标同组，不做列）；行内展开详情区（已是树形子行）；JS 实测文本列宽（行高与图宽固定后不再需要）。

## 取舍（用户已确认）

- 提交图整体对齐 VS Code：输入 / 输出泳道模型、圆弧折线、固定行高、徽标规则、分页（每页 50、滚到底加载）、传入 / 传出虚拟节点、右键菜单与悬停卡片内容；行内展开是 VS Code 的树形子行。
- 视觉密度按 DSH 面板放宽而不照搬 VS Code：提交行 26 / 子行 22、泳道间距 14 / 线宽 1.5、节点放大；子行字号 13、gap 4、每级缩进 10，避免文件清单显得稀疏；泳道色与状态字母一律取宿主语义色变量（浅色 500 档、深色 400 档），不再硬编码 GitHub 调色板；HEAD 不换色，靠外环区分。
- 工作区节点保留（VS Code 没有对应物，它的「更改」区我们没有）：空心环实线描边（与传出 / 传入的虚线环区分），展开同为子行，干净时常驻一行说明。
- 写操作一并实现（检出 / 建分支 / 建标签 / 摘取 / 删除引用），打破早先「全部只读」的边界；不含提交、推送、拉取、合并。文件行提供两个动作：在侧边栏打开工作区文件、在右侧栏独立「文件差异」标签用官方 `DiffBlock` 查看单文件统一 diff；不嵌入内置「工作区文件」标签，也不做多文件 diff 视图（用户确认：两个图标，官方 DiffBlock 呈现在右侧栏差异标签）。
- 增删行数与比例条从文件行移到悬停（VS Code 子行只显示图标、状态字母、文件名与目录）。
- 搜索与引用筛选走服务端（git 参数），分页后客户端筛选只见已加载页；搜索覆盖提交信息与作者（VS Code 同款），不再匹配哈希。
- 不引入虚拟列表：行高固定、单页 50、累计上限受单次请求 1000 约束，直接渲染足够。
- 提交信息在卡片里按纯文本显示（VS Code 渲染 Markdown），可作后续。
- 悬停卡片对照 GitHub hovercard：紧凑行悬停弹出，延时默认 500ms、0–5000ms 可编辑；离开语义：立即隐藏、无宽限定时，卡片只属于一次驻留。
- 配置面板布局对齐官方插件配置页：延时字段走官方 `SettingsValueField`、「已覆盖」徽标 + 「恢复默认」、保存是唯一写入点；显示位置 / 文件清单 / 提交图偏好是偏好而非文档字段，走官方 `Switch` / `MenuSelect` 即时生效。
