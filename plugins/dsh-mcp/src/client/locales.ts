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
