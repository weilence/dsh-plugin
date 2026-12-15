# @weilence/dsh-mcp

DSH web 插件：在官方 Plugins 页「Connectors」标签的动作区增加**「JSON 导入」**按钮——粘贴业界标准 MCP 服务器 JSON，预览解析结果后逐台导入为 Connectors 自定义 MCP 服务器（官方 `connectors` Remote 写 profile patch 行，写入即挂载，无需 HMR / 重启）。

## 功能

- **入口**：Connectors 页首标题行动作区（官方「导入」「Add an MCP server」按钮之前）。Connectors 捆绑包未启用时不出现本入口。
- **粘贴解析**：支持 `{"mcpServers": {...}}` 包装、`{"名称": {...}}` 直接映射与单个服务器对象（名称从 command / URL 自动推导）三种等价写法；stdio 与 streamable-http 两种传输形态，`type: sse` 归一为 streamable-http 并备注。
- **导入前预览**：逐台展示传输形态与端点；转换备注（被忽略的键、自动命名、SSE 弃用）；问题清单（名称非法、缺 command / url、`${PLUGIN_ROOT}` 占位符）；名称冲突预检（与现有服务器或粘贴批内重名，按官方凭据引用前缀归一判定）；官方保存校验会拒绝的静态形态（空键名、`__jsExpr` 保留键、非法 url）提前提示。
- **逐台写入**：每台写入前先从官方服务器列表流取当前 revision（乐观并发，与官方 Connectors 页同源），再经 `connectors.saveServer` 新建 `mcp-server-<名称>` 行——官方做行 schema 校验、凭据处理并立即挂载；一台失败不影响其余，失败原因（官方拒绝原文）逐台展示在结果清单里。
- **导入进行中不可关闭弹窗**：官方无法中止写入，结果只在此弹窗展示。

## 映射与限制

- 官方 ServerDraft 形态固定，JSON 里官方行写不进的键（`disabled`、`toolCallTimeoutMs`、`failOnStartupError`、`reconnect` 及其他未知键）**忽略并逐键备注**，不静默丢弃。
- `auth` 固定为 `none`：不从 JSON 猜测鉴权形态；`Authorization` 头作为普通 header 原样落行（官方校验在无鉴权形态下放行），headers / env 值明文进 patch 行（与粘贴来源一致）。需要凭据引用化或 OAuth 的服务器，导入后到官方表单里编辑。
- 名称沿用官方约束 `^[A-Za-z0-9_-]{1,32}$`，决定模型侧工具名前缀 `mcp__<名称>__*`。

## 从 0.1.x 迁移

0.1.x 的「MCP 管理」侧栏面板（两份 `.mcp.json` 的查看 / 编辑 / 动态挂载）已移除；磁盘上已有的 `~/.dsh/mcp.json` 与 `<工作区>/.mcp.json` 原样保留、不再被读写，也不再自动挂载。要迁移其中的服务器：复制文件内容 → Connectors 页「JSON 导入」粘贴导入。注意迁移备注里被忽略的键（如 `toolCallTimeoutMs`、`reconnect`）如仍需要，导入后在 profile patch 里手工补回。

## 前置条件

- 官方 Connectors 捆绑包已启用（`remote.connectors` Remote 在位）。
- profile 能保存自定义服务器：configuration editor、plugin manager、credentials 与 MCP manager 四个服务齐备；不满足时弹窗内明确提示。

## 安装

```bash
dsh plugin --profile <name> add @weilence/dsh-mcp
```

安装后重启宿主生效；宿主启用 HMR 时刷新页面即可看到 Connectors 页动作区的「JSON 导入」按钮。
