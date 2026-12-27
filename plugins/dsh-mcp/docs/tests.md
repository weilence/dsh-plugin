# dsh-mcp 测试地图

本文件承载测试地图：每个测试文件覆盖什么、如何运行；单测 / 集成的划分标准与手动执行约定见根 `docs/testing.md`。

- 运行：`pnpm --filter @weilence/dsh-mcp test`（单测；本包无集成测试——写路径全经官方 `connectors` Remote，需要运行中的宿主，不造假桩；人工验收路径：装进 profile 后在 Plugins 页 Installed 侧栏「MCP 服务器」分区的 `+` 菜单实操导入）。
- `test/unit/mcpImport.test.ts`：标准 MCP JSON 解析纯函数——三种包装形态、传输形态归一（含 sse）、自动命名、占位符、问题分流、忽略键备注、顶层 `ConfigError`。
- `test/unit/importer.test.ts`：官方 ServerDraft 映射（stdio / HTTP、auth 固定 none、headers/env 普通行）、凭据前缀归一（`a-b` ≡ `A_B`，`ab` ≠ `a_b`）、名称冲突（现有占用 + 批内重复）、静态保存风险预检（空键名 / `__jsExpr` / 非法 url）、逐台导入编排（假 Remote 面：revision 逐台现取、失败隔离、unavailable 短路、onOutcome 回调、首帧读取）。
- `test/unit/mcpStatus.test.ts`：MCP 状态映射（connected / connecting / reconnecting / waiting-credentials / waiting-authorization / closed / disabled / failed 五种原因 / 已移除深层详情）、OAuth 阶段与地址 / 错误原文、探测成功 / 两阶段失败 / 清理结果 / 请求失败、列表流订阅（逐帧回调、意外结束与抛错上报、释放调用句柄 dispose、watch 同步抛错）。
- `test/unit/importSection.test.ts`：Installed 分区快照（标题、空条目列表、`+` 菜单项触发打开请求）、语言切换后的缓存失效与订阅生命周期。
- `test/unit/importOutcome.test.tsx`：导入结果清单（结束后仅成功行带查看动作、点击回调携带服务器名、无导航服务时不渲染查看按钮）。
- `test/unit/importDialog.test.tsx`：导入弹窗收尾链路（粘贴 → 解析预览 → 导入成功 → 点「在 Connectors 中查看」后关闭弹窗并以 `server:mcp-server-<名称>` 调用官方导航）。
- `test/i18n.ts`：`makeT` 取词桩（与宿主同一种插值语义，common 词条按需快照），供单测取词断言。
