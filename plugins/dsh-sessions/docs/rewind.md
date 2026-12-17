# docs/rewind.md — 就地回退域

把已打开会话的对话就地回退到任意一条用户消息之前：目标消息及其之后的内容同时从模型上下文与当前对话视图撤回，目标消息文本回填输入框（输入框为空时）。日志 append-only，被撤回内容完整保留、可审计。

## 行为语义

**标记事件**：回退的唯一变更是向活会话追加一条 `user/message`——`surfaceOp: { op: 'replace', startSeq, endSeq }` 遮蔽目标消息及其之后的全部表面节点（闭区间，`startSeq === endSeq` 合法），`sourceEventSeqs` 携带完整遮蔽清单（宿主在追加时校验必须精确命中）。内容为固定文案 `对话历史已截断`——严格 OpenAI 兼容网关拒收空 user 消息，必须保留非空 user 消息；标记自身会作为一条普通 user 消息留在模型上下文的表面尾部，因此文案只说明对话历史被截断，不暗示文件或代码被回退（replace 为公开生产者缝）。标记在生产者 `source.kind: 'dsh-sessions-rewind'` 上可识别，**不可再作为回退目标**；标记派生为自身，停留在表面尾部。

**生命周期**：↶ 按钮（`conversation.chat.user-actions` 槽位，session 作用域，inject 收到框架解析的 sessionId）→ 确认弹窗（`shell.overlay` 常驻条目）→ `POST /dsh-sessions/rewind { sessionId, messageId }` → host：取消运行回合（`agent.cancel({ kind: 'user' })`，与用户停止同路）→ `whenIdle()` 静默（15s 超时 503 拒绝，不追加）→ 静默后重取事件与表面再规划（回合取消可能追加收尾事件）→ 追加标记 → 返回目标文本 → client：composer 回填（DOM 通道 `[data-composer-input]` 按 `data-conversation-session` 定位；**输入框非空不覆盖**）+ 成功横幅。

**渲染过滤**（client 私有缝，`rewind-visibility.ts`）：标记 Definition 经 `uiConversation.events.register` 发布携带切点的隐藏节点；`uiConversation.views` 中 `target === 'chat'` 的视图 `create()` 被包装，构建器收到的节点在 `[target, marker]` 区间内的标记 `visibility: 'hidden'`（宿主 Chat builder 原生支持：节点留在 store 供 composer 读文本，但离开 order / 导航 / 分组）；turn-process 汇总行在成员全部隐藏时一并隐藏。安装幂等（registry 变更 / HMR）、卸载还原并触发已打开会话重建——**禁用插件即回显被撤回内容（仅界面）**。

## 陷阱与取舍

- **与磁盘手术域的正交边界**：回退要求已加载、零磁盘写；迁移 / 预设要求未加载、直写工件。回退绝不接入 `exclusive` 磁盘互斥。
- **静默窗口**：取消到静默之间取消可能仍驱动追加（收尾事件），所以规划必须在静默之后、追加之前完成；无 preview/commit 两段确认，切点竞争窗口为单次请求内的毫秒级（取舍：多一次往返换强一致不值得，弹窗确认已覆盖误触）。
- **不遮蔽的入口**：`/export`、搜索、轨迹类全量读取按宿主设计保留被撤回内容；轮次导航等壳层自绘视图不受插件注入点管辖——残留仅显示差异，无功能影响。
- **回退不可原地撤销**：标记只追加。需要找回内容时禁用插件回显，或在更早位置用官方「在新对话中分支」。
- **子会话**：回退目标解析只依赖 live SessionStore 与事件流，子会话与主会话同机制；宿主对子会话身份的通用 RPC 限制不存在于本插件自有路由。
- **私有缝清单**（升级 DSH 时优先复核）：`uiConversation.views` / `uiConversation.events` / chat builder 的 `replace` / `apply` 增量形状 / `visibility: 'hidden'` 语义 / `[data-composer-input]` 与 `data-conversation-session` DOM 锚点 / `conversation.chat.user-actions` 槽位契约。
- **无文件还原**：与上游实现不同，本插件回退只动对话；工作区文件回退交给 git 或项目自选快照工具（官方方向亦是 fork / 分支承载「重来」语义）。
