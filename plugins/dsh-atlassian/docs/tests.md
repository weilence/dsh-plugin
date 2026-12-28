# docs/tests.md — 测试地图

本文件承载测试覆盖与运行方式。单测 / 集成测试的划分标准与运行约定见仓库根 [docs/testing.md](../../../docs/testing.md)；本插件的测试注入点见 [spec.md](spec.md)「结构导览」（`fetchImpl` 参数、`options.attachmentsRoot`）。

## 运行方式

- 单测：`pnpm --filter @weilence/dsh-atlassian test`（166 例）。
- 集成测试手动执行：`pnpm --filter @weilence/dsh-atlassian test:integration`。

## 单测覆盖

- markup：转换与截断。
- markdown：写方向 Markdown → ADF / wiki markup（标题、列表、引用、代码块、行内标记）；未闭合围栏显式失败。
- write-safety：URL 归一化与同源 / base path / 编码路径拦截、请求体上限、`allowWrites`、宿主审批判定（`ask` 询问 / `never` 放行）。
- commands：命令语法与 steer 文本。
- sites：凭据引用派生（cloud / server 两套）。
- 草稿校验：按 kind 分形（交叉字段拒绝、评论过滤名单归一）；`chooseSite` 选站顺序（工作区 / 项目键 / 默认）与 manager 的 cwd 状态。
- rest：认证头与错误映射（ProductSite 入参）、Jira `errors` 字段级原文、204 空响应、通用请求 32 KiB 截断。
- attachments：附件缓存层——文件名消毒 / id 前缀路径 / tmp+rename 落盘。
- jira / confluence client：假 fetch 捕获 URL / init / 响应；jira 评论用分页感知假 fetch 模拟 `orderBy` / `startAt` 语义；附件元数据与二进制下载断言认证头；附加 fields、详情新字段、transitions、versions、transition / update 写请求。
- tools execute：假 deps + stubGlobal fetch——产物 lossless、meta 形状、全部 P0 工具产物对 output schema 的形状走查与 hint 传参、过滤名单合并、附件下载落盘到注入根目录与超限拒绝；写开关、写工具单次调用直接 PUT/POST 并重查、评论 ADF/wiki 分支、通用 GET/POST 与跨源拒绝。`presentationMeta` 卡片事实有专门用例：检索补 jql/cql、附件补 path/size/mimeType、流转与版本用结构化列表 kind、5 个写入口按 `action` 区分执行后的 HTTP 响应 / 工单快照 / 核对失败，并确认旧字段（预览、预拼标题、facts）已移除。
- tool-cards（`test/unit/tool-cards.test.tsx`）：`renderToStaticMarkup` + mock 宿主原语，覆盖 12 个工具的收起行/展开区：检索卡收起只显示查询与命中数、展开才逐条列结果；实体卡的标题/状态尾注/外链/Markdown 渲染；附件路径与大小；流转/版本结构化列表；写操作 HTTP 响应、工单快照与核对失败告警、旧预览 meta 回落原文；进行中扫光摘要、失败态错误首行、旧 meta 回落原文。
- store：mock api 模块，含 workspaceCwd 随附。
- host 六路由：假 ctx / credentials / configEditor 全链路 + 信任边界 + cwd 桥 + server 双凭据写入与按产品清除 + 过滤名单落盘 + 改名迁移凭据（未重填迁两份 / 重填只清旧引用） + `tools/pre-execute` 按会话审批策略决定 `ask` / 放行，approval 缺失时保持 `ask`。

## 集成测试

- 本地 HTTP 服务器模拟 Atlassian 端点走真 socket：Basic 头服务端核验、搜索 → 详情 → 评论 → 附件清单 → 附件字节链路、401 映射。

## 禁止

- 用户凭据不进任何测试。
