# docs/spec.md — 行为规格

本文件承载 dsh-atlassian 的功能与行为规格：插件定位、强制约定、结构导览、站点与凭据模型、工具 / 命令 / 卡片语义、生效链路。陷阱与防错见 [traps.md](traps.md)，人拍板的取舍见 [decisions.md](decisions.md)，测试覆盖见 [tests.md](tests.md)。

## 插件定位

- Atlassian 集成插件：host half 直连 Jira / Confluence REST（Cloud + Server/DC 双形态），注册读取工具、受控 Jira 写工具与 `/jira`、`/conf` 命令；client half 在插件详情页提供站点配置面板与 `tool.call.toolview` 工具卡片。
- 当前 P0 范围含 Jira 评论、流转、字段更新、通用 Jira / Confluence REST 入口与读侧字段补齐；建单、工时、搜索分页、Confluence 类型化写/附件、issue link、watcher、agile sprint 是后续里程碑，未实现。
- 面向用户的功能介绍与安装说明见 [README.md](../README.md)。

## 强制约定

- 命令 handler 禁止网络调用——它是人类直达通道，不是模型代理。
- 新增工具必须同步定义 output schema、render、presentationMeta 与卡片（kind 判别 + client 守卫），四件套缺一卡片就静默回落通用卡。

## 结构导览

