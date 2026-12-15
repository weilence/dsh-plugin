import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * 本插件的词典命名空间：经 `ctx.locale.register` 注册、`ctx.locale.bind` 取词，
 * 语言选择与回退由宿主 locale 服务统一裁决，插件不自建语言状态。
 */
export const NS = 'dsh-mcp'

/**
 * 消息描述子：可翻译文案用词典 key + `{参数}` 插值表达；官方拒绝原因等
 * 无法翻译的事实用 text 原样展示，不猜不吞。
 */
export type PanelMessage = { key: McpKey; params?: Record<string, unknown> } | { text: string }

export type McpT = TranslateNS<typeof NS>

/** zh 是键集的事实源；en 逐键补全，缺失键在编译期报错。 */
export const zh = {
  'action.importJson': 'JSON 导入',
  'action.importJsonHint': '把粘贴的 MCP 服务器 JSON 导入为 Connectors 自定义服务器',

  'dialog.title': '导入 MCP 服务器 JSON',
  'dialog.description':
    '支持 mcpServers 包装与直接映射两种等价写法（示例见输入框），逐台导入为 Connectors 自定义服务器。',
  'dialog.pasteLabel': '粘贴 JSON',
  'dialog.example.wrapped': '写法一：mcpServers 包装（可一次多台）',
  'dialog.example.direct': '写法二：直接映射（外层键即服务器名）',
  'dialog.parse': '解析预览',
  'dialog.parsing': '解析中…',
  'dialog.import': '导入',
  'dialog.importing': '导入中…',
  'dialog.importingHint': '写入不能中止，结果只在此弹窗展示',
  'dialog.count': '解析出 {count} 台服务器',
  'dialog.endpointMissing': '（缺少端点信息）',
  'dialog.unavailable':
    '当前 profile 不能保存自定义 MCP 服务器（需要配置编辑器、插件管理器、凭据与 MCP 管理器服务）',
  'dialog.done': '导入完成：成功 {imported}，失败 {failed}',
  'dialog.listFailed': '读取服务器列表失败：{detail}',

  'import.emptyInput': '请粘贴 MCP 服务器的 JSON 配置',
  'import.invalidJson': '不是合法的 JSON：{detail}',
  'import.rootNotObject': '顶层必须是 JSON 对象',
  'import.emptyServers': 'mcpServers 里没有服务器对象',
  'import.noServers': '没有发现服务器配置：需要 mcpServers 包装、{"名称": {...}} 映射或单个服务器对象',
  'import.namePattern': '名称「{name}」需匹配 ^[A-Za-z0-9_-]{1,32}$',
  'import.placeholder': '包含 ${PLUGIN_ROOT} 类占位符，官方行没有解析它们的语境',
  'import.transportUnknown': '无法判定传输形态：type 缺失且没有 command / url',
  'import.stdioCommandMissing': 'stdio 服务器缺少 command',
  'import.httpUrlMissing': 'HTTP 服务器缺少 url',
  'import.notServerObject': '不是服务器配置对象',
  'import.notServerObjectSparse': '不是服务器配置对象（缺 command / url / type）',
  'import.deriveFailed': '无法从配置推导服务器名：请改用 {"服务器名": {...}} 包装',
  'import.note.sseDeprecated': 'HTTP+SSE 传输已弃用，按 streamable-http 处理',
  'import.note.ignoredKeys': '已忽略 {side} 专属键：{keys}',
  'import.note.autoNamed': '已自动命名 {name}（如需自定义名称，请用 {"服务器名": {...}} 包装）',
  'import.note.unsupportedKeys': '官方行不支持这些键，已忽略：{keys}',
  'import.note.disabledIgnored': 'disabled 已忽略：导入的行将处于开启状态，可在 Connectors 页停用',
  'import.rowKeyEmpty': '存在空键名的 headers / env 行，官方会拒绝保存',
  'import.rowKeyReserved': '键名「{key}」是官方保留键（Loader 表达式），官方会拒绝保存',
  'import.urlInvalid': 'url 不是合法的 http/https 地址，官方会拒绝保存',
  'import.nameTaken': '名称已被现有服务器「{holder}」占用',
  'import.nameDuplicate': '与粘贴内容里的「{other}」重名（凭据引用同主）',
  'import.resultImported': '已写入',
  'import.resultFailed': '失败',
  'import.pending': '等待写入…',

  'mcp.action': 'MCP 服务器',
  'mcp.dialog.title': 'MCP 服务器',
  'mcp.dialog.description': 'MCP 管理器当前登记的服务器与实时连接状态。',
  'mcp.dialog.loading': '正在读取 MCP 服务器列表…',
  'mcp.dialog.empty': 'MCP 管理器当前没有登记服务器。',
  'mcp.dialog.unavailable': 'MCP 管理器不可用（remote.mcpManager 未提供）',
  'mcp.dialog.streamError': '读取 MCP 服务器列表失败：{detail}',
  'mcp.dialog.retry': '重试',
  'mcp.dialog.back': '返回列表',
  'mcp.dialog.details': '详情',
  'mcp.dialog.detailsFor': '查看 {name} 的详情',
  'mcp.dialog.removed': '该服务器已不在当前列表中。',
  'mcp.list.aria': 'MCP 服务器列表',

  'mcp.status.connected': '已连接 · {count} 个工具',
  'mcp.status.connecting': '正在连接',
  'mcp.status.reconnecting': '重连中（第 {attempt}/{max} 次）',
  'mcp.status.closed': '连接已关闭',
  'mcp.status.disabled': '已停用',
  'mcp.status.waitingCredentials': '等待凭据',
  'mcp.status.waitingAuthorization': '等待 OAuth 授权',
  'mcp.status.failedLoad': '加载失败',
  'mcp.status.failedCleanup': '连接清理失败',
  'mcp.status.failedGaveUp': '连接失败，已停止重连',
  'mcp.status.failedReconnectDisabled': '连接中断，未启用重连',
  'mcp.status.failedUnclosedGeneration': '连接未确认关闭',

  'mcp.detail.removed': '该服务器已从配置中移除，正在等待清理完成',
  'mcp.detail.connectedAt': '连接时间：{time}',
  'mcp.detail.attempt': '第 {attempt} 次尝试',
  'mcp.detail.nextRetryAt': '下次重试：{time}',
  'mcp.detail.lastError': '最近错误：{message}',
  'mcp.detail.closeUnconfirmed': '连接未确认关闭',
  'mcp.detail.cleanupError': '清理错误：{message}',

  'mcp.reason.missing': '原因：没有已保存的授权',
  'mcp.reason.expired': '原因：访问令牌已过期且无法刷新',
  'mcp.reason.binding': '原因：已保存的授权与当前配置不匹配',
  'mcp.reason.rejected': '原因：服务器拒绝了授权',
  'mcp.reason.scope': '原因：授权缺少所需的权限范围',

  'mcp.auth.starting': 'OAuth 授权：正在准备',
  'mcp.auth.waitingBrowser': 'OAuth 授权：等待浏览器完成',
  'mcp.auth.exchanging': 'OAuth 授权：正在交换授权码',
  'mcp.auth.committing': 'OAuth 授权：正在保存授权',
  'mcp.auth.authorized': 'OAuth 授权：已完成',
  'mcp.auth.cancelled': 'OAuth 授权：已取消',
  'mcp.auth.failed': 'OAuth 授权：失败',
  'mcp.auth.url': '授权地址：{url}',
  'mcp.auth.error': '授权错误：{message}',

  'mcp.probe.action': '探测',
  'mcp.probe.running': '探测中…',
  'mcp.probe.passed': '探测成功：{count} 个工具，耗时 {duration} ms',
  'mcp.probe.failedConnect': '探测失败（连接阶段）：{message}，耗时 {duration} ms',
  'mcp.probe.failedList': '探测失败（读取工具阶段）：{message}，耗时 {duration} ms',
  'mcp.probe.requestFailed': '探测请求失败：{message}',
  'mcp.probe.serverInfo': '服务器：{name} {version}',
  'mcp.probe.tools': '工具（{count}）',
  'mcp.probe.noTools': '服务器没有提供工具',
  'mcp.probe.truncated': '工具列表超过返回上限，只列出 {count} 个',
} as const

