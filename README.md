# dsh-plugins

[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) web 插件集。单仓多插件：一个 git 仓库、pnpm workspace 管理，各插件独立版本、独立发布到 npm。

包名统一使用 `@weilence/*` scope（weilence.com 域名空间）；仓库目录保持不带 scope 的短名。

## 插件

| 插件                                           | 包名                          | 功能                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [dsh-atlassian](plugins/dsh-atlassian)         | `@weilence/dsh-atlassian`     | 插件详情页「Atlassian」配置面板：多站点连接 Jira / Confluence（Cloud 与 Server/DC，token 存宿主凭据库），为模型提供 JQL / CQL 检索与文档读取工具，以及受控的 Jira 写回（评论、流转、字段更新与同源 REST 长尾入口；站点级写开关 + dryRun 预览 + 宿主审批），`/jira`、`/conf` 命令直达，聊天里的工单与文档渲染为带浏览器链接的卡片                                                                                     |
| [dsh-acp-server](plugins/dsh-acp-server)       | `@weilence/dsh-acp-server`    | host-only 本地 ACP v1 桥接：外部 ACP 客户端（Dot/Orca/Zed 等）经认证的 Windows 命名管道 / Unix 域套接字与 stdio 代理连接已运行的 Desktop runtime，经真实 `sessionController`/工作区注册表新建、列出、恢复空闲会话、提示与取消，复用官方 SDK 与模型/消息投影，支持一次性审批与令牌轮换/停用（默认只开放桥接归属会话，不接管运行中会话）                                                                               |
| [dsh-git](plugins/dsh-git)                     | `@weilence/dsh-git`           | 会话视图 / 右侧栏「Git 仓库」页面（两处显示位置可在插件详情页开关，默认只开会话视图）：递归发现当前会话目录及所属工作区环境目录下的全部 Git 仓库（`.git` 目录 / `.git` 文件工作树 / 裸仓库三类判定），多仓库下拉切换浏览 GitLens 风格泳道提交图（工作区状态节点、类型徽标、搜索与引用筛选、可平铺 / 树状的文件变更清单，refs 芯片、作者、时间，spawn git log / status 只读查询）                                     |
| [dsh-gitlab](plugins/dsh-gitlab)               | `@weilence/dsh-gitlab`        | 插件详情页「GitLab」配置面板：多站点连接管理（站点名 + 根地址 + 关联工作区 + 默认站点），为模型提供一个 `glab` CLI 透传工具（mr / issue / ci / repo / api 全走 glab，认证用你自己的 glab 登录态），面板含 glab 环境探测与逐行认证测试                                                                                                                                                                                |
| [dsh-mcp](plugins/dsh-mcp)                     | `@weilence/dsh-mcp`           | Plugins 页 Installed 侧栏「MCP 服务器」分区的「JSON 导入」：粘贴标准 MCP 服务器 JSON（mcpServers 包装 / 直接映射 / 单个服务器对象），预览转换备注与名称冲突后逐台导入为 Connectors 自定义服务器（官方 connectors Remote 写 profile patch 行，写入即挂载），单台失败不影响其余，成功项可一键跳转对应 Connectors 详情；会话头部右侧「MCP 服务器」入口查看 MCP 管理器当前登记的服务器、实时状态与详情，并可逐台探测工具 |
| [dsh-subscriptions](plugins/dsh-subscriptions) | `@weilence/dsh-subscriptions` | 设置页「订阅账号」：网页登录订阅型 Provider（pi-ai OAuth：Copilot / ChatGPT / Claude / OpenRouter 等；智谱经 ZCode 浏览器授权），账号与模型清单在运行期注册为模型路由，同一 Provider 支持多账号；会话输入框按当前账号展示智谱剩余额度、Codex 限额窗口或 Copilot 套餐剩余额度                                                                                                                                         |
| [dsh-notify](plugins/dsh-notify)               | `@weilence/dsh-notify`        | 回合完成 / 提问 / 审批等待时弹系统桌面通知，前台浏览时静默；desktop 窗口恢复接口                                                                                                                                                                                                                                                                                                                                     |
| [dsh-prompts](plugins/dsh-prompts)             | `@weilence/dsh-prompts`       | 设置页「AGENTS.md」：档位切换查看、创建、编辑全局（~/.dsh/AGENTS.md）与工作区（<工作区>/AGENTS.md）两档指令文件（宿主原生加载，插件只做编辑器），通过文件版本检查避免覆盖外部修改                                                                                                                                                                                                                                    |
| [dsh-remote](plugins/dsh-remote)               | `@weilence/dsh-remote`        | 侧栏「远程开发」全局面板：经 SSH 别名 / 密码 / 密钥文件三种登录方式管理远端机上的完整 dsh web 实例——连接（内含远端部署）+ 端口转发后直接打开；表单内可先测试连通性；勾选同步 skills / MCP / 插件 / 全局指令（~/.dsh/AGENTS.md），只新增 / 覆盖，永不删除远端内容                                                                                                                                                     |
| [dsh-sessions](plugins/dsh-sessions/README.md) | `@weilence/dsh-sessions`      | 会话生命周期：对话打开时每条用户消息操作行的 ↶ 就地回退（模型上下文与视图同时撤回、文本回填输入框、日志完整保留）；侧栏「…」菜单原地跨工作区迁移（可选择目标工作区环境的目录）与迁移 Agent 预设（弹窗确认）；归档 / 恢复等日常操作由官方内置                                                                                                                                                                         |
| [dsh-skills](plugins/dsh-skills)               | `@weilence/dsh-skills`        | 侧栏「Skills 管理」全局面板：浏览官方注册表合并的技能目录，对项目 / 用户的四个标准技能根新建、编辑、删除技能文件（frontmatter 行级 round-trip，未知字段保留）                                                                                                                                                                                                                                                        |

各插件的功能、安装与配置说明见其目录内 README。

## 开发

```bash
pnpm install          # 安装依赖（workspace 全部包）
pnpm -r build         # 构建全部插件（或 pnpm --filter @weilence/dsh-notify build）
pnpm -r typecheck     # 类型检查
pnpm -r test          # 运行测试
pnpm watch            # 并行 watch 全部插件（配合宿主热载入）
pnpm format           # prettier 格式化
```

Node >= 24.22.3（对齐 DSH `engines.node` 要求）；包管理器固定为 pnpm（`packageManager` 字段 + corepack）。

仓库结构、双 half 架构与工程约定见 [AGENTS.md](AGENTS.md)。

## 发布

一仓多包，发布标签以 scoped 包名为前缀（见 `.github/workflows/publish.yml`）：

```bash
# 1. 改 plugins/<目录>/package.json 的 version 并提交
# 2. 打标签：git tag @weilence/<目录>/vX.Y.Z   （如 @weilence/dsh-subscriptions/v0.2.0）
git push origin develop --tags
# 3. CI 暂存发布（staged）→ npm stage list 查看
# 4. npm stage approve <stage-id> --otp 上线
```

新 scope 各包 v0.1.0 首发需手动 `npm publish` 一次（见 workflow 注释）；改名前不带 scope 的旧包保留在 registry，不再更新。
