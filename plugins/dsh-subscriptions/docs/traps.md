# docs/traps.md——陷阱

本文件承载 dsh-subscriptions 的陷阱：实证事实、易错点、禁止事项与防错理由。行为规格与取舍理由见 [spec.md](spec.md)。

## 实证事实（行为的背后成因）

- 官方 `ctx.llm.registerAdapter` 允许任意非空路由键，第三方插件注册的路由与官方 `llm-pi-ai` 的手填 Provider 同列于 `listProviders()`；路由集全有或全无（`DUPLICATE_ADAPTER`），`replace` 与首次注册一样发 `llm/adapters-updated`，且注册那一刻就调用 `adapter.providerInfo()` 读显示名——所以 profiles 必须先于注册并入。
- 官方 `PiAiAdapter` 每次操作都重新读 `profiles()`，按对象身份判断配置是否变化：重建一份内容相同的 profiles 也会换一轮集合；不变化就不重建，否则每次令牌刷新都会重发 `llm/adapters-updated`。
- 官方 `PiAiAdapter.stream` 走 pi-ai 的 `Models.streamSimple`，发请求前先经 `resolveProviderAuth` 解析鉴权；`resolveApiKey` 只在官方适配器自己的 `listModels` / `streamWithSnapshot` 里被调用——智谱账号的 PAT 必须同时作为 pi-ai 的 `apiKey` 选项传入，否则 pi-ai 读不到凭据就报 `Provider is not configured`。
- 官方 authorization seam 靠监听 `credentials/record-updated` 确认 flow 的提交（flow 必须在尝试内经 `session.commit` 写记录），没提交就以 `NOT_COMMITTED` 拒绝；通知对象原样透传给 interaction，所以 wire 上的 `hint` 能穿过 seam。
- 官方 seam 把「prompt 以 `AuthorizationDeclinedError` 拒绝」结算成 `cancelled`，其他拒绝一律 `failed`；signal 撤回时 `begin` 立即返回 `cancelled`，flow 在后台继续跑完（其后的提交不再被承认）。
- pi-ai 的 `Models.login` 自己写凭据：`credentials.modify(providerId, () => credential)`——Provider 对象的 `id` 就是凭据键，多账号靠克隆 Provider 对象换 id 实现；集合按模型的 `provider` 字段匹配，所以路由键要替换掉内置目录的 Provider id。
- pi-ai 的 `resolveProviderAuth` 对已存凭据「谁先到谁拥有 Provider」：有存储凭据就不再回退环境变量；没有存储凭据时走 `authContext.env`——账号路由必须用关闭的 auth context，否则环境变量里的同名 Key 会让已退出的账号继续可用。
- 凭据记录键 `<scope>/<id>` 两段都必须匹配 `^[a-z][a-z0-9-]*$`（`credentialKey` 抛错），这决定了路由键的字符集：用户名（中文、`@`、`.`）放不进键，键只能自动编号；键还必须是恰好两段，三段形式直接抛错。
- 官方 `GrantRecord.payload` 对宿主不透明（唯一约束是 JSON 往返），但记录的单位是「一次授权的产物」：pi-ai 按 Provider 写 OAuth 凭据、官方授权面按记录键确认登录已提交、变更事件只带记录键——同 Provider 的多个账号共用一条记录会让这三处互相干扰，所以一个账号一条记录。
- pi-ai 写入的 OAuth 凭据只有令牌及刷新所需字段（Copilot 另有 `enterpriseUrl`），没有可读的用户名；只有智谱的 ZCode 登录返回 `profile.name`。
- `import.meta.resolve` 的双参形式在没有 `--experimental-import-meta-resolve` 时被忽略；pi-ai 的 exports 只有 `import` 条件，`createRequire().resolve` 解析不到——定位宿主那份 pi-ai 只能走 `findPackageJSON` + 读 exports 映射。宿主用标准 Node 解析加载插件，发布安装里两份 pi-ai（宿主的与插件自带的）并存是常态。
- ZCode 的登录是轮询式：`POST /api/v1/oauth/cli/init` 带随机 poll_token 换 `flow_id` / 授权地址 / 服务端时钟，随后 `GET /api/v1/oauth/cli/poll/<flow_id>` 用同一个 poll_token 轮询到 `ready`；flow 寿命 300 秒，过期以服务端 `code 3004` 为准；响应体携带凭据，错误消息不能带正文。
- 智谱业务接口：`getCustomerInfo` 要裸 `Authorization: <token>`（带 `Bearer` 会被判登录失效），`api_keys` 列表在 bigmodel 域用裸令牌、在 zai 域用 `Bearer`，`access_tokens` 一律 `Bearer`；成功码有 `200` / `0` / `'200'` / `'0'` 四种写法；三步的载荷都在 envelope 的 `data` 里。
- 智谱两个 coding 端点都存在 OpenAI 兼容的 `GET /models`（未鉴权探测返回 401 而非 404），响应形状以真实账号验收为准。
- OpenCode Console 的设备授权端点实测（2026-12）：`POST /console/auth/device/code` 接 JSON 体（`client_id` + `supports_org_scope`），返回标准 RFC 8628 形状；`verification_uri_complete` 是相对路径，按 `${server}/` 解析且必须同源（官方实现明确拒绝跨站授权链接）；`POST /console/auth/device/token` 按 grant_type 轮询 / 续期，错误以 `{error}` 返回（`authorization_pending` / `slow_down` / `access_denied` / `invalid_grant`），`slow_down` 每次把间隔加 5 秒。默认 server 是 `https://opencode.ai/console`（官方 CLI 允许 `OPENCODE_CONSOLE_SERVER` 换，本插件按账号把 server 存进信封）。令牌响应可带可选 `org_id`（可为 null），续期也可能返回新的 `org_id`；官方连接器用 `/api/orgs` 把它对到工作区，插件不得把空值当工作区。
- 官方 `@opencode/console` 连接器对 DSH 的集成把 Console 登录态的 access token 直接当 API key 解析给模型层（凭据解析返回 `f.access`）——opencode-go 的模型请求用登录态令牌即可，无需另建 Personal API key；端到端验收仍须实测。
- OpenCode Go 用量是官方能力：OpenCode 的 `packages/core/src/usage-limits.ts` 用同一 OAuth access token 或 API Key 请求 `${origin}/zen/go/v1/usage`，Console 登录态必须带 `x-opencode-org-id: <workspaceID>`；响应 `usage.rolling` / `weekly` / `monthly` 各带 `status`（`ok` / `rate-limited`）、`percent`、ISO `resetsAt`。`403` 表示该工作区 / 成员没有 Go 订阅，不等于登录失效；`401` 才走强制续期并只重试一次。月度窗口按计费周期重置，不是固定 30 天，标签用独立 `monthly` 语义，不能显示成 43200 分钟。
- models.dev 不是 pi-ai 内置目录的超集，两者各有独有模型：按快照比对，Copilot 一侧 models.dev 多 9 个（mai-code-2、gpt-6.2-* 等）少 12 个（gpt-5.5、claude-opus-5、gemini-3.5~3.7-flash 等），智谱 coding plan 少 glm-4.6v、glm-5.3-highspeed；两者都有的模型推理档位也不一致（pi-ai 按端点把个别档位显式置 `null`：Copilot 的 claude-fable-5 不能关闭思考、mai-code-1.1-flash 不开放 xhigh / max；models.dev 给的是厂商口径）。清单成员、模型信息、协议族 / 端点与档位现以 models.dev 为准，pi-ai 仅提供协议实现模板与兜底。
- pi-ai 的档位表约定：`getSupportedThinkingLevels` 把显式 `null` 当不支持，`xhigh` / `max` 必须显式映射才算支持，其余档位缺省（未写）即支持；`off` 的映射值是线上值（`none`）。宿主 `dsh-llm-pi-ai` 自带同一函数的副本，用它算模型选择器的档位，且 `reasoning: false` 的模型整个推理控件都没有——这就是按模板合成、写死 `reasoning: false` 的模型没有推理强度的原因。`MODEL_THINKING_LEVELS` 常量没有从包入口导出，本地表只能按 `keyof ThinkingLevelMap` 校验。
- pi-ai `openai-completions` 的 `thinkingFormat: 'zai'` 只在 `compat.supportsReasoningEffort` 为真时才把映射后的档位放进 `reasoning_effort`：模板带 `supportsReasoningEffort: false` 时给合成模型编档位表只会得到一个无效控件。
- models.dev 混有非对话模型（xAI 的 grok-imagine 图像 / 视频、OpenAI 的 embedding / image）：`type` 缺省即对话模型，显式类型里只有 `chat` 可用；输出模态必须只有 `text`。
- 官方 `discoverModels` 对带 `provider` 且安装目录有模型的 route 直接以注册表回答、不访问 endpoint——所以账号路由的清单只能由本插件自己拉取并经 `piProvider.getModels()` 注入。
- 宿主给第三方路由的名字是注册那一刻定下的单个字符串（`LlmProviderInfo.name`，官方 `prepareRoutes` 只在注册 / `replace` 时读 `providerInfo()`），模型选择器原样显示；宿主只对自己的 `deepseek-account` 按词典本地化，没有可覆盖分组标签的插槽，宿主侧也没有语言服务（`ctx.locale` 只存在于 client 包）——第三方路由名要随界面语言，只能 client 上报语言、Host 换名后 `replace`。
- pi-ai 给 Provider 起的是 API 目录名（如 `zai-coding-cn` 叫 Z.AI Coding CN、`kimi-coding` 叫 Kimi For Coding），不适合订阅场景；智谱国内（models.dev `zhipuai-coding-plan`，open.bigmodel.cn）与国际（`zai-coding-plan`，api.z.ai）是智谱 / Z.ai 两个品牌，不能混用。
- 官方 web seam 的 provider `id` 是能力内唯一的自由字符串（注册 / 注销各自发 `web/providers-changed`，设置页下拉动态刷新）；`title` 是单字符串快照、插件 provider 无多语言路径，界面语言变化要注销重注册；`available()` 必须廉价且不发网络；`ready` 缺省即就绪，按账号签发 PAT 的失败留给调用时报错。
- 智谱 `web_reader` 实测（2026-12-23）：新 URL 首次抓取会间歇返回工具结果 `isError=true`，文本是 `MCP error -500: 500 Internal Server Error: "{"error":{"code":"1234","message":"网络错误，错误id：...，请稍后重试"}}"`；同一 URL 立即重试（同一 MCP 会话）常以数百毫秒命中缓存成功——8 个新 URL 中 4 个首次失败、首次重试全部恢复。不能按 URL / 鉴权 / 参数问题处理，也不能无限重试（宿主网页工具默认总预算 30 秒）；插件只重试一次，等待 200ms 且尊重取消信号。
- 智谱 `web_search_prime` 实测（2026-12-23）：内容安全拒绝是工具结果 `isError=true`、`MCP error -400` 加 `contentFilter` 的 `code 1301`；同一 query 连续 3 次均失败、换 query 可成功，重试无益。宿主 `@deepseek-ai/dsh-tool-web` 对一次 `web_search` 的多个 `queries` 并发执行，任一 query 失败即取消其余并整体抛错——一个被过滤 query 会表现为整批搜索失败。
- 默认推理档的两个语义层不要混：`LlmModelInfo`（listModels）没有 `reasoning` 字段，选择器的默认档来自 `resolveModel` 的精确路由信息；pi-ai 把不带 effort 的请求当 `off`，不经选择器的路径（预设直连模型的 agent）要靠 provider 级 `profile.reasoning` 兜底，而它只接受单值——异族模型组硬设会让官方 seam 大面积退回「无默认」。