- `src/index.ts`：apply 装配。`inject: ['credentials', 'tools', 'agents', 'commands', 'webServer', 'configEditor']`（六项都是核心依赖，缺席即整行不激活）；先 `sites.refresh()` 建快照，再经 `AgentToolRegistry` 注册逐 Agent 门控工具、命令与六条面板路由（sites / cwd 桥 / save / delete / clear-token / test，写操作响应即最新视图，客户端不二次拉取；sites GET 的 `?cwd=` 与 cwd POST 桥都是工作区关联的 cwd 来源，dsh-mcp 同模式）；面板路由请求校验统一走 `@dsh-plugins/shared/http`（见仓库根 [docs/architecture.md](../../../docs/architecture.md)）。
- `src/shared.ts`：双端 wire 类型与常量（路由路径）；`SiteDraft` 按 kind 分形的字段与 `ProductSite` 归一连接视图（`jiraProductOf` / `confluenceProductOf`）的语义见下方「站点与凭据模型」。
- `src/sites.ts`：站点注册表——站点元数据现读本插件行 config、token 现解析自 `ctx.credentials`、`normalizeSites` 降级非法行、`chooseSite` / `requireSite` 选站，语义见下方「站点与凭据模型」。
- `src/rest.ts`：两个 client 共用的 REST 封装——入参是 `ProductSite`（base = `url`）、认证头（cloud Basic / server Bearer）、30s 软超时（调用方取消原样抛 AbortError，宿主管道按其落 ABORTED 结果）、HTTP 状态 → 面向模型的明确失败（401/403 凭据、404 未找到、429 速率受限，detail 汇总 `message` / `errorMessages`，并原文透出 Jira 字段级 `errors`）；204/空响应返回 undefined；新增 PUT 与通用 `request`（method/path/body，读取上限 32 KiB）；`getBinary` 供附件内容下载（content 是绝对 URL，认证头同样附带）。
- `src/jira.ts` / `src/confluence.ts`：产品 client，入参 `ProductSite`（地址已按 kind 归一：cloud 两产品同为 atlassianUrl，server 分别为 jiraUrl / confluenceUrl）；cloud 与 server 的端点差异收在各自文件顶部（Jira：cloud POST `/rest/api/3/search/jql`、server GET `/rest/api/2/search`；Confluence：统一 v1，仅 cloud 带 `/wiki` 前缀）；`fetchImpl` 参数可注入供单测替换。
- `src/markup.ts`：正文转换层——ADF → markdown（块级遍历，未知节点回退文本提取）、storage XHTML → markdown（顺序替换 + CDATA 解包 + 嵌套列表摊平，复杂宏降级）、Jira wiki markup → markdown（轻转换）、字符级截断。
- `src/markdown.ts`：写方向的轻量 Markdown → ADF / wiki markup（常用标题、列表、引用、代码块与行内标记；未识别语法按文本发送，未闭合代码块显式报错）。
- `src/write-safety.ts`：`allowWrites` 判定、REST path 同源与 base path 归一化、请求体上限、宿主审批判定（按会话 `approval` 策略决定是否为人审返回 `ask`；`tools/pre-execute` 接线在 `src/index.ts`）。
- `src/tools.ts`：原有五个只读工具 + `jira_get_transitions` + `jira_get_versions`。output schema 用宿主统一 DSL；产物经一次 JSON 往返剔除 undefined（lossless JSON 要求）；`presentationMeta` 投影卡片事实（kind 判别：jira-issue / jira-attachment / jira-search / confluence-search / confluence-page / jira-transitions / jira-versions / atlassian-action），持久化在 tool/result 上供卡片回放读取。检索 meta 带 `jql` / `cql`；附件 meta 带 `path` / `size` / `mimeType`；流转与版本列表 meta 带结构化条目。
- `src/write-tools.ts`：`jira_request` / `confluence_request`、`jira_add_comment`、`jira_transition_issue`、`jira_update_issue` 的 schema 与写后快照；`presentationMeta` 以 `action` 判别 5 个写入口，只描述执行后事实：REST 带 `request` / `httpStatus` / `response`（或 `responseText`）与截断标记，类型化写带 `issue` 快照 / `verificationError`（更新带 `fieldNames`，评论带 `comment`），不存预拼的标题或事实文案，也没有预览/摘要字段。保留 `state: "done"` 供尚未刷新的旧客户端解析卡片，新版客户端忽略该值。
- `src/attachments.ts`：附件本地缓存层——落 `dshCachePath('dsh-atlassian', 'attachments')`（官方 cache 语义：派生数据、可重下、可手删）；`sanitizeFilename` 替换路径分隔符与控制字符防目录穿越；缓存文件名带附件 id 前缀保证唯一（同 id 覆盖即刷新）；tmp + rename 原子落盘；`buildTools(deps, options)` 的 `options.attachmentsRoot` 供测试注入临时目录。
- `src/commands.ts`：命令语法与装配——`parseJiraLine`（首段匹配工单号形态 → issue，否则整行 free）、`parseConfLine`；命令不带站点参数，站点由配置自动关联（见下方「站点与凭据模型」）；steer 文本模板面向模型（约定工具用法 + 多文档读取要求 + 引用清单格式）；handler 校验失败返回 error 文本，成功 `agent.steer(createUserMessage(...))` 后返回 success 摘要。
- `src/client.tsx`：client apply——plugins.bundle.config（keyed 包名，自家插件详情页配置分区）+ 12 个 wire 名各自的 `tool.call.toolview` keyed 注册（检索、实体、列表专属视图；5 个写入口共用 `ActionCard` 行壳，按 action 区分图标/标题/展开内容）；`inject` 声明含 `sessions`，订阅官方 `sessions.list` 快照，把主视图会话 cwd（`retainedBy.mainView > 0`）经 `/dsh-atlassian/cwd` 上报 host 并同步进 store（工作区关联事实源；上报失败静默，list 请求携带 cwd 兜底，dsh-mcp 同模式）。
- `src/client/locales.ts`：本插件词典，命名空间 `dsh-atlassian`；词典组织与注册机制见仓库根 [docs/i18n.md](../../../docs/i18n.md)。
- `src/client/api.ts`：bridge client，自定义头 `x-dsh-atlassian`（子协议头惯例见仓库根 [docs/architecture.md](../../../docs/architecture.md)）。
- `src/client/store.ts`：useSyncExternalStore 三件套；store 只持事实，一次性操作反馈经 `notices`（NoticeRelay）通道送壳层常驻显示点显示——通知机制见仓库根 [docs/panel.md](../../../docs/panel.md)。
- `src/client/SitesSection.tsx`：站点卡片 + 行内表单 + 测试结果 + ConfirmDialog。
- `src/client/tool-cards.tsx`：原生行壳 `CardShell`（宿主 `DisclosureRow` + `TextShimmer` 自动扫光 + 状态 `Tag` + 外链图标 + 展开后 `InspectButton`）与按 kind / action 分发的结构化展开视图（`MarkdownText`、检索/流转/版本列表、HTTP 响应、工单快照、核对失败告警）；meta 缺失或旧记录回落工具原文，语义见下方「卡片语义」；locale seat 注入见仓库根 [docs/i18n.md](../../../docs/i18n.md)。

