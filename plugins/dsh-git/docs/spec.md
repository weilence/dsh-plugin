# docs/spec.md — 链路分界与实现约束

本文件承载 dsh-git 的定位、数据链路分界与实现约束；仓库发现、提交历史与测试覆盖的细节按文末「文档索引」读 docs/ 其余文件。

## 定位

DSH web 插件：「Git 仓库」页——递归发现会话目录及会话所属工作区已保存环境各目录下的 Git 仓库，并浏览 VS Code 同款的泳道式提交历史（分页、传入 / 传出节点、右键写操作）；文件行可在侧边栏打开工作区文件或查看差异；按配置挂在右侧栏标签、聊天上方的会话视图标签行两处（默认只开会话视图）。

## 数据链路分界

插件的数据分两条链路，这条分界决定每处改动落在哪个文件、能依赖什么：仓库发现（`scan.ts`）**全部读文件、不 spawn git**——不依赖 git 二进制，分支远端读 `.git/HEAD` / `.git/config` 静态内容；提交图、文件变更、工作区状态（`log.ts`）、文件差异（`diff.ts`）与写操作（`actions.ts`）**spawn git**——依赖 PATH 中的 git CLI，命令经 execFile 调用；读命令 `GIT_OPTIONAL_LOCKS=0`、10s 超时，写操作 60s 超时。

## 实现约束