## 易错点

- 订阅登录 decline 必须用官方 `AuthorizationDeclinedError`；prompt 自带 signal 的撤回必须以普通 Error 拒绝（否则后续真实失败会被误读成人的拒绝）；中继 `settle` 清理挂起问题时记 `withdrawn` 而不是 `answered`。
- **空字符串是合法应答**：prompt 契约没有必填标记，copilot flow 的「Enterprise URL，空 = github.com」靠空提交推进——登录对话框提交按钮不得因空输入禁用，`/answer` 只在缺 `value` 字段时才算形状错误。
- 账号集合以记录为准：`sync()` 期间条目会被重建，异步结果（清单加载）必须在完成时按 key 找当前条目写入，不能持有发起时的条目对象。
- 镜像快照晚于账号注册到达时清单停在 pi-ai 内置目录：`onChange` 必须 `reloadListings()`，且要等在途的加载结束再重跑，否则并入的是旧快照的结果。
- 模型列表接口返回空 id 列表、与目录对不上（过滤后为空）或接口失败不是「账号没有模型」：必须回退到目录成员，否则账号会凭空失去全部模型。
- 路由冲突要按账号记账并在成功注册时清掉；只记不清会让释放路由键后的账号一直显示冲突。
- 没有留下记录的登录尝试（取消 / 失败）要释放它预订的路由键与登录流程，否则 `ctx.authorization` 里会积累不存在账号的 flow。
- 路由名会随记录变化（重新登录换成别的账号）：`commitRoutes` 对已注册的路由默认不重建，名字变了必须显式 `replace`；仅令牌轮换不能触发重新注册。
- web provider 的对账在 `applyRecords()` 与 `setLanguage()` 两处触发，不在 `retryConflicts()`（账号集合没变）；对账目标按路由键排序，注册顺序才稳定。注册失败只记日志、本对不入册，下次对账重试；fetch 侧注册失败要回滚已注册的搜索侧，不能留半对。
- 面板的操作反馈（退出失败等）与「目录不可达」共用一个错误区：目录加载成功只能清掉后者，否则操作失败的原因会被随后的目录刷新立刻抹掉。
- Host 补的登录提示只有宿主语言，仍须带 `hint` 并保留 Provider 原始说明；SignInDialog 按 `notice.url` / `code` 与问题结构组织本地化操作文案，不再把长 URL 或冗长英文说明直接铺进正文。
- 长 OAuth URL 不放在可见文本节点里：授权卡只显示主机名，完整链接只进入 `href` 与复制值；卡片、文本与控件统一 `min-width: 0` / `max-width: 100%`，用户可换行文本用 `overflow-wrap: anywhere`，否则 720px 弹窗会出现横向滚动条。
- 界面语言切换后只改 profiles 不够：注册表里的名字是注册时的快照，必须 `replace` 已注册的路由。client 上报失败不能记为已上报，连接重建（Host 可能已重启）要重新上报；宿主刚启动、浏览器连上来之前选择器先显示英文名，多个浏览器语言不同时后到者胜。
- `@earendil-works/pi-ai` 的版本须与宿主自带版本精确对齐（0.4.0-rc.1 为 `1.11.0`）；`^1.11.0` 在更新 registry 上可能解析到 1.12.x，与宿主打包的 1.11.0 存在 Provider 类型品牌字段差异，类型检查会直接失败。两份 pi-ai 的内置目录也可能不同；`PiAiProvidersModule` 只在运行时用到 `builtinModels`。
- 智谱 PAT 缓存以登录令牌为键：令牌更换（重新登录）后不复用旧位置；`AUTH` 失败要立即作废缓存；距过期不足 120 秒即重新签发。
- pi-ai 的 ChatGPT OAuth（`openai`）在登录时要求 `LoginOptions.getDeviceId` 返回安装实例 UUID，缺省会在发起授权前直接失败；UUID 必须持久化并跨登录、重启复用。
- pi-ai 的 OpenAI Responses 实现用 `model.provider === "openai"` 且 baseUrl 为 `https://api.openai.com/v1` 判断 ChatGPT 订阅令牌。第二个账号的路由键是 `openai-2`，交给协议实现前不还原 Provider id 与端点就会被当成 API Key 处理。
- 新版 Sign in with ChatGPT（`openai`）的 access token audience 是 `https://api.openai.com/v1`，只带 `chatgpt.tokens.use.direct`，没有 ChatGPT 账号 / 工作区标识，OpenAI 官方文档也只提供前往 ChatGPT「设置 → 用量」的链接，没有配额查询 API。Magpie 的 `chatgpt_api.go` 明说该凭据读不到套餐用量，它只复用同一账号另一次旧 Codex 登录的读取；Orca 同样读 `.codex/auth.json` 的 access token 与 account id。因此不得拿新版 token 请求 `chatgpt.com/backend-api/wham/usage`，也不得为了显示额度读取用户其他工具的 Codex 登录态。
- 支持的账号 Provider 由显式白名单固定：pi-ai 升级后新增的 OAuth Provider 不会自动出现在添加账号列表；已排除的旧 `openai-codex`、`meta`、`radius` 不因升级重新出现，改白名单与目录映射时须同步测试与文档。
- 智谱用量的降级判据是传输类失败：`fetchZhipuQuota` 遇 fetch 抛 TypeError / DOMException（没拿到应答）原样抛出交服务层降级；拿到应答后的失败（JSON.parse 的 SyntaxError、响应超体积、`success:false`）归 `ok:false` 如实上报，不得回退旧数据。
- 用量服务的缓存判断里失败节流必须优先于成功缓存（有失败记录且节流过期就重试；降级回退的对象是缓存里的旧引用，不得回写、不得刷新成功时刻）——否则失败过后新鲜的成功缓存会短路，网络恢复后最多多等一个成功 TTL（4 分钟）才重试。
- 隐藏模型只能过滤 `AccountAdapter.listModels` 的返回值，不能从 profile 的 `piProvider.getModels()` 里删——后者同时是 `resolveModel` 与请求使用的模型清单，删掉会让已有会话与已保存的默认模型报模型不存在。目录下发的 `hiddenModels` 必须是当前清单内的有效隐藏集合（不能直接下发持久化原集），否则清单外旧 id 混进隐藏数量、面板又没有对应行可取消；失效偏好的清理只在正常清单上做，降级兜底清单下删除会让临时目录故障变成永久丢失偏好。写偏好成功后必须发 `llm/models-updated`，否则模型选择器不会重拉目录。

## 禁止事项

- 不将原始 grant 或令牌传给浏览器；面板不读取、不缓存、不回显 API Key / PAT / 登录令牌；Host 错误消息不含上游响应正文。
- 路由冲突不得静默改名或抢占其他适配器的路由键。
- 凭据键不得按用户名生成，也不得让用户为账号起名：登录流程与凭据写入在登录开始前就按这个键登记，而登录身份要到登录完成才知道；键的字符集也放不下用户名。
- client 不自带 Provider 名词典：模型选择器里的路由名、账号行与登录弹窗必须是 Host 按界面语言取定的同一个字符串。
- 模型信息（名称、容量、输入、推理）、协议族 / 端点与推理档位在 models.dev 有数据时不得回退用 pi-ai 的定义覆盖；pi-ai 只提供协议实现模板与 models.dev 无数据时的兜底。只凭模型列表接口出现、目录里没有的模型不进清单（没有元数据）；缺少 reasoning_options 时不得从模板外推档位表。
- Copilot 企业域名不能默认为 github.com，必须明确不支持。
- 未公开接口（Copilot / ZCode 登录 / 智谱业务接口）响应变化时，禁止退回猜测数据——面板明确报告错误。