export type McpKey = keyof typeof zh

export const en: { [Key in McpKey]: string } = {
  'action.importJson': 'Import JSON',
  'action.importJsonHint': 'Import pasted MCP server JSON as Connectors custom servers',

  'dialog.title': 'Import MCP Server JSON',
  'dialog.description':
    'Two equivalent styles are supported, the mcpServers wrapper and a direct map (see the example in the box); servers are imported one by one as Connectors custom servers.',
  'dialog.pasteLabel': 'Paste JSON',
  'dialog.example.wrapped': 'Style 1: the mcpServers wrapper (several servers at once)',
  'dialog.example.direct': 'Style 2: a direct map (the outer key is the server name)',
  'dialog.parse': 'Parse & Preview',
  'dialog.parsing': 'Parsing…',
  'dialog.import': 'Import',
  'dialog.importing': 'Importing…',
  'dialog.importingHint': 'Writes cannot be cancelled; the outcomes show only in this dialog',
  'dialog.count': '{count} servers parsed',
  'dialog.endpointMissing': '(endpoint missing)',
  'dialog.unavailable':
    'This profile cannot keep custom MCP servers (the configuration editor, plugin manager, credentials, and MCP manager services are required)',
  'dialog.done': 'Import finished: {imported} succeeded, {failed} failed',
  'dialog.listFailed': 'Reading the server list failed: {detail}',

  'import.emptyInput': 'Paste the JSON configuration of MCP servers',
  'import.invalidJson': 'Not valid JSON: {detail}',
  'import.rootNotObject': 'The top level must be a JSON object',
  'import.emptyServers': 'mcpServers contains no server objects',
  'import.noServers':
    'No server configuration found: use the mcpServers wrapper, a {"name": {...}} map, or a single server object',
  'import.namePattern': 'Name "{name}" must match ^[A-Za-z0-9_-]{1,32}$',
  'import.placeholder':
    'Contains ${PLUGIN_ROOT}-style placeholders; a connector row has no context that resolves them',
  'import.transportUnknown': 'Cannot determine the transport: type is missing and there is no command / url',
  'import.stdioCommandMissing': 'stdio server is missing command',
  'import.httpUrlMissing': 'HTTP server is missing url',
  'import.notServerObject': 'Not a server configuration object',
  'import.notServerObjectSparse': 'Not a server configuration object (missing command / url / type)',
  'import.deriveFailed':
    'Cannot derive a server name from the configuration; wrap it as {"name": {...}} instead',
  'import.note.sseDeprecated': 'HTTP+SSE transport is deprecated; treating it as streamable-http',
  'import.note.ignoredKeys': 'Ignored {side}-only keys: {keys}',
  'import.note.autoNamed': 'Auto-named {name} (to customize the name, wrap it as {"name": {...}})',
  'import.note.unsupportedKeys': 'Connector rows do not support these keys; ignored: {keys}',
  'import.note.disabledIgnored':
    '"disabled" ignored: imported rows are switched on; switch them off on the Connectors tab',
  'import.rowKeyEmpty': 'A headers / env row has an empty key; the save would be refused',
  'import.rowKeyReserved': 'The key "{key}" is reserved (a Loader expression); the save would be refused',
  'import.urlInvalid': 'url is not a valid http/https address; the save would be refused',
  'import.nameTaken': 'The name is taken by the existing server "{holder}"',
  'import.nameDuplicate': 'Duplicates "{other}" in the pasted content (same credential prefix)',
  'import.resultImported': 'Written',
  'import.resultFailed': 'Failed',
  'import.pending': 'Waiting to be written…',

  'mcp.action': 'MCP servers',
  'mcp.dialog.title': 'MCP servers',
  'mcp.dialog.description': 'Servers registered with the MCP manager and their live connection status.',
  'mcp.dialog.loading': 'Loading MCP servers…',
  'mcp.dialog.empty': 'The MCP manager has no servers registered.',
  'mcp.dialog.unavailable': 'The MCP manager is unavailable (remote.mcpManager is not provided)',
  'mcp.dialog.streamError': 'Reading the MCP server list failed: {detail}',
  'mcp.dialog.retry': 'Retry',
  'mcp.dialog.back': 'Back to list',
  'mcp.dialog.details': 'Details',
  'mcp.dialog.detailsFor': 'View details for {name}',
  'mcp.dialog.removed': 'This server is no longer in the current list.',
  'mcp.list.aria': 'MCP server list',

  'mcp.status.connected': 'Connected · {count} tools',
  'mcp.status.connecting': 'Connecting',
  'mcp.status.reconnecting': 'Reconnecting (attempt {attempt}/{max})',
  'mcp.status.closed': 'Connection closed',
  'mcp.status.disabled': 'Disabled',
  'mcp.status.waitingCredentials': 'Waiting for credentials',
  'mcp.status.waitingAuthorization': 'Waiting for OAuth authorization',
  'mcp.status.failedLoad': 'Failed to load',
  'mcp.status.failedCleanup': 'Connection cleanup failed',
  'mcp.status.failedGaveUp': 'Connection failed; retries stopped',
  'mcp.status.failedReconnectDisabled': 'Connection lost; reconnect is disabled',
  'mcp.status.failedUnclosedGeneration': 'Connection closure not confirmed',

  'mcp.detail.removed': 'This server was removed from the configuration and is awaiting cleanup',
  'mcp.detail.connectedAt': 'Connected at: {time}',
  'mcp.detail.attempt': 'Attempt {attempt}',
  'mcp.detail.nextRetryAt': 'Next retry: {time}',
  'mcp.detail.lastError': 'Last error: {message}',
  'mcp.detail.closeUnconfirmed': 'Transport closure not confirmed',
  'mcp.detail.cleanupError': 'Cleanup error: {message}',

  'mcp.reason.missing': 'Reason: there is no saved authorization',
  'mcp.reason.expired': 'Reason: the access token expired and cannot be refreshed',
  'mcp.reason.binding': 'Reason: the saved authorization does not match the current configuration',
  'mcp.reason.rejected': 'Reason: the server rejected the authorization',
  'mcp.reason.scope': 'Reason: the authorization lacks the required scope',

  'mcp.auth.starting': 'OAuth authorization: starting',
  'mcp.auth.waitingBrowser': 'OAuth authorization: waiting for the browser',
  'mcp.auth.exchanging': 'OAuth authorization: exchanging the authorization code',
  'mcp.auth.committing': 'OAuth authorization: saving the authorization',
  'mcp.auth.authorized': 'OAuth authorization: authorized',
  'mcp.auth.cancelled': 'OAuth authorization: cancelled',
  'mcp.auth.failed': 'OAuth authorization: failed',
  'mcp.auth.url': 'Authorization URL: {url}',
  'mcp.auth.error': 'Authorization error: {message}',

  'mcp.probe.action': 'Probe',
  'mcp.probe.running': 'Probing…',
  'mcp.probe.passed': 'Probe succeeded: {count} tools in {duration} ms',
  'mcp.probe.failedConnect': 'Probe failed (connect): {message}; took {duration} ms',
  'mcp.probe.failedList': 'Probe failed (list tools): {message}; took {duration} ms',
  'mcp.probe.requestFailed': 'Probe request failed: {message}',
  'mcp.probe.serverInfo': 'Server: {name} {version}',
  'mcp.probe.tools': 'Tools ({count})',
  'mcp.probe.noTools': 'The server provides no tools',
  'mcp.probe.truncated': 'The tool list exceeds the returned limit; showing {count}',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-mcp': McpKey
  }
}

/** 消息描述子 → 展示文本：key 走词典插值，text 是不翻译的事实原样。 */
export function messageText(message: PanelMessage, t: McpT): string {
  return 'key' in message ? t(message.key, message.params) : message.text
}
