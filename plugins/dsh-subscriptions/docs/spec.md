# docs/spec.md——功能与行为规格

本文件承载 dsh-subscriptions 的功能与行为规格：插件定位、实现约束、结构导览、账号模型与凭据契约、HTTP 面与 wire 契约、登录流程、路由注册、模型清单、网页搜索与获取、智谱 PAT 链、用量适配与展示语义，文末「取舍」节记录已拍板的决策与理由。陷阱与防错理由见 [traps.md](traps.md)，测试地图见 [tests.md](tests.md)。

## 定位

- 订阅账号插件（面板 id `dsh-subscriptions`：侧栏 `sidebar.panellist` 入口 + 主区 `main` 全局面板页，标题「订阅账号」；设置页不设入口）：用户在网页登录订阅型 Provider，host half 在运行期把账号注册为 `ctx.llm` 路由（`registerAdapter`），模型清单随之出现在会话的模型选择器；不写任何 `llm-pi-ai` 设置。
- 国内智谱账号（`zai-coding-cn`）另向 `ctx.web` 注册一对网页搜索 / 阅读 provider，成为官方「网页搜索与获取」设置页可点名的后端（见「网页搜索与获取」节）；原 `@weilence/dsh-zhipu-tools` 的能力已并入本插件。
- 登录来源三类：`oauth` = pi-ai 内置 Provider 自带的 OAuth（github-copilot / openai / anthropic / openrouter / kimi-coding / xai）；`zcode` = 智谱两个 Provider（`zai-coding-cn` / `zai`）在 pi-ai 里只有 API Key，登录走 ZCode 的浏览器授权；`opencode` = OpenCode Go（`opencode-go`）在 pi-ai 里也只有 API Key，登录走 OpenCode Console 的设备授权（与官方 `@opencode/console` 连接器同一协议与 client id，浏览器批准后凭据自动落位并记录所选工作区，无 Key 可贴）。支持范围由显式白名单固定，不随 pi-ai 升级自动收录新增 OAuth Provider；旧 Codex 登录（`openai-codex`）与未纳入支持范围的 Meta、Radius 均不收录。
- 同一 Provider 支持多个账号：路由键自动编号（`<providerId>`、`<providerId>-2`、`-3`…），添加时不给账号起名；账号靠登录身份区分——智谱账号的路由名带登录用户名，没有用户名的 OAuth 账号用序号。
- 官方「模型」设置页（`ui-settings-models`）原样并存：API Key 型 Provider 在那里手填；路由键与官方手填 Provider 同名时本插件的账号报冲突，不改名、不抢占。
- 职责边界：host half 拥有全部凭据与协议（登录、PAT 签发、清单拉取、用量查询）；client half 只做展示与交互。

## 实现约束

- 隐藏模型是账号路由键上的显示偏好，由 `storageDomain` 的 `dsh_subscriptions` 域 `hidden_models` 表持久化（`{ models, revision }`），与凭据记录及 loader 配置分开；写入按账号在宿主内串行、以读取时的 revision 作乐观并发栅栏，成功后广播 `llm/models-updated`。目录下发与适配器过滤统一使用存储集合与当前模型清单的交集（有效隐藏集合）；正常清单加载完成后清理清单外的失效偏好并递增修订号，降级兜底清单不清理，写入只接受当前清单中的 id。它只在 `AccountAdapter.listModels` 的模型目录里过滤，不阻止 `resolveModel` / 请求，也不改 `allowedModels` 等显式引用。`storageDomain` 是账号运行时的依赖之一（标准 `dsh-base` 已提供）。
- 凭据绝不下发浏览器：API Key、PAT、订阅令牌只留在 host；账号目录与登录事件流只含展示数据，Host 错误消息不含响应正文与令牌。
- 账号 = 一条凭据记录 `dsh-subscriptions/<routeKey>`，载荷是 `AccountEnvelope`（`accounts/credential-store.ts`）；账号集合以记录为准——任何变更经 `credentials/record-updated` → `sync()` 重建，不在内存里另存账号状态。
- 路由键自动编号（`<providerId>`、`-2`、`-3`…）：添加账号不让用户起名，凭据键不按用户名生成（键在登录开始前必须确定，且字符集放不下用户名）；路由名 = Provider 的界面语言名 + 括号后缀（登录用户名优先，没有则键后缀）；路由冲突（`DUPLICATE_ADAPTER`）按账号报告原因，禁止静默改名。
- 登录一律走官方 `ctx.authorization`（`registerFlow` + `begin`）：decline 必须用官方 `AuthorizationDeclinedError`；prompt 自带 signal 的撤回必须以普通 Error 拒绝；空字符串是合法应答（提交按钮不得因空输入禁用）。
- 智谱账号的请求鉴权是项目 PAT（`zhipu/project-token.ts`）：同时供给官方适配器的 `resolveApiKey` 与 pi-ai 的 `apiKey` 选项（缺任一侧请求都会判「未配置」）；PAT 只缓存在内存，鉴权失败（`AUTH`）即作废。
- 账号清单以 models.dev 目录为准（只留文本输出、非 deprecated 的对话模型）：有模型列表接口的 Provider 以接口返回的 id 列表为成员，模型信息（名称、容量、输入、推理）、协议族与端点、推理档位都取 models.dev（协议族按 npm 包映射、端点按 api 地址）；没有接口的 Provider 直接用 models.dev 目录；pi-ai 只在 models.dev 暂不可用或没有可选对话模型时兜底内置模型列表与模型信息，并为 models.dev 条目提供协议实现模板（协议参数、缓存与采样能力）。
- 账号路由的 Provider 对象必须来自宿主 `dsh-llm-pi-ai` 实际依赖的那一份 pi-ai（`accounts/pi-ai.ts` 的加载链）；插件的 `@earendil-works/pi-ai` 版本须与宿主自带版本精确对齐（0.4.0-rc.1 为 `1.11.0`），不能用宽范围解析到更高的协议版本。
- 网页 provider 随账号记录生灭：`applyRecords()` 重建账号集并提交路由后对账，`setLanguage()` 换名时同样对账；provider 只在记录在册时注册，`available()` 恒真且不发网络、`ready` 缺省即就绪——PAT 签发失败在调用时以 `WebError` 明确报错，不预先探测。
- 路由显示名以 Host 为唯一来源并随界面语言：名字表在 `accounts/names.ts`，client 启动 / 语言切换 / 连接重建时上报界面语言，Host 换名后 `replace` 重注册（重新登录换成别的账号时同样）；client 不自带 Provider 名词典，账号行与登录弹窗只显示 Host 下发的字符串。
- Host↔client 传语义不传文案：Host 仍为默认登录提示带 `hint`（`openLink` / `enterCode`）并原样透传 Provider 说明；SignInDialog 按 `notice.url` / `notice.code` 与问题形状选择浏览器授权、设备码、回调地址 / 授权码输入等布局，操作文案走宿主词典，不再直接铺 Provider 的长英文说明与长 URL；非模式化的 Provider 问题原样呈现，Host 原因用 `{text}` 原样展示。

