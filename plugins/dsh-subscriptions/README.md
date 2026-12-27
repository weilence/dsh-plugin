# @weilence/dsh-subscriptions

DSH web 插件：侧栏工作区列表上方新增「订阅账号」入口，点开即主区的账号面板，像官方 DeepSeek 账号一样**登录即用**——在网页登录订阅型 Provider 后，账号及其可用模型自动出现在会话的模型选择器，不需要手填 Provider / 模型 / 密钥。支持 GitHub Copilot、ChatGPT、Claude Pro/Max、OpenRouter、Kimi Code、xAI 的订阅登录（pi-ai OAuth）、智谱 GLM Coding Plan（经 ZCode 的浏览器授权）与 OpenCode Go（经 OpenCode Console 的设备授权），同一 Provider 可以登录多个账号。添加账号的列表只列出这些明确支持的 Provider，不随 pi-ai 升级自动收录其他 OAuth Provider。国内智谱账号同时为官方「网页搜索与获取」页各提供一对联网搜索 / 网页阅读 provider（原 `@weilence/dsh-zhipu-tools` 的能力已并入本插件）。

API Key 型 Provider 的手填配置仍由官方「模型」设置页承担。

## 功能

**「订阅账号」面板（侧栏入口 `sidebar.panellist` + 主区页面 `main`，id `dsh-subscriptions`）**

- **添加账号**：从可登录的 Provider 里选一个，不需要给账号起名；提交后在登录对话框里完成授权。对话框按「等待状态 → 授权操作 → 待回答输入」分层：浏览器授权卡只显示域名，提供打开授权页面与复制完整链接；设备码卡单独展示设备码并可一键复制；回调地址与授权码的输入提示随宿主语言。长 OAuth 链接不会铺在正文里，也不会产生横向滚动条。需要回答的问题（如选择登录方式、填写企业地址）在同一对话框内完成。智谱账号固定为「在浏览器里登录智谱并完成授权」。
- **账号行**：展示路由名与模型数；点击行头展开该账号的模型表（名称 / ID、上下文、最大输出、输入模态、可选推理档位）。models.dev 目录不可用时以警示说明暂用内置目录。操作：**重新登录**（换账号或令牌失效）、**刷新模型**、**退出登录**（需确认；固定到该账号的会话在重新登录前无法继续对话）。
- **隐藏不需要的模型**：展开模型表，对某个模型点「隐藏」；隐藏后它不再出现在聊天的模型选择里（`/model`、子智能体模型选择等读取模型目录的入口同样不显示），不影响已选择它的会话或显式引用。隐藏按账号路由保存，重启、重新登录后仍保留；在表里点「取消隐藏」或「全部显示」即可恢复。同一模型在其他账号上不受影响。模型列表正常刷新后，已不在清单中的旧隐藏偏好会被清理（降级兜底期间保留）。
- **路由与模型**：登录成功后账号成为一条模型路由，模型清单自动注入模型选择器。智谱账号的路由名带登录用户名（「智谱 GLM Coding Plan (用户名)」），没有用户名的账号（Copilot 等 OAuth 账号）用序号区分（「GitHub Copilot (2)」）。退出登录即移除路由，不写任何配置文件。
- **默认推理档为最高档**：账号模型的推理强度默认取该模型支持的最高档（智谱 glm 全系为 Max、Claude 为 High、GPT 系为 Xhigh/Max），不再是「Default」（宿主语义里 Default = 不带推理请求）。可在模型选择器里按会话改选，显式选择优先于默认。
- **多账号**：同一 Provider 可以登录多个账号，靠登录身份区分，各自独立登录、独立退出；会话的模型选择器按账号分别列出。添加第二个智谱账号前，先在浏览器里切换智谱的登录态（或用无痕窗口），否则授权的仍是当前账号。
- **网页搜索与获取（仅国内智谱账号）**：每个 `zai-coding-cn` 账号自动提供一对 provider（id `zhipu-search:<路由键>` / `zhipu-fetch:<路由键>`），在官方「网页搜索与获取」设置页点名即用，下拉标题带账号标识（登录用户名优先，与模型路由名同一套规则），消耗该账号 Coding Plan 的搜索 / 阅读额度。登录即出现在下拉、退出登录即消失；国际 `zai` 账号的 MCP 端点未验证，暂不提供。

**会话输入框用量胶囊**

