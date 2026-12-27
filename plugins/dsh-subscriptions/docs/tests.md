# docs/tests.md——测试地图

本文件承载 dsh-subscriptions 的测试地图：每块测试覆盖什么、如何运行。单测 / 集成的划分规则见[根 docs/testing.md](../../../docs/testing.md)「测试约定」节。

## 运行

- 单测：`pnpm --filter @weilence/dsh-subscriptions test`；本包 `test/` 为扁平单测层，未拆 `test/unit` / `test/integration`。
- 集成测试：本包无集成测试层；全仓集成测试手动执行 `pnpm -r test:integration`（重要改动与发版前应跑一遍）。
- 真实账号验收（单测用假 fetch / 假宿主服务替代，覆盖不到）：各 Provider 的 OAuth 登录、智谱 `/models` 响应形状与 PAT 在配额接口上的接受情况、PAT 签发行为、Copilot `/models` 的响应形状与所需请求头、OpenCode Console 真实登录与 inference/go 对登录态令牌的接受情况、设备令牌与续期响应里的 `org_id`、`/api/orgs` 对旧记录补工作区、`/zen/go/v1/usage` 对 Console 登录态与 `x-opencode-org-id` 的接受及三个窗口语义（含无 Go 订阅工作区的 403）、`/inference/v1/models` 过滤结果对 Go 账号的贴合度（`-free` 模型是否被排除）、合成模型（mai-code-2、glm-5.4 等）的推理档位在真实端点上的接受情况、切换界面语言后模型选择器里的路由名随之更换。

## 夹具

- `test/accounts-harness.ts`：宿主三个服务（credentials / authorization / llm）的内存替身——凭据写入与路由提交都经同一条事件总线发事件，authorization 替身按官方 seam 的语义结算（监听 `credentials/record-updated` 确认提交、`AuthorizationDeclinedError` → `cancelled`、信号撤回 → `cancelled`），llm 替身按官方 `registerAdapter` 的规则校验路由键（全有或全无）并在注册那一刻读 `providerInfo`；另含假 pi-ai Provider / 模型 / OAuth 方法与 `createRuntime`（注入真实的 pi-ai `createModels` 与官方 `PiAiAdapter`，可注入 models.dev 目录读取器、镜像错误、起始界面语言与假 fetch）。
- `test/i18n.ts` 的 `makeT`：单测取词（含 common 词条快照）——机制见[根 docs/i18n.md](../../../docs/i18n.md)「多语言约定」节。

## 覆盖（块 → 测试文件）