## 结构导览（每文件一行）

- `src/index.ts`：host half 入口——models.dev 镜像、账号 HTTP 面挂接；`ctx.inject(['llm','credentials','authorization'])` 内构造 `AccountRuntime`，任一服务缺席时运行时不启动、接口给出 503 原因。
- `src/accounts/runtime.ts`：`AccountRuntime`——账号集合（按凭据记录重建）、路由提交（`commitRoutes`，只在集合变化时重建 profiles / 注册）、登录尝试（同一时刻一个）、清单加载（保质期 10 分钟）、PAT 缓存；`AccountAdapter` 继承官方 `PiAiAdapter`，在请求前确保清单已加载、`AUTH` 失败作废 PAT，并在 `listModels` 过滤该账号的有效隐藏模型；正常清单重载后清理失效隐藏偏好，`setHiddenModels` 按当前清单校验并写隐藏偏好。
- `src/accounts/bridge.ts`：账号 HTTP 面（10 个 exact 路由，明细见「HTTP 面与 wire 契约」）；GET 校验 Host，POST 另校验 `sec-fetch-site`。
- `src/accounts/credential-store.ts`：`AccountEnvelope` 解析与 pi-ai `CredentialStore` 适配——pi-ai 的 `Models.login` / `getAuth` 经它读写 `dsh-subscriptions/<key>` 记录，`modify` 按「待写入目标」建信封；`closedAuthContext` 让环境变量里的同名 Key 不能让账号路由通过鉴权。
- `src/accounts/relay.ts`：`AuthAttemptRelay`——flow 交互 ↔ 事件缓冲中继（seq 跨尝试单调递增；answer / decline / 撤回 / 结算各有事件）。
- `src/accounts/flows.ts`：pi-ai 登录事件 → seam 通知、pi-ai 问题 → seam 问题的转写（Host 补的默认提示带 `hint`）。
- `src/accounts/keys.ts`：路由键（自动编号、键后缀）与路由名的纯函数。
- `src/accounts/listing.ts`：清单来源——有模型列表接口时接口 id 定成员；models.dev 目录按 id 提供模型信息、协议族（npm）、端点（api）与推理档位（reasoning_options），没有接口直接用目录；models.dev 没有该 Provider 数据时由 pi-ai 内置目录兜底（模型列表与模型信息）；pi-ai 内置模型还提供协议实现模板（同协议族同 id 优先 / 同族模板合成）。
- `src/accounts/hidden-models.ts`：隐藏模型的持久化——storage domain `dsh_subscriptions`（`hidden_models` 表键是账号路由键，值是 `{ models, revision }`；`installation_id` 表保存安装实例 UUID）与宿主内串行、带修订号栅栏的写入；清单外失效项由运行时在正常清单加载后清理。
- `src/accounts/device-id.ts`：安装实例 UUID 的读取与首次生成；只需要安装身份的 OAuth 登录（ChatGPT）经 `LoginOptions.getDeviceId` 取得同一个值。
- `src/accounts/pi-ai.ts`：定位宿主 `dsh-llm-pi-ai` 实际依赖的那一份 pi-ai 并加载其 `providers/all`（失败退回插件自带副本）。
- `src/accounts/names.ts`：Provider 的界面语言名表（中 / 英）与语言标签归并成取名语言（zh 系 → 中文，其余 → 英文）；未收录的 Provider 由调用方回退 pi-ai Provider 名。
- `src/accounts/wire.ts`：Host↔client 的 isomorphic wire 契约与路径常量（client 经 type-only 引用共享）。
- `src/zhipu/zcode-login.ts`：ZCode 浏览器授权登录——init 取授权地址，凭 poll_token 轮询结果（不需要本机回调服务器）。
- `src/zhipu/project-token.ts`：智谱项目 PAT 签发链——定位个人项目 → 复用 / 创建 `zcode-api-key` → 签发短期访问令牌。
- `src/opencode/console-login.ts`：OpenCode Console 的设备授权登录、工作区查询与令牌续期——`/auth/device/code` 取授权地址（允许相对路径，按 server 解析且必须同源），按 RFC 8628 轮询 `/auth/device/token`（`slow_down` 加间隔、5xx / 断网下一轮再试），保存令牌响应里的 `org_id`；续期走同一端点的 `refresh_token` 授权；`consoleOrgIDs` 用登录态读 `/api/orgs` 供旧记录补工作区。
- `src/mirror.ts`：models.dev 目录镜像——GET + If-None-Match、6 小时周期、退避重试、快照持久化到 `$DSH_HOME/cache/dsh-subscriptions/`；快照变化（装载持久化快照 / 远端更新）经 `onChange` 通知清单层重建，目录本体不下发给 client。
- `src/catalog/`：models.dev wire 解析（parse）与类型（types）。
- `src/usage/`：按账号路由键查询的 Provider 分型用量（zhipu / copilot / opencode-go 适配 + 服务层缓存；OpenAI 只有官方用量页链接，语义见「用量适配与展示语义」）。
- `src/web/`：按账号的网页搜索 / 阅读——`search.ts` / `reader.ts`（智谱 MCP 端点调用与严格结果解析，凭据按账号解析）、`retry.ts`（瞬时 5xx / 传输失败分类、内容过滤识别与同会话单次重试）、`providers.ts`（web 服务接口适配）、`registry.ts`（对账注册：增注册、退注销、换名注销重注册）、`shared.ts`（provider id / 标题基名 / 选中说明 / 未知形状描述）。
- `src/client/index.ts`：client half 入口——词典注册、`AccountStore`、界面语言上报、四个 slot（`main` 全局面板页 + `sidebar.panellist` 侧栏入口、`conversation.input.right` 用量胶囊、`shell.overlay` 常驻通知）——本插件 client half 在 `src/client/` 目录而非 `src/client.tsx`（与[根 docs/architecture.md](../../../docs/architecture.md)「双 half 架构」的缺省形态不同）。
- `src/client/language.ts`：`reportUiLanguage`——启动、语言快照变化与连接重建时向 Host 上报界面语言（串行上报，失败不记为已上报），Host 换名后刷新账号目录。
- `src/client/store.ts`：`AccountStore`——账号目录以 Host 为准（订阅 `credentials/record-updated` / `llm/adapters-updated` / `llm/models-updated`），登录尝试由 700ms 事件轮询循环独占持有，页面刷新后采纳 Host 仍在进行的登录；一次性通知经 `NoticeRelay` 送壳层常驻显示点（机制见[根 docs/panel.md](../../../docs/panel.md)「面板交互约定」节）。
- `src/client/`（面板组件）：`AccountsContent`（账号目录主体——账号行：路由名、模型数、冲突原因、重新登录 / 刷新模型 / 退出登录；行头可展开该账号的模型表，展开状态按账号键记在面板里；模型表每行有「隐藏 / 取消隐藏」并给隐藏项加「已隐藏」标签，展开区有说明与「全部显示」，pill 显示隐藏数量）、`AccountsPanelPage`（全局面板页：`PanelPage` 页壳承载标题说明，「添加账号」在页头操作组，主体为 `AccountsContent`）、`AccountsPanelIcon`（侧栏「订阅账号」入口图标）、`AddAccountDialog`（只选 Provider，不起名）、`SignInDialog`（登录过程面：等待状态条、浏览器授权卡 / 设备码卡、待应答问题卡；长链接只显示域名并可打开或复制完整值）、`AccountsNoticesToast`（`shell.overlay` 常驻 Toast）。
- `src/client/usage/`：会话输入框右侧的用量胶囊与详情，只在当前模型属于账号路由时显示；有额度适配器的 Provider 显示真实进度，ChatGPT 只显示官方用量页入口与原因说明。
- `src/client/locales.ts`：本插件词典（命名空间 `dsh-subscriptions`）；三个 slot 注册声明 `locale: NS`；`PanelMessage`（`{key, params}` 或 `{text}`）是 store 的消息描述子，渲染期经 `messageText` 取词——Host 原因用 text 原样展示。词典机制、`t` 标准 seat 合成等通用约定见[根 docs/i18n.md](../../../docs/i18n.md)「多语言约定」节。

