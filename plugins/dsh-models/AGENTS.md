# @weilence/dsh-models

订阅账号插件：用户经网页登录订阅型 Provider（pi-ai 自带 OAuth，或智谱的 ZCode 浏览器授权），host half 在运行期把账号注册为 `ctx.llm` 路由并注入模型清单；client half 提供设置页「订阅账号」面板与会话输入框的用量胶囊。本插件不写任何 `llm-pi-ai` 设置，官方「模型」设置页原样并存（手填 Provider 在那里配置）。

## 实现约束

- 凭据绝不下发浏览器：API Key、PAT、订阅令牌只留在 host；账号目录与登录事件流只含展示数据，Host 错误消息不含响应正文与令牌。
- 账号 = 一条凭据记录 `dsh-models/<routeKey>`，载荷是 `AccountEnvelope`（`accounts/credential-store.ts`）；账号集合以记录为准——任何变更经 `credentials/record-updated` → `sync()` 重建，不在内存里另存账号状态。
- 路由键自动编号（`<providerId>`、`-2`、`-3`…）：添加账号不让用户起名，凭据键不按用户名生成（键在登录开始前必须确定，且字符集放不下用户名）；路由名 = Provider 的界面语言名 + 括号后缀（登录用户名优先，没有则键后缀）；路由冲突（`DUPLICATE_ADAPTER`）按账号报告原因，禁止静默改名。
- 登录一律走官方 `ctx.authorization`（`registerFlow` + `begin`）：decline 必须用官方 `AuthorizationDeclinedError`；prompt 自带 signal 的撤回必须以普通 Error 拒绝；空字符串是合法应答（提交按钮不得因空输入禁用）。
- 智谱账号的请求鉴权是项目 PAT（`zhipu/project-token.ts`）：同时供给官方适配器的 `resolveApiKey` 与 pi-ai 的 `apiKey` 选项（缺任一侧请求都会判「未配置」）；PAT 只缓存在内存，鉴权失败（`AUTH`）即作废。
- 账号清单以 models.dev 目录为准（只留文本输出、非 deprecated 的对话模型），有模型列表接口的 Provider 再经 `/models` 过滤——接口只做过滤、失败或过滤后为空即不过滤；pi-ai 认识的模型沿用 pi-ai 的协议定义与档位表，不认识的按同族内置模型为模板合成，档位只按 models.dev 的 effort 值、以 pi-ai 的档位表约定推导。
- 账号路由的 Provider 对象必须来自宿主 `dsh-llm-pi-ai` 实际依赖的那一份 pi-ai（`accounts/pi-ai.ts` 的加载链）；插件的 `@earendil-works/pi-ai` 版本须与 catalog 对齐。
- 路由显示名以 Host 为唯一来源并随界面语言：名字表在 `accounts/names.ts`，client 启动 / 语言切换 / 连接重建时上报界面语言，Host 换名后 `replace` 重注册（重新登录换成别的账号时同样）；client 不自带 Provider 名词典，账号行与登录弹窗只显示 Host 下发的字符串。
- Host↔client 传语义不传文案：Host 补的登录提示带 `hint`（`openLink` / `enterCode`）由 client 按词典渲染，Provider 自带的说明原样展示，Host 原因用 `{text}` 原样展示。

## 文档

- [docs/spec.md](docs/spec.md)：功能与行为规格——插件定位、结构导览、账号模型与凭据契约、HTTP 面与 wire 契约、登录流程、路由注册与命名、模型清单、智谱 PAT 链、用量适配与展示语义，文末「取舍」节记录已拍板决策与理由。
- [docs/traps.md](docs/traps.md)：陷阱——实证事实（行为的背后成因）、易错点、禁止事项。
- [docs/tests.md](docs/tests.md)：测试地图——每块测试覆盖什么、如何运行。
- [README.md](README.md)：面向用户的功能说明与安装步骤（只读，不承载内部规格）。
