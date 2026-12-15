# dsh-prompts 行为与陷阱

本文件承载 dsh-prompts 的行为与陷阱：插件定位、结构导览、实现约束、档位路由与面板交互的行为，防错提醒紧随相关条目。全仓约定不在此重复，按条内引用读根 docs/ 对应文件。

## 插件定位

- 设置页「AGENTS.md」插件：编辑宿主 `dsh-agent-instructions` 原生加载的两档指令文件——全局档 `resolveDshHome()/AGENTS.md` 与工作区档 `<cwd>/AGENTS.md`。
- 不注册任何提示词段（历史上经 `ctx.systemPrompt.section` 注入 `system-prompt.md` 的方案已删除）：AGENTS.md 由宿主原生装进会话持久上下文，插件只做编辑器，不碰系统提示词组装。

## 实现约束

- 全局档在挂载时定位一次（`resolveDshHome()` 读宿主同一 `DSH_HOME` 环境）：面板编辑的必须就是原生加载链读到的文件——不要提供独立目录配置，配置偏离会让编辑落到加载链读不到的位置。
- 工作区档只由 client 上报的主视图会话 cwd 定位（与 `dsh-mcp` 工作区档同一事实源）：cwd 必须是绝对路径且指向已存在的目录，写侧不递归建目录——否则浏览器给得出可落盘的任意路径。
- 浏览器不能直接提交目标文件路径——目标只由服务端 `scope` + `cwd` 定位，文件名固定 `AGENTS.md`。

## 结构导览

- `src/index.ts`：host half——两档 AGENTS.md 的读写桥接路由（定位、版本并发与原子写）。
- `src/client.tsx`：client half——设置页「AGENTS.md」分区：档位切换控件、cwd 上报桥、原文编辑、创建、保存。
- `src/shared.ts`：host↔client 共享的路由路径常量、档位与文件数据类型（集中惯例见根 docs/architecture.md）。
- `src/client/locales.ts`：本插件 zh / en 词典（机制见根 docs/i18n.md）。
- `src/client.module.css`：面板样式；`src/css-modules.d.ts`：CSS module 导入的类型声明。
- `test/host.test.ts`：两档路由的全部测试，覆盖什么见 [tests.md](tests.md)。
- `cordis.patch.yml`：loader 树插件行 insert；`package.json`：包清单（`dsh.client` 声明浏览器名录）——插件行与名录惯例见根 docs/architecture.md。
- `tsdown.config.ts` / `tsconfig.json`：构建与编译配置（惯例见根 docs/architecture.md）。
- `locale/zh.json` / `locale/en.json`：插件市场展示元数据（惯例见根 docs/i18n.md）；`icon.svg`：插件图标。

## 档位路由

- 两档共用 `GET /dsh-prompts/file` 与 `POST /dsh-prompts/save`：`scope` 取 `global` / `workspace`，`workspace` 另需 `cwd`（client 上报的主视图会话工作目录）；响应携带服务端定位出的绝对路径、`exists`、正文与 SHA-256 `revision`。
- 全局档目标是 `resolveDshHome()/AGENTS.md`（默认 `~/.dsh/AGENTS.md`），工作区档是 `<cwd>/AGENTS.md`——两者都是宿主 `dsh-agent-instructions` 的原生候选（全局链第一候选 + 项目链 cwd 级候选），保存后的内容进入尚未开始的模型步骤。
- 尚不存在时保存即创建；保存前对照读取时的 SHA-256 版本，其他程序已修改文件时返回冲突、不自动覆盖——旧内容不得直接落盘。
- 读取失败时停止编辑并显示实际错误，禁止覆盖写入。
- 文件不再需要时清空保存即可：缺失与空内容对宿主加载同义（候选缺失即不加载）。
- 路由只接受预期 Host 的同源请求，写请求必须携带插件专用请求头；单文件上限 1 MiB，符号链接和非普通文件不能编辑——读到这类文件按异常处理返回错误。
- 工作区档的 cwd 校验失败按可定位性区分状态码：非绝对路径 / 不是目录 400，目录不可访问 409——读写两侧同一校验，写侧永不递归建目录。

## 面板交互

- 档位切换控件常驻工具行：全局档标出 `~/.dsh`，工作区档带目录名；切换即重读编辑器，档位写 localStorage 本地记忆（缺省回全局档）。
- 工作区 cwd 未上报（会话快照过渡期）时不清档位：编辑器禁用并显示原因，cwd 到位即恢复。
- client half 不设刷新与删除入口：分区每次挂载即重新读取，重开设置页即重试；scope / cwd 变化即重读。
- 一次性成功通知走 shell.overlay 常驻显示点（共享套件 `ResidentNoticeToast`），错误反馈行内常驻（细则见根 docs/panel.md）。

## 文档索引

- [docs/tests.md](tests.md)：测试地图——测试覆盖与运行方式。
- [README.md](../README.md)：面向用户的功能与安装文档（内部规格不写进 README）。