## 账号模型与凭据契约

- 一条账号 = 一条凭据记录 `dsh-subscriptions/<routeKey>`（`kind: 'grant'`），载荷 `AccountEnvelope`：`{ v: 1, kind: 'oauth' | 'zcode' | 'opencode', provider: <pi-ai providerId>, credential }`。`credential` 对 oauth 账号是 pi-ai 的 `OAuthCredential`（由 pi-ai `Models.login` 自己写入，令牌刷新也在 pi-ai 的存储锁内完成），对 zcode 账号是 `ZcodeGrant`（`{ accessToken, refreshToken?, profile: { name } }`），对 opencode 账号是 `OpenCodeGrant`（`{ server, accessToken, refreshToken, expiresAt, accountID, email? }`，续期换得的令牌写回记录）。
- 记录 id 即路由键，自动编号：首个账号占 `<providerId>`，再添加依次取 `-2`、`-3`…（避开已有账号与其他适配器占用的键）。添加时不让用户起名：记录键在登录开始前就必须定下（登录流程与凭据写入都按它登记），而登录身份要到登录完成才知道；键的每段也只允许 `^[a-z][a-z0-9-]*$`，放不了用户名。旧版本创建的 `<providerId>-<标识>` 记录仍是合法路由键，照常工作。
- 登录身份智谱与 OpenCode 账号有：zcode 信封的 `profile.name` 是智谱用户名，opencode 信封的 `email` 是 Console 登录邮箱。OAuth 账号的凭据由 pi-ai 写入，只存令牌及刷新所需字段（Copilot 另有 `enterpriseUrl`），没有可读的用户名。
- 账号集合完全由记录推导：`sync()` 读全部记录、只认本 scope 且信封合法且 Provider 在登录目录里的条目；记录增删改（登录成功、令牌轮换、退出）都经 `credentials/record-updated` 触发 `sync()`。
- 其他 `provider` 字段未知或信封不合法的记录被忽略（面板不显示、不注册）。

## HTTP 面与 wire 契约

全部为 exact 路由，同源校验：Host 必须是 webServer 监听地址，POST 另要求 `sec-fetch-site` 为 same-origin / none / 缺省。