## 站点与凭据模型

- 两种形态字段严格分开（`SiteDraft` 按 kind 分形），校验拒绝交叉字段：Cloud 用 `atlassianUrl` / `atlassianTokenRef`，两产品共用一份地址与一份 token，不借用任何 Jira 字段命名；Server / DC 的 Jira 与 Confluence 是两个独立应用，`jiraUrl` + `confluenceUrl` / `jiraTokenRef` + `confluenceTokenRef` 各自独立，server 缺 confluenceUrl 即非法（cloud 带 server 字段、server 带 cloud 字段均直接拒绝）。
- 每行站点可声明项目 / 空间键（`projects`）与关联工作区（`workspaces`，目录绝对路径），多站点时据此自动选站。
- 每行站点可显式开启 `allowWrites`（缺省关闭）；关闭时所有写入口在发送前拒绝，只读工具不受影响。
- 站点元数据存本插件行 config（用户可在 cordis.patch.yml 手工维护）：`configEditor.configuration()` 现读，profile 覆盖非空以覆盖为准（与官方卡片同口径）；写入走 `ctx.configEditor.edit`，文件锁 / schema 路径 / 原子写官方保障。
- token 存宿主凭据库（`ctx.credentials`），配置文件只携带引用名、不落配置文件、面板不回显：`resolve` 每次操作现解析，`describe` 只报 configured / source，可一键清除；引用名缺省派生 Cloud `ATLASSIAN_<站点名>_TOKEN`、Server `ATLASSIAN_<站点名>_JIRA_TOKEN` / `ATLASSIAN_<站点名>_CONFLUENCE_TOKEN`，同名环境变量兜底，存储值优先（`unset` 后兜底重新生效）。
- 每行站点可单独「测试连接」：Jira / Confluence 各自用各自凭据探测一次轻量端点。
- 选站顺序（`chooseSite`，显式 `site` 参数优先）：当前工作区（`workspaces` 目录唯一命中主视图 cwd）→ hint（工单号 / JQL / CQL）按 `projects` 键词边界唯一命中（`\bABC\b`，大小写不敏感）→ 标记默认的站点 → 全表仅一个站点 → 报错并列出可选站点名（歧义不猜，见 [decisions.md](decisions.md)）。
- cwd 由 client 上报、`setWorkspaceCwd` 存档（Windows 比较忽略大小写，其余平台保留）；宿主刚启动、客户端未连时 cwd 未定，工作区匹配自动跳过，回落项目键 / 默认站点。
- `normalizeSites` 把非法行降级为 problems 不炸整表；`requireSite` 现读后委托 `chooseSite`。

## 工具语义