- `relPath` 统一 `/` 分隔：`split(sep).join('/')`，**不可替换字面反斜杠**（POSIX 上它是合法文件名字符）。
- `git show -z` 重命名记录 **old 在前 new 在后**（实证，mock 测不出）；numstat 重命名路径字段为空、后跟 old/new 两个 NUL 字段。
- 提交图对齐 VS Code：提交行行高固定 26、子行（文件清单与说明行）行高 22 且字号 13、泳道间距 14、线宽 1.5（提交图密度按 DSH 面板放宽，不照搬 VS Code 的 22 / 11 / 1；子行取 22 的紧凑行高），每行一段 SVG，行不可被内容撑高；文件变更作为**树形子行**缩进到图宽，泳道几何只在 `graph.ts` 纯函数里生成（`describeRow` / `describePlaceholder`），渲染端不另算坐标。
- 悬停卡片必须 `createPortal` 挂 `document.body`（自身 z-index 50）——不 portal 会被侧栏隐形拖拽把手（z-11）截走命中、整卡收起（实际发生过）。
- 行内不可选、无划选 / 位移仲裁；悬停卡片离开**立即隐藏**，不得引入借道宽限、轨迹 / 几何仲裁、隐藏宽限定时（用户已确认）。只有提交行驻留，虚拟节点与子行不驻留。
- 两处显示位置**至少保留一处**：两处全关让插件没有任何入口——配置面板把仅剩一处的开关禁用并以 `title` 说明原因，store 读到全关的坏数据回落默认。
- 入口注册随 placement store **释放后重建**，不得改成常驻注册 + 正文渲染空壳：标签类型决定 `openTab` 认不认这个 kind，会话视图条目决定标签行有没有这一格。
- 会话视图里的正文根节点按 0.4 的 View 布局契约自行延伸并滚动：`z-index: 1; flex: 1 1 0; min-height: 0; margin-block: 1px calc(-1 * var(--dsh-composer-height, 152px)); overflow: hidden`，不再使用 0.4 已移除的 `data-conversation-composer-overlay` 属性；两处共用的 `.body` 默认回退 `--dsh-composer-height` 为 `0px` 避免右侧栏被负边距裁切，只在 `[data-conversation-content] .body` 内回退 `152px`。`.wrap` 仍以 `[data-conversation-content]` 限定底部预留，避免浮在底部的输入框盖住页脚与最后的提交。`--dsh-composer-height` 仍由宿主发布，升级 DSH 时复核 `ConversationRoot.module.css` 的 View 布局规则。
- 筛选与搜索在 host 侧走 git 参数（`--author` / `--grep` 两路合并、引用给 refname），client 按防抖值查询并从第一页重读；分页 `--skip` 追加、刷新按已加载条数重读（上限单次请求 1000）；筛选后的结果重算泳道布局；提交图没有日期分组（用户定）。
- 扫描范围 = 会话主目录 `SessionSummary.cwd` + 会话所属工作区默认环境（`ctx.workspaces` 的 `list` 与 `environments` 快照）的全部目录；client 把环境目录作为 `roots` 额外字段交给宿主，宿主校验绝对路径、跳过不可用与嵌套目录并按仓库绝对路径去重；响应带 `roots` 与每个仓库的 `scanRoot`，主目录之外的仓库在仓库选项中标出根路径。会话未归属工作区时仅扫描主目录。
- 文件清单的展示方式只由 `fileLayout` store 决定（平铺 / 树状，插件详情页配置）：文件清单是提交、工作区与传出 / 传入节点子行共用的唯一实现（`flattenChanges`），随提交列表一起滚动、不单独内滚。排序只用 `compareFilePaths`（VS Code 资源管理器同款：逐段、大小写不敏感、数字感知、每级目录在文件之前），平铺与树状共用，不沿用 git 的字节序。
- 文件行右侧常驻两个动作按钮：打开工作区文件（`fileAddressFor` 资源地址，落内置文档预览）与查看差异（`dsh-resource://git-diff/...`，落本插件注册的 `git-diff` 右侧栏标签，用官方 `DiffBlock` 显示统一 diff）。差异经 `POST /plugins/dsh-git/diff` 读取：提交相对第一父（根提交为空侧），显式 `base` 相对该基准，工作区相对 HEAD；重命名按旧 / 新路径读两侧。单侧超 512 KiB 返回「过大」，前 8000 字节含 NUL 返回「二进制」，都不携带内容；地址编码请求本身，同一请求重复点击只定位已开标签。差异标签类型独立于「Git 仓库」标签的 placement 注册。
- `parseStatus` 按位置取 XY（记录第 3–4 字符），禁止按空格切整条记录；列字母 `.` / 空格为 null。v2 的事实只信真 git 实证（见 docs/history.md「陷阱」）。
- 行内只有主题、作者名与引用徽标；时间、哈希、正文、统计只在悬停卡片；不引入列对齐（主题起点随该行泳道数右移，VS Code 同款），不做 JS 文本测宽。
- 写操作只覆盖检出 / 创建分支 / 创建标签 / 摘取 / 删除引用：名称经 `git check-ref-format`，破坏性删除走确认（本地分支可勾选强制删除），反馈一律经 `shell.overlay` 常驻显示点的 Toast，成功后重读三条链路。
- 面板没有手动刷新入口，靠窗口焦点 + 30 秒轮询自动重读；重读**必须保留已显示的结果原位替换**，不得先置 loading 再读——否则轮询让整个面板周期性闪「正在扫描 / 正在读取」。只有首次加载与换目标进 loading，判定靠读取状态自带的所属键（扫描带 cwd、提交图 / 工作区带仓库根）。
- 搜索词只以防抖值（`useDebouncedValue`，200ms）参与过滤，输入框本身即时回显；不得改回受控值直接过滤（每敲一字重排一次泳道）。

## 文档索引

- [docs/discovery.md](discovery.md)：仓库发现——判定与扫描、路由 wire 契约、两处显示位置的注册、仓库面板，附陷阱与取舍。
- [docs/history.md](history.md)：提交历史——提交图 / 文件变更 / 工作区状态 / 写操作链路、泳道布局与行几何、提交行与树形子行、虚拟节点、右键菜单与弹窗、悬停卡片、配置面板（显示位置、文件清单、提交图偏好与悬停延时），附陷阱与取舍。
- [docs/tests.md](tests.md)：测试地图——各测试文件覆盖什么、单测 / 集成如何运行。
- [README.md](../README.md)：面向用户的功能、安装与使用。