- `GET /dsh-subscriptions/accounts`：账号目录 `{ runtime, providers, accounts, attempt }`——`runtime.ok=false` 时带原因（依赖服务缺席 / 运行时未启动）；`providers` 是可登录的 Provider（id / kind / `name` 即界面语言名 / `usage` 是否有可查询的用量适配器 / `usagePage?` 没有额度接口时的官方用量页地址，仅 ChatGPT 带它）；`accounts[]` 每项 `{ key, provider, displayName, suffix?, error?, models?: [{ id, name, contextWindow, maxTokens, input, levels }], degraded?: { code: 'catalog_unavailable' | 'catalog_empty', detail? }, hiddenModels, hiddenRevision }`（`displayName` 是模型选择器里的路由名，`suffix` 是它括号里的部分——登录用户名，没有则路由键去掉 Provider 前缀的部分；`models` 清单未加载时缺省，`levels` 是可选推理档位、不推理的为空；`degraded` 只在暂用 pi-ai 内置目录时出现；`hiddenModels` 是该账号当前清单中的有效隐藏模型 id（清单未加载时为空），`hiddenRevision` 是持久化隐藏偏好的修订号、写入时须带回）；`attempt` 是本插件发起、仍在进行的登录 `{ key, provider, name }`（`name` 为登录成功后将用的路由名）或 `null`。
- `POST /dsh-subscriptions/accounts` `{ provider }`：为新账号选定路由键并立即开始登录，应答 `{ key }`；未知 Provider 404、已有登录进行中 409。
- `POST …/accounts/sign-in { key }`：已有账号重新登录（换账号 / 令牌失效）；登录进行中 409、账号不存在 404。
- `POST …/accounts/sign-out { key }`：删除记录并同步释放路由；登录进行中 409、账号不存在 404。
- `POST …/accounts/refresh { key }`：重建清单（重读 models.dev 目录并重拉 `/models` 过滤）。
- `POST …/accounts/hidden-models` `{ key, models, revision }`：`models` 是该账号完整的隐藏集合（非增量），其中的 id 必须是该账号当前清单中的模型（否则 400，重复也 400）；`revision` 是读取时的 `hiddenRevision`，不匹配 409；未知账号 404。成功返回 `{ revision }` 并发 `llm/models-updated`。
- `GET …/accounts/events?after=<seq>`：登录事件流 `{ events, running }`，事件 `{ kind: notice | prompt | answered | withdrawn | outcome, seq }`，`after` 为游标；页面刷新后 `after=0` 全量重放。
- `POST …/accounts/answer`：`{ value }` 或 `{ declined: true }`；没有待应答的问题 409。空字符串是合法应答（copilot 的「Enterprise URL，空 = github.com」靠空提交推进）。
- `POST …/accounts/cancel`：取消进行中的登录。
- `GET /dsh-subscriptions/accounts/usage?key=&force=`：按账号路由键查询用量（明细见「用量适配与展示语义」）。
- `POST /dsh-subscriptions/locale { language }`：上报界面语言标签，Host 归并成取名语言后给已注册的路由换名重注册；应答 `{ ok, changed }`，`changed` 表示名字确实变了（client 据此决定是否刷新目录）。不依赖运行时就绪：未就绪时先记下，运行时构造时生效；标签形状不合法 400。
- 运行时未就绪时各接口（语言上报除外）统一 503 并给出原因；所有失败应答为 `{ error: <message> }`，消息不含响应正文与令牌。
- 通知的 `hint`：Host 自己补的默认提示（打开授权链接、输入设备码）带 `hint: 'openLink' | 'enterCode'`；当前 SignInDialog 以 `url` / `code` 与问题结构选择本地化布局，页面文案不直接使用 Provider 的长 URL 或说明。

## 登录流程

- 发起（`begin`）：同一时刻只允许一个尝试（409）；已有账号的登录若在别处（如官方授权面）进行中也拒绝（409）。尝试经 `ctx.authorization.begin({ key, interaction: relay })` 运行，预检失败同步应答，异步结局以 `outcome` 事件抵达。
- oauth 账号：`runLogin` 装一个只含被登录 Provider 的 pi-ai 集合（`builtinModels` + `setProvider({...family, id: key})`），调用 `collection.login(key, 'oauth', …)`——pi-ai 的登录事件经 `flows.ts` 转写成通知 / 问题，凭据由 pi-ai 经共享存储写进 `dsh-subscriptions/<key>`（记录尚不存在时按登记的登录目标建信封），seam 通过 `credentials/record-updated` 确认提交。
- zcode 账号：`zcodeLogin` → `session.commit({ kind: 'grant', payload: <zcode 信封> })`。
- opencode 账号：`consoleLogin` → 登录即播种内存令牌缓存（登录后的首个请求不白白刷新）→ `session.commit({ kind: 'grant', payload: <opencode 信封> })`。
- 结算：`authorized`（记录已提交）/ `cancelled`（人拒绝或信号撤回）/ `failed`（带原因）；没有留下记录的尝试释放它预订的路由键与登录流程，记录出现后 `sync()` 重新登记流程。
- 面板侧：`SignInDialog` 只驱动一个尝试。宽 560px 的聚焦弹窗按三段呈现：顶部等待状态（等待授权 / 等待输入 / 选择登录方式 / 正在完成登录）；中部最新一条授权操作通知——浏览器授权卡显示主机名与打开、复制完整链接，设备码卡大字展示设备码并可复制，zcode 使用固定说明；底部活跃问题卡按 text / secret / select 呈现，回调地址与授权码输入使用本地化标题与说明，其余问题原样展示。长 URL 不作为可见文本节点，只进入 `href` 与复制值；所有卡片与文本允许收缩并 `overflow-wrap: anywhere`，Modal 内容区不得出现横向滚动条。气泡 / 剪贴板按钮走官方原语与 `useClipboardCopy`。

## 路由注册

- `AccountRuntime` 用一个 `AccountAdapter` 实例持有全部账号路由：官方 `registerAdapter([key])` 首次注册，之后 `replace([...held])` 原子换集；注册那一刻读取路由的显示名，所以 profiles 先于注册并入。
- 显示名 = Provider 的界面语言名（`names.ts`，未收录的回退 pi-ai Provider 名）+ 括号后缀：有登录用户名的用用户名（智谱账号），没有的用路由键去掉 Provider 前缀的部分（`github-copilot-2` → `(2)`，旧版的 `-work` 记录 → `(work)`）；首个账号且没有用户名时不带括号。模型选择器按注册时的这个名显示，账号行、登录弹窗与一次性通知直接用 Host 下发的同一个字符串（`displayName` / `attempt.name`），client 不自带 Provider 名词典。界面语言由 client 上报（`POST /dsh-subscriptions/locale`），变化时已注册的路由换名后 `replace` 重注册；宿主刚启动、浏览器连上来之前用英文名。模型按 `provider: <路由键>` 归属。
- profiles 是适配器快照的身份：路由集合与路由名都没变化就不重建，令牌轮换等记录事件不会触发重新注册。重新登录换成别的账号时用户名变了，`commitRoutes` 对比已注册路由的名字，变了就 `replace` 重注册。
- 冲突：路由键已被其他适配器（如同名的官方手填 Provider）占用时，该账号保留在目录里并带 `error` 原因，不注册、不拉清单；其他适配器释放路由（`llm/adapters-updated`）后自动重试，成功即清掉原因。账号记录删除时冲突记录一并清理。
- 清单：新注册的账号立即加载清单；加载期间 `sync()` 重建的条目在完成时接到结果，账号已退出则丢弃。清单加载完成发 `llm/models-updated`。
- 默认推理档：pi-ai 没有「服务端默认」档位——不带 effort 的请求被它当作 `off`，选择器显示的 Default 只是「未指定」。两个注入点：`AccountAdapter.resolveModel` 出口把未设默认档的模型改写为该模型支持的最高档（profile 已配置时不覆盖，对所有账号生效）；智谱账号的 profile 另设 provider 级 `reasoning` = 全系共同最高档（各模型最高档取最小者，保证官方 seam 的合法性校验全通过），兜住不经选择器的无档位请求——oauth 账号模型异族，不设 provider 级值。