- `jira_search`：JQL 检索，返回 key、标题、类型、状态、负责人、报告人、更新时间与浏览器链接；`fields` 数组可追加最多 50 个 Jira 字段 id，返回在各 issue 的 `fields` 映射里（原始值过长时明确压缩）。
- `jira_get_issue`：读单条工单，描述 markdown 化（Cloud ADF / Server wiki markup），可带最近评论（站点 `commentExcludeAuthors` + 工具 `excludeAuthors` 合并，displayName 大小写不敏感子串，过滤数进产物 `commentsFiltered`），并附附件清单（id / 文件名 / 大小 / MIME）。补带 `resolution`、`fixVersions`、`versions`、`priority`、`parent`、`subtasks`、`issuelinks` 与 `assigneeId` / `reporterId`（Cloud 取 accountId、Server 取 name）；`fields` 可追加任意原始字段。
- `jira_get_attachment`：按 id 下载工单附件到本地缓存目录，返回文件路径——截图类附件模型可直接用 read_image 打开查看；单文件上限 20MB，超限显式拒绝且不拉内容。
- `jira_get_transitions`：`GET issue/{key}/transitions?expand=transitions.fields`，返回 id、名称、目标状态、`hasFieldScreen` 与 `screenFields`。这些字段只作提示：即使为空或缺少某字段，也不得据此阻止 `jira_transition_issue` 传 `fields`。
- `jira_get_versions`：`GET project/{key}/versions`，返回 id、name、released、releaseDate、archived 等，供调用方确定 fixVersions 的合法值。
- `confluence_search`：CQL 检索（知识库搜索），返回页面 id、标题、空间、摘要与链接。
- `confluence_get_page`：读页面正文（storage → markdown），默认截断 12,000 字符，支持 `offset` 续取。
- 未配置任何可用凭据时整组工具不进模型面（不占 system prompt）；返回内容有界（字段裁剪 + 截断标注 + 续取参数），符合宿主 bounded outputs 约定。
- 评论扫描行为：按 `orderBy=-created` 从最新往回逐页扫描（`startAt` 翻页、扫描上限 200 条），排除名单在扫描时过滤——端点为什么只能这样扫见 [traps.md](traps.md)。

### 受控写操作

- `jira_add_comment(key, body, site?)`：`body` 是 Markdown；Cloud 转 ADF，Server / DC 转 wiki markup。单次调用添加评论，返回评论 id 与写后工单快照。
- `jira_transition_issue(key, transition, fields?, site?)`：`transition` 收 id 或名称（同名多解时要求 id）；`fields` 为 Jira 原生字段对象并原样透传。简写归一：resolution / priority 字符串 → `{name}`，fixVersions 字符串数组 → `[{name}]`，assignee / reporter 字符串在 Cloud → `{accountId}`、Server → `{name}`。不读取 `screenFields` 来拦截。单次调用流转，完成后返回流转与工单快照。
- `jira_update_issue(key, fields, site?)`：PUT 只改字段，同样透传字段错误与简写归一；单次调用完成，返回工单快照。
- `jira_request` / `confluence_request(method, path, body?, site?)`：path 以 `/` 开头、相对已配置产品根地址；经 URL 归一化后必须同源且留在 base path 内。GET 只读；非 GET 为写请求，要求 `allowWrites: true`，单次调用直接发送。响应状态 + 文本/JSON，最多 32 KiB，截断有标记。
- 宿主审批：`src/index.ts` 注册 `tools/pre-execute`，经宿主 `approval` 服务读当前会话有效策略（`overrideOf(session) ?? config.policy ?? 'ask'`）：策略为 `ask` 时，对真实写调用（`jira_add_comment` / `jira_transition_issue` / `jira_update_issue` 与非 GET 的 `jira_request` / `confluence_request`）返回 `ask` 弹人工审批；策略为 `never`（完全权限预设）时放行，由站点 `allowWrites` 与工具校验决定是否执行。GET 与只读工具不触发审批。`approval` 服务或调用会话缺失时保持 `ask`，宿主对无法询问的审批保持 fail-closed。
- 写后核对：类型化写工具读回 `summary/status/resolution/fixVersions/assignee/reporter` 等关键字段；读回失败时仍如实标记写已成功并给出 `verificationError`，不得诱使模型重试。
- 已知边界：写请求体上限 64 KiB（超限拒绝）；`fields` 的原始值经 2,000 字符预算压缩并标记；`issuelinks` 最多返回 50 条并附总数。未知字段仍原样发送，由 Jira 裁决。

## 命令语义

- `/jira <工单号> [要做的事]`：引用工单，AI 先查工单再结合上下文概述并确认下一步；带「要做的事」时直接按要求处理。
- `/jira <与 Jira 相关的请求>`：AI 自行构造 JQL 检索、把相关工单读全后回答，末尾附工单清单。
- `/conf <主题或问题>`：知识库问答——AI 用 `confluence_search` 检索、把真正相关的文档逐篇读完后回答，附文档清单。
- 命令不带站点参数：站点一律由配置自动关联（见「站点与凭据模型」）。
- 命令 handler 不做任何网络调用（强制约定见上方「强制约定」，取舍理由见 [decisions.md](decisions.md)）：先读 sites 快照，零凭据直接返回错误提示；校验输入后组织一句提示经 `agent.steer()` 提交，查询与展示全部由模型用工具完成。