- 隐藏模型：`test/hidden-models.test.ts`（缺省为空、修订号、串行写入、重新打开同一张表可见、关闭 domain）；`test/accounts-runtime.test.ts`（`listModels` 过滤而 `resolveModel` 仍解析、按账号独立、未知 / 重复 id / 旧修订号 / 未知账号的拒绝、`llm/models-updated`、清单移除模型后清理失效偏好且恢复后默认可见、降级兜底清单不清理且目录只下发有效隐藏项、写入只接受当前清单 id）；`test/accounts-host.test.ts`（HTTP 完整集合写入、旧修订号 409、未知账号 404、形状 400）；`test/accounts-store.test.ts`（提交完整集合与修订号、`hiddenBusy`、失败保留错误下一次清除）；`test/accounts-panel.test.tsx`（隐藏 / 取消隐藏、已隐藏标签、隐藏计数、全部显示）。
- 智谱登录与 PAT：`test/zcode-login.test.ts`（init / 轮询 / 超时 / 各类失败的协议细节，注入时钟与 sleep）、`test/project-token.test.ts`（定位项目 / 复用与创建 Key / 签发 PAT / 错误映射，假 fetch）；OpenCode 登录与续期：`test/opencode-login.test.ts`（device code 初始化与同源校验 / 轮询与 slow_down / 各类失败的协议细节 / 身份获取 / 设备令牌与续期的 `org_id` 保存 / `consoleOrgIDs` 的工作区列表与失败分类 / refresh 换新与 invalid_grant，假 fetch 与注入时钟）。
- 账号基础：`test/accounts-basics.test.ts`——路由键（键后缀、自动编号、路由名拼装）、Provider 界面语言名（语言标签归并、智谱国内 / 国际两个品牌）、信封解析与 pi-ai 凭据存储适配（含 `jsonImage` 取像与关闭的 auth context）、登录中继（通知 / 问题 / 应答 / 拒绝 / 撤回 / 结算）、清单来源（Provider → models.dev 目录映射、只留文本输出的非 deprecated 对话模型、模型信息 / 协议族 / 端点 / 档位取 models.dev（npm 映射协议族、api 端点与 anthropic `/v1` 归一、Provider 级默认与模型级覆写合并、协议族与 pi-ai 不符时选同族模板、未知 npm 沿用模板协议族）、pi-ai 模板只提供协议实现与兜底、模型列表接口请求与解析）。
- 安装 ID：`test/device-id.test.ts`（首次生成后持久化、并发与重启复用、无效 UUID 拒绝而不静默换新、写入失败可重试）。
- models.dev 解析：`test/catalog-parse.test.ts`——线上形状 → 类型字段（类型 / 状态 / 推理选项 / 模态 / 容量）与排序。
- 账号运行时：`test/accounts-runtime.test.ts`——Provider 显式白名单（旧 Codex、Meta、Radius 不收录）、按记录注册路由与显示名（名字表、登录用户名优先 / 键后缀兜底、进行中登录的路由名）、重新登录换账号后换名重注册（仅令牌轮换不重建）、界面语言切换换名重注册、冲突记账与释放后重试、退出释放路由、不变不重建、登录尝试（OAuth 经真实 pi-ai `login` 写信封、问题应答 / 拒绝 / 取消、互斥、路由键避开已有账号与其他适配器占用的键）、OpenAI ChatGPT（OAuth 登录传递持久化安装 UUID 与应用名、非首个账号交给协议层前还原 `model.provider=openai` 与固定端点、目录下发官方用量页 `usagePage` 而 `usage:false`）、OpenCode 账号（设备授权登录写信封与邮箱后缀、临期刷新写回记录并保留 / 更新工作区、`AUTH` 失败强制刷新、刷新被拒按缺凭据处理、用量凭据复用有效令牌与强制刷新、旧记录缺工作区时唯一工作区按 refresh token 记忆、多工作区不猜、`/api/orgs` 失败带原因）、智谱账号（zcode 信封、清单经 models.dev + `/models` 且推理档位抵达宿主选择器、PAT 缓存与重新签发、`AUTH` 失败作废 PAT 经真实 `PiAiAdapter.stream`）、清单分层（接口 id 定成员 / 无接口直接用 models.dev / 目录不可用或为空时 pi-ai 兜底且接口 id 约束内置目录 / 接口失败或对不上回退目录 / Copilot 请求头）与刷新（`reloadListings`、保质期）、pi-ai 事件转写、智谱 web provider（sync 后每个国内账号注册一对、标题带用户名、退出即注销、国际 `zai` 账号不注册、重登换用户名注销重注册、界面语言切换换标题、无 web 服务时对账整体缺席）、默认推理档（zcode 账号 provider 级取全系共同最高档 uniform max / 混合退 high、oauth 账号按各模型最高档改写、不推理模型无默认档）。
- 网页搜索 / 阅读：`test/web-search.test.ts` / `test/web-reader.test.ts`——MCP 结果严格解析（双层 JSON、structuredContent 兜底、URL 规范化与伪造引用拦截、空正文 / 无正文字段 / 超体积 / isError 明确报错）与核心调用（按账号解析凭据作 Bearer、工具发现驼峰 / 蛇形、参数 schema 校验、取消不发起连接、上游失败不回退、瞬时 -500 / 5xx 同一会话重试一次后成功、重试仍失败保留原始错误与错误 id、4xx / 内容安全 1301 不重试、1301 提示改写查询或切换提供方、等待重试期间取消不再请求）；`test/web-retry.test.ts`——瞬时失败分类（MCP -5xx、平台网络错误、5xx 状态、`TypeError`、超时错误码 vs 4xx / 内容过滤 / 解析错误）；`test/web-registry.test.ts`——对账注册（id 内嵌路由键、标题带账号标识、无后缀不带括号）、注销与换名重注册、集合不变不重复注册、调用直通核心、注册失败回滚并记警告后重试。
- 插件装配与 HTTP 面（假 `ctx` / `webServer` + fake req/res 桩走完整请求-响应链路，范本见[根 docs/testing.md](../../../docs/testing.md)「测试约定」节）：`test/accounts-host.test.ts`——Host / 跨站 / 方法守卫、请求形状 400、依赖缺席 503、运行时就绪后的 Provider 目录、语言上报接口（守卫、标签形状 400、运行时未就绪照常记下、就绪后按它取名、语言变化换名）、记录事件触发同步、镜像快照变化触发清单重建、`llm/adapters-updated` 自动重试冲突、登录尝试经 HTTP 驱动、用量接口、停用注销。
- 用量：各 Provider 适配器 `test/usage-zhipu.test.ts`（含传输类失败原样抛出、拿到应答的失败如实上报）、`test/usage-copilot.test.ts`、`test/usage-opencode-go.test.ts`（三窗口与 `status=rate-limited`、百分比钳制、未知重置时间、缺失 / 无效响应、Bearer 与 `x-opencode-org-id`、401 / 403 / 其他状态、传输失败）；账号服务层（分型分派与 OpenCode Go 401 强制续期只重试一次、窗口映射、`not_subscribed` / `workspace_unavailable`、缓存 TTL、并发合并、`invalidate` 代次隔离、传输类失败降级回退最近成功与 30 秒节流）`test/usage-service.test.ts`；展示语义 `test/usage-view.test.tsx`（剩余百分比、最短周期窗口选择、绝对重置时刻、月窗口专名、ChatGPT 官方外链与原因说明、无猜测数字）；胶囊可见性 `test/usage-chip.test.tsx`（OpenCode Go 真实胶囊、ChatGPT 官方入口、两项都没有的 Provider 不显示、目录里找不到 Provider 不显示）。
- client 状态：`test/accounts-store.test.ts`——目录加载与宿主事件订阅、目录不可达、采纳 Host 进行中的登录并轮询到结局（成功 / 失败 / 取消 / 无结局）、通知里的名字取刷新后的目录、退出 / 刷新的 busy 与失败反馈、展示名取 Host 下发的路由名、应答失败。
- 界面语言上报：`test/language.test.ts`——启动即上报、同一语言不重复、并发切换按顺序、失败不记为已上报、连接重建重新上报、停用后不再响应。
- client 视图（`renderToStaticMarkup` + 原语 / 共享套件替身；交互用 `react-test-renderer`）：`test/accounts-panel.test.tsx`——面板各状态与账号行（路由名取 Host 下发：带登录用户名或键后缀，不再单独渲染登录身份；无来源标签、降级警示胶囊）、账号行展开 / 收起与展开状态在目录刷新后保持、登录对话框（zcode 授权卡、浏览器回调长链接只显示主机名且完整值进入 `href` / 复制值、设备码卡、回调地址与授权码输入本地化、等待 / 输入 / 收尾状态、三种问题输入）、添加账号对话框（只选 Provider、不起名，Provider 选项取 Host 下发的名字）、全局面板页（页头标题 / 说明 / 添加入口，运行时不可用时入口禁用）、`activePromptOf` / `selectValueOf`、词典取词。
- mirror（退避 / ETag / 持久化 / `onChange` 触发时机）：`test/mirror.test.ts`。