## 模型清单

- 成员来源分层：有模型列表接口的 Provider（`MODELS_ENDPOINT_PROVIDERS`：`zai-coding-cn` / `zai` / `openrouter` / `xai` / `github-copilot` / `opencode-go`）用账号的有效凭据 `GET {baseUrl}/models` 取该账号支持的模型 id 列表，以它为成员；请求带 Provider 内置模型的请求头（Copilot 要求客户端标识头），接口与模型请求不同源的走 `MODELS_ENDPOINT_BASE_URL` 覆盖（`opencode-go` 的模型请求在 `/inference/go/*`，列表在公开的 `/inference/v1`）。没有该接口的 Provider 直接用 models.dev 该 Provider 的目录（按 `MODELS_DEV_PROVIDER` 映射：`zai-coding-cn`→`zhipuai-coding-plan`、`zai`→`zai-coding-plan`、`kimi-coding`→`kimi-code-plan-cn`，`github-copilot` / `anthropic` / `openai` / `openrouter` / `xai` / `opencode-go` 同名），只留文本输出的对话模型（排除显式的 embedding / image / video 等类型与非 text 输出）与未标记 `deprecated` 的条目。所有受支持的 Provider 都有 models.dev 映射；目录不可用或没有可选对话模型时才回退内置目录并标降级。
- 模型信息与协议：每个成员 id 到 models.dev 该 Provider 的目录查模型信息，名称、容量、输入模态、推理标记取目录；协议族取目录的模型级 `provider` 覆写或 Provider 级 `npm`（经 `NPM_API` 映射：`@ai-sdk/anthropic`→`anthropic-messages`、`@ai-sdk/google`→`google-generative-ai`、`@ai-sdk/openai` / `@ai-sdk/xai`→`openai-responses`、`@ai-sdk/openai-compatible`→`openai-completions`，未知包名沿用模板协议族），端点地址取 `api`（`anthropic-messages` 去掉末尾 `/v1` 以符合 pi-ai SDK 的路径约定），缺省项才回退 pi-ai 模板的协议族 / baseUrl。pi-ai 内置模型只提供协议实现模板：同协议族同 id 模型优先（保留其缓存 / 采样参数与成本），否则选同协议族同族模板合成（`templateFor`：与 id 逐位相同的前缀 token 数优先，其次共有 token 数，并列取目录里靠后的；合成模型不外推缓存 / 采样参数、成本记 0）；找不到任何模板的模型跳过并记宿主日志。目录里有该模型时即使 pi-ai 内置目录也认识，也以目录信息为准（名称、容量、输入、推理）；接口返回但目录里没有的 id 不进清单。models.dev 没有该 Provider 数据时整套模型列表与模型信息（含名称、协议、档位）都用 pi-ai 内置目录。
- 推理档位：所有成员模型的 `thinkingLevelMap` 都按 models.dev 的 `reasoning_options.effort` 值推导（不再沿用 pi-ai 的档位表），约定与 pi-ai 自己的档位表一致——支持的档位映射到同名线上值、`none` 对应 `off`、其余显式 `null`；没有 effort（toggle / budget_tokens）或模板协议不承载 `reasoning_effort`（`supportsReasoningEffort: false`）的按开关处理、不编档位表。档位经 pi-ai 的 `getSupportedThinkingLevels` 抵达宿主模型选择器，也随账号目录下发（`models[].levels`）。
- 回退：模型列表接口失败或返回空列表时不标降级（记宿主日志），成员回退到 models.dev 目录；接口 id 与目录对不上（过滤后为空）同样回退到不过滤的目录成员，避免账号凭空没有模型。
- 降级：models.dev 未就绪（镜像尚无快照）时用 pi-ai 内置目录兜底并带 `degraded: { code: 'catalog_unavailable', detail: <镜像最近一次错误> }`；目录里没有可选对话模型（或全部无法合成）时同样用内置目录兜底并带 `catalog_empty`；兜底时接口取到的 id 仍约束内置目录（过滤后为空则不过滤）。面板以警示胶囊呈现，正常状态没有来源标签。
- 刷新：镜像快照变化（装载持久化快照 / 远端更新，`CatalogMirror.onChange`）即 `reloadListings()` 重建已注册账号的清单；保质期 10 分钟——请求前（`listModels` / `resolveModel` / `prepareCall`）确保清单未过期，过期的在后台重拉；面板「刷新模型」强制重拉。清单加载完成发 `llm/models-updated`；正常清单（非降级）加载或刷新完成后，清掉持久化隐藏集合中不在新清单里的 id（有变化才递增修订号并落盘，与本次加载合并发一次事件）；降级兜底清单不清理，保留偏好待正常清单恢复。
- 隐藏：`AccountAdapter.listModels` 按账号路由键去掉有效隐藏集合里的 id（存储隐藏集合与当前模型清单的交集）；`resolveModel` / `prepareCall` 仍解析完整清单，故已有会话、已保存的默认模型与显式引用不受影响（当前会话正用着被隐藏的模型时，模型选择器按官方「已选模型不在目录」的既有行为显示占位）。`directory()` 的模型清单不过滤，面板能看到并恢复隐藏项；下发的 `hiddenModels` 只含当前清单内的隐藏 id，行头徽标、隐藏数量与「全部显示」都以它为准；隐藏不改变子智能体授权列表等显式引用。隐藏写成功发 `llm/models-updated`，各模型目录随之重拉。

