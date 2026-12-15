# @weilence/dsh-prompts

DeepSeek Harness Web 插件：在设置页新增「AGENTS.md」，编辑 DeepSeek Harness 原生加载的两档指令文件——全局档 `~/.dsh/AGENTS.md` 与工作区档 `<工作区>/AGENTS.md`。文件内容由宿主的 `dsh-agent-instructions` 原生装进会话持久上下文，本插件只做编辑器，不注册任何提示词段。

## 功能

- 档位切换控件：在「全局」与「工作区（目录名）」之间选择显示和修改哪个 AGENTS.md；档位本地记忆，服务端返回的绝对路径始终展示在工具行。
- 全局档：`resolveDshHome()/AGENTS.md`（未设置 `DSH_HOME` 时为 `~/.dsh/AGENTS.md`），即用户全局指令链的第一候选，对所有工作区生效。
- 工作区档：跟随主视图会话的工作目录（`<cwd>/AGENTS.md`），cwd 事实源是官方会话列表快照，与 `dsh-mcp` 的工作区档同一机制；cwd 未定位时该选项禁用并给出原因。
- 编辑 Markdown 原文；尚不存在时直接创建。
- 保存前对照读取时的 SHA-256 版本；其他程序已修改文件时返回冲突，不自动覆盖。读取失败时停止编辑，展示真实错误。
- 工作区目录必须存在且为目录（绝对路径），写侧不递归建目录——浏览器给不出可落盘的任意路径。

## 安装

```bash
dsh plugin --profile <name> add @weilence/dsh-prompts
```

安装后重启宿主，并在 Web UI 的设置 →「AGENTS.md」中使用。

插件路由只接受预期 Host 的同源请求，写请求必须携带插件专用请求头；不接受浏览器指定的任意文件路径（工作区档只由 client 上报的主视图会话 cwd 定位）。单文件上限为 1 MiB，符号链接和非普通文件不能编辑。
