# dsh-prompts 测试地图

本文件承载 dsh-prompts 的测试地图：每个测试文件覆盖什么、如何运行。分层与运行约定见根 docs/testing.md。

- `test/host.test.ts` 是本插件唯一测试文件：假 `ctx` / `webServer` + fake req/res 桩走完整请求-响应链路（范式见根 docs/testing.md），分「全局档」「工作区档」两组；context 不提供 `systemPrompt` 服务——插件若回退到段注入会直接失败。
- 全局档组覆盖防跨站、并发冲突与文件读写：读取不存在文件与新建 / 编辑往返（目标为 `$DSH_HOME` 下 `AGENTS.md`）；旧版本覆盖外部更新与重复创建返回冲突；拒绝符号链接及读取失败时的误覆盖；拒绝跨站请求、无自定义头的写请求、畸形请求体与非法 `scope`。
- 工作区档组覆盖 cwd 定位与防护：按 cwd 定位 `<cwd>/AGENTS.md` 的新建 / 编辑往返且受冲突保护、全局档互不影响；非绝对路径 / 不存在的目录 / 文件路径形态的 cwd 分别按 400 / 409 / 400 拒绝，写侧同样拒绝且不递归建目录。
- 运行：`pnpm --filter @weilence/dsh-prompts test`。本包无集成测试，`test/` 保持扁平单层；提交前与发版前的整体验证按根 docs/testing.md 与根 AGENTS.md「强制约定」执行。