## 网页搜索与获取

- 每个国内智谱账号（`zcode` family `bigmodel`，即 `zai-coding-cn`）一对 provider：搜索 `zhipu-search:<路由键>`、阅读 `zhipu-fetch:<路由键>`——id 内嵌路由键，多账号各一条且点名稳定；标题 = 基名（zh「智谱联网搜索 / 智谱网页阅读」、en「Zhipu Web Search / Zhipu Web Reader」，按注册时的界面语言取一）+ 括号后缀，与路由名同一套规则（登录用户名优先，无则路由键后缀）。
- 对账时机：`sync()` → `applyRecords()` 之后与 `setLanguage()` 时——新增账号注册、退出账号注销、标题变化的注销重注册；对账目标按路由键排序，注册顺序稳定。注册失败记宿主日志、本对不入册，下次对账重试；fetch 侧注册失败回滚已注册的搜索侧。
- 凭据：搜索 / 阅读调用经 `webToken(路由键)` → `zhipuCredential` → `projectToken` 取 PAT——与模型路由、用量查询共用同一份缓存与签发链；模型请求 `AUTH` 失败作废 PAT 缓存的逻辑同样惠及搜索 / 阅读。
- 范围：`zai` 国际账号不注册（`open.bigmodel.cn` 的 MCP 端点只验证过国内侧）；原 `dsh-zhipu-tools` 的环境变量 Key 通道（`ZAI_CODING_CN_API_KEY`）已随插件删除移除。
- 瞬时失败重试：搜索 / 阅读的 `callTool` 在同一个 MCP 会话内，仅对上游 5xx / 传输类失败（工具结果 `isError` 文本含 `MCP error -5xx` / 5xx 文本 / 「网络错误，错误id：」，或抛错带 5xx 状态 / 传输类错误码 / fetch `TypeError`）等待 200ms 后重试一次（共 2 次尝试），不重新握手、不重建会话，等待尊重取消信号，并受宿主网页工具总超时约束；重试仍失败时保留最后一次原始错误文本与智谱错误 id。其他 4xx、参数 / schema / 解析错误不重试。
- 内容安全 1301：搜索收到 `contentFilter` 1301（结果 `isError` 或抛错文本）时不重试，以「智谱搜索被内容安全策略拦截（错误码 1301）」明确指出上游拒绝，保留原始明细并提示改写查询或在「网页搜索与获取」设置中切换其他搜索提供方；不伪装成网络失败或空结果。

## 智谱 PAT 链

- 智谱两个 Provider 的模型请求不用 ZCode 登录令牌，而用项目级短期 PAT：`zai-coding-cn` 走 `bigmodel` 业务域（`https://bigmodel.cn`），`zai` 走 `zai` 业务域（`https://api.z.ai`）。
- 签发三步（`issueProjectToken`）：`GET /api/biz/customer/getCustomerInfo`（裸 `Authorization: <登录令牌>`）定位项目——排除团队项目（`projectType` 为 `2`），优先名含「默认机构 / 默认项目」的一组；`GET|POST …/organization/{org}/projects/{project}/api_keys` 复用或创建名为 `zcode-api-key` 的 Key；`POST …/api_keys/{id}/access_tokens`（`Bearer`，`clientType: 'zcode'`）换 PAT，有效期取 `expiresIn` 与 `expiresAt` 的较小者。
- 请求鉴权：PAT 同时作为 `resolveApiKey` 的结果与 pi-ai `apiKey` 选项供给官方适配器——pi-ai 的 `Models.streamSimple` 发请求前先解析鉴权，缺任一侧都会判「未配置」。
- 缓存：PAT 按登录令牌缓存在内存；距过期不足 120 秒时带原位置（org / project / key）重新签发，登录令牌更换后不复用旧位置；模型请求以 `AUTH` 失败结束时立即作废，下一次请求重新签发。签发失败归 `MISSING_CREDENTIAL`。

## OpenCode 账号的令牌链

- 模型请求、账号鉴权旁路（`/models` 过滤）与用量查询都用内存缓存的 access token：距 `expiresAt` 不足 120 秒（与智谱 PAT 的提前量一致）、缓存被 `AUTH` / 用量 401 作废（占位条目）或凭据里的令牌已临期时，用 refresh token 走 Console 的 `/auth/device/token`（`refresh_token` 授权）续期，换得的令牌写回凭据记录（记录已消失或换人则不写回）；续期响应带新 `org_id` 时一并写回，否则保留原值。缓存缺失时信任凭据里未临期的令牌——重启后的首个请求不白白刷新。
- refresh 已失效（服务端 `invalid_grant`）按 `MISSING_CREDENTIAL` 报错：模型层拿到空清单 / 明确错误，账号行的「重新登录」即恢复；不静默退出账号。
- Console 设备令牌响应可带 `org_id`；官方连接器同时用 `/api/user` 与 `/api/orgs` 认工作区。本插件登录时把 `org_id` 存为 `orgID`；旧记录没有它时用量查询才读 `/api/orgs`，仅唯一工作区可无歧义补出（按当前 refresh token 记在宿主内存），多工作区不猜，提示重新登录选择工作区。

## 用量适配与展示语义