- 当前会话选择账号路由的模型时显示对应入口：智谱 GLM Coding Plan、GitHub Copilot、OpenCode Go 显示真实额度胶囊，始终只有圆环进度与一个百分比数字，取该订阅窗口里周期最短者的**剩余**百分比（智谱为 5 小时窗口，Copilot 为高级请求额度，OpenCode Go 为 5 小时窗口）。点击展开详情：窗口按 1–3 列自适应展示各窗口的剩余百分比，重置时间在其右侧同一行（24 小时内显示时刻，24 小时外只显示月日），有剩余额度时仍显示剩余值，并可手动刷新；OpenCode Go 同时展示 5 小时、每周、每月窗口。仅向 Host 查询，浏览器不接触凭据；查询失败在详情中展示实际原因。
- ChatGPT 的新版登录凭据没有额度查询权限，因此不显示猜测数字：胶囊改为「用量」入口，点击说明原因并提供打开 [ChatGPT 官方用量页](https://chatgpt.com/settings/usage) 的链接，不请求用量接口。国际 Z.ai 等没有额度接口也没有官方入口的 Provider 不显示胶囊。

**一次性反馈**：登录成功 / 退出登录 / 刷新模型的结果以 Toast 显示在壳层常驻位置，不随面板或对话框关闭而丢失。

### 支持的 Provider

| Provider                                      | 登录方式                  | 模型清单                                          | 用量                         |
| --------------------------------------------- | ------------------------- | ------------------------------------------------- | ---------------------------- |
| 智谱 GLM Coding Plan（国内，`zai-coding-cn`） | ZCode 浏览器授权          | 模型接口 id 定成员，models.dev 取信息             | 5 小时 / 每周 / 工具调用额度 |
| Z.ai GLM Coding Plan（国际，`zai`）           | ZCode 浏览器授权          | 模型接口 id 定成员，models.dev 取信息             | —                            |
| GitHub Copilot                                | pi-ai OAuth（设备码）     | 模型接口 id 定成员，models.dev 取信息             | 套餐高级请求额度             |
| ChatGPT（`openai`）                           | pi-ai OAuth               | models.dev 目录                                   | 仅官方用量页入口             |
| OpenCode Go（`opencode-go`）                  | OpenCode Console 设备授权 | 模型接口 id 定成员，models.dev 取信息             | 5 小时 / 每周 / 每月额度     |
| Claude Pro/Max、Kimi Code、xAI、OpenRouter    | pi-ai OAuth               | models.dev 目录；xAI / OpenRouter 先取模型接口 id | —                            |

ChatGPT 使用 pi-ai 的 **Sign in with ChatGPT** OAuth：登录时以持久化的安装实例 UUID 标识当前宿主，授权后访问 OpenAI Responses API。该令牌只授权推理，不包含套餐额度查询接口；旧版 Codex OAuth（`openai-codex`）以及未纳入支持范围的 Meta、Radius 均不再出现在添加账号列表中。

模型清单分层取数：有模型列表接口的 Provider（智谱、Copilot、OpenCode Go、xAI、OpenRouter）先用账号凭据取接口返回的 id 列表，再按 id 从 models.dev 查模型信息；没有该接口的 Provider 直接使用 models.dev 目录（只收文本输出的对话模型，剔除已标记 deprecated 的条目）。只要 models.dev 有模型数据，模型的名称、容量、输入模态、推理标记、推理档位、协议族与端点都取目录（协议族按其 npm 字段映射、端点取 api）；pi-ai 内置模型只提供协议实现模板（同协议族同 id 模型优先，否则按同族模型的协议合成，如 Copilot 的 mai-code-2、智谱的 glm-5.4）；仅 models.dev 暂不可用或目录没有可用对话模型时整体回退 pi-ai 内置目录并提示降级。

Provider 的名字随界面语言：账号列表、登录弹窗与模型选择器显示的是同一个名字（中文界面「智谱 GLM Coding Plan」，英文界面「Zhipu GLM Coding Plan」）。宿主刚启动、页面连上来之前，模型选择器先显示英文名。

### OpenCode Go 的凭据链

OpenCode Go 是 OpenCode Console 的订阅（订阅后按用量吃开放权重模型）。登录走 Console 的设备授权（与官方 `@opencode/console` 连接器同一协议、同一 client id）：点「添加账号」后浏览器打开 Console 登录页，批准后本侧按 RFC 8628 轮询到 access / refresh 令牌，凭据自动落位——全程没有需要复制粘贴的 API Key。模型请求与用量查询共用登录态 access token（临期自动用 refresh token 续期并写回凭据记录）；登录时保存设备令牌返回的当前工作区，用量查询用同一令牌与工作区请求官方 `/zen/go/v1/usage`。旧记录没有工作区时，仅在 Console 只返回一个工作区时自动补出，多工作区需重新登录选择。

### 智谱账号的凭据链

智谱没有面向第三方的 OAuth：登录走 ZCode 的浏览器授权（与 ZCode CLI 同一协议），授权后本插件在智谱账号下创建或复用名为 `zcode-api-key` 的 API Key，并用它签发短期项目访问令牌（PAT）供模型请求与用量查询使用。令牌只缓存在宿主内存，过期或被拒绝时自动重新签发；浏览器不接触任何令牌。

### 网页搜索与获取

- **provider 随账号生灭**：账号登录（记录落盘）即在官方设置页出现对应的一对 provider，退出登录即从下拉消失；已点名的 provider 消失后 `web_search` / `web_fetch` 明确报错（`WEB_PROVIDER_CONFIGURED_MISSING`），在官方页改选或重新登录即恢复。
- **凭据为账号 PAT**：搜索 / 阅读请求与模型路由、用量查询共用同一份项目 PAT（按登录用户名区分多账号），不再支持独立的 API Key 环境变量通道——原 `dsh-zhipu-tools` 的 `ZAI_CODING_CN_API_KEY` 用法随插件删除而移除，从旧插件迁移的用户需登录订阅账号并在官方页重新点名。
- **瞬时失败自动重试**：智谱阅读 / 搜索的 5xx 网络错误会在同一 MCP 会话内自动重试一次；内容安全拒绝（1301）不重试，会明确提示改写查询或在「网页搜索与获取」设置中切换其他搜索提供方。

## 用量查询与凭据

- **智谱**：用 PAT 请求配额接口；与网页搜索 / 阅读共用同一份 PAT。
- **Copilot**：用账号的 GitHub OAuth 凭据请求 `GET https://api.github.com/copilot_internal/user`，读取 `quota_snapshots.premium_interactions` 的剩余比例、额度和重置时间。**无需配置 `COPILOT_BILLING_TOKEN`，也无需安装 Copilot CLI 或 SDK。**该接口未公开，字段、授权策略可能变化；失败时展示原因，不退回历史账单或猜测额度。当前仅支持 `github.com` 登录，不支持 GitHub Enterprise 域名。此额度不是会话／每周限额，也不得视为可计费余额。
- **OpenCode Go**：用账号的 Console 登录态请求 `GET https://opencode.ai/zen/go/v1/usage`，带工作区请求头 `x-opencode-org-id`，读取 `usage.rolling` / `weekly` / `monthly` 的已用百分比、状态与重置时间。令牌被拒时自动续期并只重试一次；当前工作区未订阅 Go 时明确提示，不显示旧额度或猜测数字；月度窗口跟随计费周期重置。

这些真实用量仅在当前会话选择对应账号的模型时轮询；Host 缓存正常结果约 4 分钟，短暂缓存失败结果，详情面板可手动刷新。参考[Copilot 套餐额度接口调研](../../docs/research/copilot-quota-implementations.md)。

ChatGPT 的新直连登录令牌只用于 OpenAI Responses API，旧的 Codex 用量接口绑定旧 OAuth 凭据，因此 ChatGPT 不查询额度、不读取其他工具的 Codex 登录态，只提供官方用量页入口。

## 安装

```bash
dsh plugin --profile <name> add @weilence/dsh-subscriptions
```

安装后重启宿主生效；宿主启用 HMR 时刷新页面即可。

宿主还需要挂载以下标准组件：

- `@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`（模型路由与 pi-ai Provider 目录）
- `@deepseek-ai/dsh-web`（`web_search` / `web_fetch` 的 provider 注册面）
- `@deepseek-ai/dsh-authorization`、`@deepseek-ai/dsh-credentials`（登录流程与凭据存储；任一缺席时面板显示「账号运行时不可用」并给出原因）
- `@deepseek-ai/dsh-storage-domain`（隐藏模型偏好与安装实例 UUID 持久化；标准 profile 的 `dsh-base` 已提供 storage 域服务）
- `@deepseek-ai/dsh-client-ui-sidebar`（侧栏「订阅账号」入口）、`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-client-ui-model-selection`、`@deepseek-ai/dsh-api-remotes`、`@deepseek-ai/dsh-client-ui-slots`

标准 DSH web profile 已包含这些组件。本插件不修改官方「模型」设置页；若在那里手填了与账号同名的 Provider（如 `zai-coding-cn`），账号行会提示路由键被占用——删除或改名手填 Provider 后账号自动注册。

浏览器回调式的 OAuth（Claude、ChatGPT、OpenRouter 等）需要宿主所在机器能打开浏览器；设备码式（Copilot、Kimi、xAI）与智谱的轮询登录不需要。远程开发场景下，前者需在宿主机器上完成授权或转发回调端口。