## 卡片语义

- 所有卡片共用宿主原生 24px 行壳（无边框、前置 16px 图标、本地化动作标题、灰色摘要、状态 `Tag` 尾注、外链图标独立点击打开新标签页，悬停/聚焦出展开箭头，执行中走 `TextShimmer`，失败态红点 + 错误首行，展开后出 `InspectButton`）。未注册名回落宿主通用卡。
- 检索卡（`jira_search` / `confluence_search`）：标题为本地化动作短语，摘要为 JQL / CQL，尾注为命中数与「已截断」Tag；收起行仍只显示条数与查询——命中条目不逐条进预览行（既有产品决策不变）。展开区逐条列出结果：Jira 为 key · 标题链接 · 类型/状态/负责人；Confluence 为标题链接 · 空间/类型/更新时间 · 摘要片段；截断时显示收窄查询提示。
- 实体卡：`jira_get_issue` 为 `KEY · 标题` + 状态 Tag + 外链图标，展开区 `MarkdownText` 渲染完整正文；`confluence_get_page` 为页面标题 + 空间摘要 + 外链图标，展开区 Markdown 渲染正文与续取提示；`jira_get_attachment` 为文件名 + 站点，展开区给出本地路径（点击走宿主 `openFile`）及大小 / MIME。
- 列表卡：`jira_get_transitions` 标题「可用流转 · KEY」+ `N 项` + 外链图标，展开区逐条 `#id · 名称 → 目标状态` 与屏幕字段芯片（`*` 必填，底部保留「仅作提示」说明）；`jira_get_versions` 标题「项目版本 · PROJECT」+ `N 个版本`，展开区列出名称、已发布/未发布、已归档与发布日期。
- 写回执 / REST 卡（`jira_request`、`confluence_request`、`jira_add_comment`、`jira_transition_issue`、`jira_update_issue`）：动作标题 + 对象 / `METHOD path`，尾注为 HTTP 状态 / 工单状态 Tag /「已执行 · 未核对」Tag；`jira_request` / `confluence_request` 展示 HTTP 状态、内容类型与格式化响应（文本响应原样代码块，截断带提示），三个工单写操作展示评论 / 流转 / 更新字段信息、工单快照与 `verificationError` 告警；工单写操作与工单 / 页面卡的外链图标在新标签页打开原页面。旧版本留下的 `state: "dryRun"` 预览 meta 没有执行事实，回落工具原文展示。
- 进行中（preparing / start）统一为同图标 + 本地化动作标题 + `TextShimmer`，摘要从流式参数读取（key / JQL / CQL / id / project / `METHOD path` / `key → transition`），不再把截断的参数 JSON 当标题。界面固定文案全部经宿主 locale（zh / en）；业务事实来自 payload 的 `presentationMeta`，持久化在 tool/result 上，历史回放可读；旧记录或畸形 meta 回落工具原文展示，不伪造错误状态。

## 生效链路

- 站点写路由 → `configEditor.edit` → Loader 走普通更新路径 → 本插件 fiber 重挂 → 工具 / 命令 / 路由 / 快照整体重建；没有 HMR 依赖，也没有重启需求。
- 工具逐 Agent 门控（`register(tool, { when })` 已移除，改经 `AgentToolRegistry`）：没有任何站点配置好凭据时整组工具不进该 Agent 的模型面；`usableCount` 快照变化经 `syncAll` 重算——apply 与每条面板写路由（save / delete / clear-token）后触发，Agent 创建与预设切换由 provider 自行重算。`allowWrites` 只影响写入口执行，不改变工具可见性。
- 工具与命令每次执行现读站点配置、现解析凭据——轮换 token 即时生效，不做进程内缓存。