- 适配分型：智谱、Copilot、OpenCode Go 由 Host 查询并缓存；ChatGPT 不接额度适配器，只下发官方用量页入口。用量按账号路由键查询，凭据由 `AccountRuntime` 旁路提供（`zhipuCredential` / `opencodeUsageCredential`），令牌只留在 host。
- 智谱：用 PAT 请求配额接口（`Authorization: <PAT>` 裸令牌）；未登录的账号返回稳定原因码。
- Copilot：从账号凭据读 GitHub OAuth token（`refresh` 字段，不是模型请求用的 Copilot access token），向固定 `api.github.com/copilot_internal/user` 请求，读取 `quota_snapshots.premium_interactions` 的剩余比例、额度和重置时间；仅支持 `github.com` 登录（企业账号返回 `unsupported_account`）；该额度不是会话／每周限额，也不得视为可计费余额（[调研](../../../docs/research/copilot-quota-implementations.md)）。
- OpenCode Go：用 Console 登录态的有效 access token（与模型请求共用续期链；401 时强制换票只重试一次）向固定 `https://opencode.ai/zen/go/v1/usage` 请求，带 `x-opencode-org-id: <orgID>`；响应 `usage.rolling` / `weekly` / `monthly` 的 `status`、`percent`、`resetsAt` 映射为 5 小时、每周、每月窗口，`percent` 是已用百分比，`rate-limited` 明确判已用尽（`usedPct=100`），月窗口用独立 `monthly` 语义标签而不是固定分钟数。403 归稳定码 `not_subscribed`（当前工作区未订阅 Go）；缺少工作区归 `workspace_unavailable`；旧记录无 `orgID` 且 `/api/orgs` 不是唯一工作区时不发用量请求。
- ChatGPT：Sign in with ChatGPT 令牌的 audience 是 `https://api.openai.com/v1`、scope 是 `chatgpt.tokens.use.direct`，没有账户 / 工作区标识，也没有官方额度查询接口；不得拿它请求 `chatgpt.com/backend-api/wham/usage`。目录给该 Provider 下发 `usage:false, usagePage:'https://chatgpt.com/settings/usage'`，胶囊只提供官方用量页外链和原因说明，不请求 Host 用量接口、不显示猜测数字。Magpie / Orca 的 ChatGPT 额度来自它们另行持有的旧 Codex 登录凭据，本插件不读取其他工具的登录态。
- `ProviderUsage`：`{kind:'quota', key, family, windows, queriedAt}` 或 `{kind:'unavailable', key, code, detail}`——`family` 是额度适配器的 Provider 分型（`zai-coding-cn` / `github-copilot` / `opencode-go`），`key` 是账号路由键；`code` 为稳定原因码（`not_configured` / `not_signed_in` / `unsupported_account` / `not_subscribed` / `workspace_unavailable` / `authorization_changed` / `unknown`），client 按码翻译摘要，`detail` 是已脱敏的原始技术详情，unknown 时 detail 即主文案。
- 缓存：成功结果约 4 分钟、失败结果 30 秒；并发查询共用一次请求；`invalidate(key)` 丢弃缓存并隔离旧账号在途查询（代次不符的结果以 `authorization_changed` 返回、不落地）。凭据记录变化即失效。
- 降级：智谱与 OpenCode Go 查询遇传输类网络失败（fetch 抛 TypeError / DOMException：超时 / 断连 / DNS，适配器原样抛出）时，若有最近成功结果则降级返回并记宿主日志——`queriedAt` 保持成功时刻，面板「更新于」自证陈旧；降级结果不落地（不刷新成功缓存），失败按 30 秒节流重试且重试优先于新鲜的成功缓存，网络恢复最多迟一个节流周期被发现；拿到应答的业务与解析失败仍如实上报、照常覆盖缓存。client 轮询自身请求失败（client↔host 传输失败）时同样保留上一次结果不闪红，完全没有历史结果才以 unavailable 兜底。
- 展示：用量胶囊只在当前会话模型属于账号路由、目录就绪且该账号 Provider 的 `usage` 为 true 时显示真实额度；有额度适配器的是智谱、Copilot、OpenCode Go。没有额度适配器的 Provider 若有 `usagePage`（目前仅 ChatGPT），显示带外链图标的「用量」胶囊，点击只展开原因说明与官方用量页真实链接（新标签打开），不请求用量接口、不渲染百分比或进度；国际 `zai` 等两项都没有的 Provider 不显示胶囊。真实额度胶囊始终只显示圆环进度与剩余百分比数字：取该账号窗口里 `windowMins` 最小者（同周期取接口顺序先出现者；单窗口订阅即使没有时长也取唯一窗口；多个无时长窗口判不出最短周期时显示 `—`，不猜）；无限额窗口显示满环与 `∞`，加载中或不可用显示空环与 `—`；Provider 短名与多账号后缀只留在 `aria-label` 和弹窗标题。浮窗锚定在胶囊正上方 8px、水平中心对准胶囊；左右各留 12px 安全框，居中放不下时贴到安全框的边（顶部取 frame overlay 边距）。浮窗单窗口与两窗口按内容收缩在 240–340px，三窗口撑开为固定 360px（视口窄时均受 `100vw - 24px` 限制），每行最多 3 列（按实际窗口数取 1–3 列，超过 3 个换行）、列间距 16px，保证每条进度条有足够长度；每窗展示窗口名、剩余百分比、剩余占比进度条，重置时间与剩余百分比同行放在其右侧（24 小时内显示时刻，24 小时外只显示月日、不带年份；缺失或已过显示 `—`），有剩余额度时保留剩余值行；重置时间不再用相对时长。全部展示文案跟随宿主语言（语言环境取 `ctx.locale` 服务面，client `inject` 声明 `'locale'`，`dsh.client.inject` 注入 `@deepseek-ai/dsh-client-locale`）；胶囊按钮圆角与官方模型选择触发器一致（`--dsw-radius-sm`），展开态不使用 Pill 的 active 填充；用量请求与语言解耦。

## 取舍

