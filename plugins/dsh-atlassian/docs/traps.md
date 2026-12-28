# docs/traps.md — 陷阱

本文件承载实证事实、易错点、禁止事项与事故记录：漏看会写错代码或误判行为的部分。行为规格见 [spec.md](spec.md)，人拍板的取舍见 [decisions.md](decisions.md)。

## 实证事实（远端 API 现状）

- Jira Cloud 搜索走新端点 `/rest/api/3/search/jql`（旧 `/search` 已被 Atlassian 移除），且不保证返回 `total`——截断判定在 total 缺席时改看 `nextPageToken`。
- Jira 评论端点默认最旧在前，且没有按作者过滤的服务端参数——只能用 `orderBy=-created` 从最新往回逐页扫描（`startAt` 翻页、扫描上限 200 条防机器人刷屏拖垮），排除名单在扫描时过滤。
- Confluence 检索必须 v1（`/rest/api/search`，cloud 带 `/wiki`）——v2 尚无等价检索面。
- Jira 流转列表的 `fields`（含 `expand=transitions.fields`）只是屏幕配置提示，不能当作 POST 可否带字段的依据；实测列表为空时带 `fields` 的 POST 仍可 204 生效。不要因 `hasFieldScreen: false` 拒绝请求。
- Jira 字段级错误在响应 `errors` 映射（如 `Field 'resolution' cannot be set. It is not on the appropriate screen`），不在 `errorMessages`；`statusError` 必须把两者原文透出。
- Jira 的流转（204）与字段更新（204）成功时没有 JSON 体：REST 层不能对空 body 直接 `response.json()`；否则成功写会被误报告成解析失败。
- Jira Cloud ADF 与 Server wiki markup 是写方向的两套正文；`jira_add_comment` 必须按 `site.kind` 分支，不能把 ADF 发给 Server。

## schema 与产物链路

- 宿主统一 schema DSL 的 object 节点**必须显式 `additionalProperties`**；`required` 编写时是每个属性上的注解，defineTool 归一化后在 output.schema 里变成键名数组；产物类型由 schema 推断，execute 返回 `JSON.parse(JSON.stringify(x))` 的 any 恰好对齐推断与 JsonValue 双重要求。
- 宿主管道对工具产物按 output schema **强校验**，缺字段整个调用直接失败（事故记录：`missing required property "value.site"` 即 jira `issue()` 曾漏 `site`）；client 的返回值必须逐字段满足 schema；tools 单测的形状走查器是防漂移护栏，新增工具必须把 execute 产物纳进去。

## 易错点与禁止事项

- **InjectFace 是扁平合入 props 的**：`const { store, t } = props`，不存在 `props.inject`。
- storage 正文里的 CDATA 被 `<[^>]+>` 剥标签正则吞掉，stripTags 前必须先解包。
- rest 软超时与调用方取消合流时，取消要原样抛 AbortError——包成 HttpError 会破坏宿主管道的 ABORTED 语义（行为定义见 [spec.md](spec.md)「结构导览」`src/rest.ts`）。
- `agent.steer(createUserMessage({ content, source: { kind: 'user' } }))` 是命令提交模型的唯一通道（`dsh-plan-mode` 先例）；`agent.inject` 不唤醒 agent。
- 命令 handler 禁止网络调用（强制约定见 [spec.md](spec.md)「强制约定」，取舍理由见 [decisions.md](decisions.md)）。
- 附件下载链路易漏点：`issue()` 的 fields 要显式带 `attachment`（同 description 的裁剪语义）；附件 id 无项目键线索，多站点时 `site` 参数要显式传（fail explicitly）。
- 写操作不能对宿主无条件返回 `ask`：`approval: never`（完全权限预设）会把每个 `ask` 直接判 `rejected`，模型看到的“用户拒绝”实际是宿主自动拒绝。插件按 `approval.overrideOf(session) ?? config.policy ?? 'ask'` 判定：`ask` 才申请审批，`never` 放行；站点 `allowWrites` 缺省关闭仍由工具体内校验。
- 写请求的 path 必须先用 URL 归一化再检查 origin / base path，并额外检查解码后的路径防止 `%2e%2e` 越过上下文路径。
- 写成功后的读回失败（如缺读权限）不等于写失败：必须显式返回 `verificationError` 并说明写已成功，否则模型会重试造成重复写入。
- 站点开关的 UI 只在 `allowWrites === true` 时落字段；不要往 `SiteDraft` 里落 `allowWrites: false`，避免与「未配置＝关闭」双口径。
- 工作区关联的 cwd 依赖 Web 客户端上报，勿改成猜进程 cwd——与 dsh-mcp 工作区档同前提（客户端未连时的回落行为见 [spec.md](spec.md)「站点与凭据模型」）。
- 「测试连接」与工具走同一 client 构造（入参已归一的 `ProductSite`），别在路由里单独拼 URL；Server / DC 两个应用的令牌不通用，别跨产品复用。
- 卡片界面文案必须走宿主 locale 并同步 zh / en（取舍见 [decisions.md](decisions.md)；词典机制见仓库根 [docs/i18n.md](../../../docs/i18n.md)）；业务事实走 `presentationMeta` 的语义字段，不存预拼标题。`presentationMeta` 形状变更要同步 host 投影、client kind / action 守卫与单测（旧记录缺字段应回落工具原文）。
- devDependencies 的 `@deepseek-ai/*` 平台包即使有运行时值导入（`defineTool` / `createUserMessage`）也只声明在 devDependencies——宿主运行期供给，与 dsh-subscriptions 的 `dsh-web` 同例（平台包外置规则见仓库根 [docs/architecture.md](../../../docs/architecture.md)）。