- 拍板决策：账号路由在运行期直接注册 `ctx.llm`，不落任何设置——与官方 DeepSeek 账号的模式一致，退出登录即消失，不污染 `llm-pi-ai` 用户层；代价是路由不进配置文件，其他工具无法从设置里发现它。
- 拍板决策：手填模式整体移除，官方「模型」设置页恢复并存；两者以路由键互斥，冲突按账号报告而不抢占。
- 拍板决策：智谱订阅型 Provider 用 ZCode 的浏览器授权登录（智谱没有面向第三方的 OAuth）——登录协议与 PAT 链按 ZCode 开源实现（Apache-2.0）对齐，服务端改动时登录会以明确错误失败；DSH 会在用户的智谱账号下创建 / 复用名为 `zcode-api-key` 的 Key。
- 拍板决策：模型清单分层取数——有模型列表接口的 Provider 以接口返回的 id 列表定成员，随后模型信息（名称、容量、输入、推理）、协议族与端点、推理档位都从 models.dev 取；没有列表接口的 Provider 直接用 models.dev 数据；只有 models.dev 暂不可用或该 Provider 没有可选对话模型时才整体使用 pi-ai 内置模型列表与模型信息。pi-ai 仅提供协议实现模板（同协议族同 id 或同族模板的缓存 / 采样 / 成本等实现参数，缺失字段兜底），不再决定 models.dev 条目的名称、协议族、端点或档位；旧规则「pi-ai 认识的模型原样沿用整份定义 / 档位表取 pi-ai」被否（目录名称曾被 pi-ai 旧快照覆盖，如 OpenCode Go 的 deepseek-v4.1-flash 显示 1017 而非 1214）。接口返回而目录没有的 id 不进清单。
- 拍板决策：路由显示名以 Host 为唯一来源并随界面语言——宿主给第三方路由的名字是注册时定下的单个字符串、宿主侧没有语言服务，所以由 client 上报界面语言、Host 换名重注册。「固定单一语言」与「两处都用 pi-ai 原名」被否：前者在另一种语言的界面里出现错语言的品牌名，后者是 API 目录名（如 Kimi For Coding）不适合订阅场景。代价：宿主刚启动时先显示英文名，多个浏览器语言不同时后到者胜。
- 拍板决策：添加账号不让用户起名，凭据记录保持一条记录一个账号、键自动编号——同 Provider 的多账号靠登录身份区分，路由名直接带用户名。「登录后按用户名改键」被否：键在登录前必须定下，中文名转不出合法键，重新登录成别的账号时键会变（固定到旧键的会话失效）。「payload 改成账号数组」被否：pi-ai 按 Provider 写凭据、官方授权面按记录键确认提交、变更事件只带记录键，共用记录会让它们互相干扰。OAuth 账号暂用序号兜底，为它们补用户名要逐个 Provider 查用户信息接口，暂不做。
- 拍板决策：智谱用量只对传输类失败回退最近成功数据，判据是 fetch 抛 TypeError / DOMException（DNS、断连、超时）——拿到应答后的业务失败（`success:false`）与解析失败（坏 JSON、体积超限）如实上报，避免上游格式变更或凭据问题被旧数据永久掩盖。不加请求内重试：client 15 秒轮询本身就是重试环，失败后按 30 秒节流重试，网络恢复最多迟一个节流周期被发现。
- 拍板决策：OpenAI 订阅只保留 pi-ai 新的 Sign in with ChatGPT（`openai`），移除旧 `openai-codex`；Meta、Radius 不纳入支持范围。支持范围用显式白名单固定，避免 pi-ai 升级把未适配的 OAuth Provider 自动带进添加账号列表。ChatGPT 登录要求安装实例 UUID，由 storage domain 的 `installation_id` 表持久化并跨重启复用；第二个及以后的账号路由键不是 `openai`，交给 pi-ai OpenAI Responses 协议前须还原内置 Provider id 与端点，否则订阅令牌会被当作 API Key 处理。新直连令牌只用于 Responses API，旧 Codex 用量接口依赖旧 OAuth 凭据与 accountId，因此随旧入口一并移除；ChatGPT 只提供官方用量页入口，不显示猜测额度，也不读取其他工具的 Codex 登录态。
- 拍板决策：网页搜索 / 阅读 provider 按账号一对、id 内嵌路由键、标题带账号标识（原 dsh-zhipu-tools 是插件级单 provider + 环境变量 Key）——多账号各自点名、计费归属清晰；「单 provider、调用时挑账号」被否：账号选择对用户不可见，下拉也无法区分账号。provider 随记录生灭、`available()` 恒真：账号退出即注销，比凭据缺席标记更直白。`zai` 国际账号暂缓——MCP 端点未验证，不猜端点。
- 拍板决策：订阅模型的默认推理档为最高档——profile 级只能单值，oauth 账号模型异族（Claude 封顶 high、GPT 系有 xhigh/max）硬设会大面积退回无默认，所以 provider 级 `reasoning` 只给同族的智谱账号（glm 全系 max），其余账号靠 `resolveModel` 出口按模型改写。代价：默认烧档更快，额度消耗显著上升；用户已明确接受。官方 seam 对模型不支持的已配置档位退回「无默认」而非报错，共同最高档的取法保证了全模型合法。
- 拍板决策：OpenCode Go 复刻官方 `@opencode/console` 连接器的设备授权（同一 client id `opencode-console-cli`）——浏览器批准后令牌自动落位，无 Key 可贴；access token 直接作为模型请求与用量查询的凭据（官方连接器对 DSH 的集成正是把登录态令牌当 API key 解析，Go 用量接口也从 `usage.rolling` / `weekly` / `monthly` 报三个窗口），临期或被拒才刷新。用量查询按登录时记录的工作区发送 `x-opencode-org-id`；旧记录没有它时只在唯一工作区下无歧义补出，多工作区必须重新登录。models.dev 的 `-free` 模型仅限 OpenCode 客户端内使用（API 调用 403）：先用公开的 `/inference/v1/models` 过滤，接口对不上时回退不过滤（既有语义）。
- 拍板决策：隐藏模型是账号路由键 × 模型 id 的持久显示偏好，只过滤 `listModels`，不阻止解析与请求，也不改显式授权引用；存在 storageDomain 而非凭据记录 / loader 配置，写入带 revision 栅栏。同一模型在别的账号上不受影响；偏好跟路由键走，退出登录不清除（以后同一路由键的账号沿用），面板「全部显示」可清。模型从正常清单中消失后，其隐藏偏好随清单加载清理（恢复同名模型时默认可见）；降级兜底清单期间不清理，避免临时目录故障误删偏好。不在聊天模型选择单独过滤——DSH 的模型目录没有按入口过滤的扩展点。
