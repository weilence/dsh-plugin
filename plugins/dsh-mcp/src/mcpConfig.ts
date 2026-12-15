import { errMsg } from '@dsh-plugins/shared'
import type { McpKey, PanelMessage } from './client/locales'

/** 官方 Connectors 自定义行支持的两种传输形态（ServerDraft['transport'] 同源）。 */
export type McpTransport = 'stdio' | 'streamable-http'

/** 服务器名约束：官方 SERVER_NAME 同源，决定模型侧工具名前缀 mcp__<名称>__*。 */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** 解析出的一个服务器配置：只承载官方行能落盘的键（表单外键一律忽略并备注）。 */
export interface McpConfigDraft {
  transport: McpTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
}

export class ConfigError extends Error {
  /**
   * 解析失败的词典描述子（浏览器渲染期取词随宿主语言）；非词典路径只有
   * message，按 {text} 原样展示。
   */
  readonly descriptor: PanelMessage | undefined

  constructor(message: string, descriptor?: PanelMessage) {
    super(message)
    this.descriptor = descriptor
  }
}

function fail(message: string): never {
  throw new ConfigError(message)
}

/** 解析失败：message 用稳定键名（日志可读），展示经描述子取词。 */
function failKey(key: McpKey, params?: Record<string, unknown>): never {
  throw new ConfigError(key, { key, params })
}

function optionalString(source: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = source[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') fail(`${label}必须是字符串`)
  return value.length > 0 ? value : undefined
}

function stringRecord(
  source: Record<string, unknown>,
  key: string,
  label: string,
): Record<string, string> | undefined {
  const value = source[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) fail(`${label}必须是字符串映射`)
  const record: Record<string, string> = {}
  for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (entryKey.length === 0) fail(`${label}的键不能为空`)
    if (typeof entryValue !== 'string') fail(`${label}["${entryKey}"] 必须是字符串`)
    record[entryKey] = entryValue
  }
  return Object.keys(record).length > 0 ? record : undefined
}

/** 解析出的一个服务器：名称 + 配置草稿 + 转换备注（渲染期随宿主语言取词）。 */
export interface JsonRow {
  /** 服务器名：mcpServers / 直接映射的键名，或单个服务器对象自动推导的名称。 */
  serverName: string
  draft: McpConfigDraft
  /** 转换备注（词典描述子）：被忽略的键、形态归一等，导入前如实告知。 */
  notes: PanelMessage[]
}

export interface McpJsonParseResult {
  rows: JsonRow[]
  /** 单台服务器的问题：不产出行，渲染期随宿主语言取词。 */
  problems: { name: string; message: PanelMessage }[]
}

/** Agent Plugins 的 ${PLUGIN_ROOT} 类占位符：官方行没有解析它们的语境，无法落盘。 */
const PLACEHOLDER_PATTERN = /\$\{[A-Za-z0-9_]+\}/

function hasPlaceholder(value: unknown): boolean {
  if (typeof value === 'string') return PLACEHOLDER_PATTERN.test(value)
  if (Array.isArray(value)) return value.some(hasPlaceholder)
  if (typeof value === 'object' && value !== null) return Object.values(value).some(hasPlaceholder)
  return false
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every((item) => typeof item === 'string')
}

/** 按 type 字段（缺省按 command/url 推断）归一到两种传输形态。 */
function transportOfEntry(value: Record<string, unknown>, notes: PanelMessage[]): McpTransport | undefined {
  const type = value.type
  if (type === 'stdio') return 'stdio'
  if (type === 'streamable-http' || type === 'http') return 'streamable-http'
  if (type === 'sse') {
    notes.push({ key: 'import.note.sseDeprecated' })
    return 'streamable-http'
  }
  if (type === undefined) {
    if (value.command !== undefined) return 'stdio'
    if (value.url !== undefined) return 'streamable-http'
  }
  return undefined
}

/** 从一个服务器对象抽出官方行能落盘的键（类型不合的键跳过，留空交官方校验拒绝）。 */
function draftOfEntry(value: Record<string, unknown>, transport: McpTransport): McpConfigDraft {
  const draft: McpConfigDraft = { transport }
  if (transport === 'stdio') {
    if (typeof value.command === 'string' && value.command.length > 0) draft.command = value.command
    if (
      Array.isArray(value.args) &&
      value.args.length > 0 &&
      value.args.every((item) => typeof item === 'string')
    ) {
      draft.args = value.args
    }
    if (isStringRecord(value.env)) draft.env = value.env
    if (typeof value.cwd === 'string' && value.cwd.length > 0) draft.cwd = value.cwd
  } else {
    if (typeof value.url === 'string' && value.url.length > 0) draft.url = value.url
    if (isStringRecord(value.headers)) draft.headers = value.headers
  }
  return draft
}

/** 各传输形态能映射进草稿的键；其余键（disabled、高级键、未知键）忽略并备注。 */
const MAPPED_KEYS: Record<McpTransport, readonly string[]> = {
  stdio: ['type', 'command', 'args', 'env', 'cwd'],
  'streamable-http': ['type', 'url', 'headers'],
}
const STDIO_ONLY_KEYS = ['command', 'args', 'env', 'cwd'] as const
const HTTP_ONLY_KEYS = ['url', 'headers'] as const

// 解析粘贴的标准 MCP JSON，名称一律来自 JSON 本身：mcpServers 包装 / 直接映射 /
// 单个服务器对象（名称从 command 或 URL 推导）三种等价写法。转换原则：官方行
// 能落盘的键全部映射；落不进行的键（disabled、toolCallTimeoutMs、reconnect、
// 未知键等）丢弃并逐键备注——官方 ServerDraft 形态固定，没有透传通道。顶层
// 结构问题抛带词典描述子的 ConfigError；单个服务器的问题进 problems 不影响其余。
export function fromStandardJson(text: string): McpJsonParseResult {
  const trimmed = text.trim()
  if (trimmed.length === 0) failKey('import.emptyInput')
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    failKey('import.invalidJson', { detail: errMsg(error) })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    failKey('import.rootNotObject')
  }
  const root = parsed as Record<string, unknown>
  const rows: JsonRow[] = []
  const problems: { name: string; message: PanelMessage }[] = []

  const consume = (name: string, value: Record<string, unknown>, prefixNote?: PanelMessage): void => {
    const notes: PanelMessage[] = prefixNote === undefined ? [] : [prefixNote]
    if (!SERVER_NAME_PATTERN.test(name)) {
      problems.push({ name, message: { key: 'import.namePattern', params: { name } } })
      return
    }
    if (hasPlaceholder(value)) {
      problems.push({ name, message: { key: 'import.placeholder' } })
      return
    }
    const transport = transportOfEntry(value, notes)
    if (transport === undefined) {
      problems.push({ name, message: { key: 'import.transportUnknown' } })
      return
    }
    const draft = draftOfEntry(value, transport)
    if (transport === 'stdio' && draft.command === undefined) {
      problems.push({ name, message: { key: 'import.stdioCommandMissing' } })
      return
    }
    if (transport === 'streamable-http' && draft.url === undefined) {
      problems.push({ name, message: { key: 'import.httpUrlMissing' } })
      return
    }
    const mapped = new Set(MAPPED_KEYS[transport])
    const otherTransportKeys = transport === 'stdio' ? HTTP_ONLY_KEYS : STDIO_ONLY_KEYS
    const dropped = otherTransportKeys.filter((field) => value[field] !== undefined)
    if (dropped.length > 0) {
      notes.push({
        key: 'import.note.ignoredKeys',
        params: { side: transport === 'stdio' ? 'HTTP' : 'stdio', keys: dropped.join(' / ') },
      })
    }
    const unsupported = Object.keys(value).filter((field) => !mapped.has(field) && field !== 'disabled')
    if (unsupported.length > 0) {
      notes.push({ key: 'import.note.unsupportedKeys', params: { keys: unsupported.join(' / ') } })
    }
    // 官方行写死为开启（行级开关在 Connectors 页切换），disabled 无导入语义。
    if (value.disabled === true) notes.push({ key: 'import.note.disabledIgnored' })
    rows.push({ serverName: name, draft, notes })
  }

  const asServerObject = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined

  const wrapped = root.mcpServers
  if (asServerObject(wrapped) !== undefined) {
    const map = wrapped as Record<string, unknown>
    if (Object.keys(map).length === 0) failKey('import.emptyServers')
    for (const [key, value] of Object.entries(map)) {
      const server = asServerObject(value)
      if (server === undefined) problems.push({ name: key, message: { key: 'import.notServerObject' } })
      else consume(key.trim(), server)
    }
  } else if (
    wrapped === undefined &&
    ['command', 'url', 'type', 'transport'].some((key) => root[key] !== undefined)
  ) {
    const derived = deriveServerName(root)
    if (derived === undefined) {
      problems.push({ name: '', message: { key: 'import.deriveFailed' } })
    } else {
      consume(derived, root, { key: 'import.note.autoNamed', params: { name: derived } })
    }
  } else {
    let seen = false
    for (const [key, value] of Object.entries(root)) {
      const server = asServerObject(value)
      if (server === undefined) {
        problems.push({ name: key, message: { key: 'import.notServerObjectSparse' } })
        continue
      }
      seen = true
      consume(key.trim(), server)
    }
    if (!seen && problems.length === 0) {
      failKey('import.noServers')
    }
  }
  return { rows, problems }
}

/** 单个服务器对象的回退命名：command 主干（去路径与 .exe 等）或 URL 主机名，
 * 清洗到 SERVER_NAME_PATTERN 文法；推不出来返回 undefined。 */
function deriveServerName(value: Record<string, unknown>): string | undefined {
  let raw: string | undefined
  if (typeof value.command === 'string' && value.command.length > 0) {
    raw = value.command
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(exe|cmd|bat)$/i, '')
  } else if (typeof value.url === 'string' && value.url.length > 0) {
    try {
      raw = new URL(value.url).hostname
    } catch {
      raw = undefined
    }
  }
  if (raw === undefined || raw.length === 0) return undefined
  const cleaned = raw
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return cleaned.length > 0 ? cleaned : undefined
}

/** 预览一行展示的端点摘要：stdio 为 command + args，HTTP 为 url。 */
export function endpointOf(row: JsonRow): string {
  const { draft } = row
  if (draft.transport === 'stdio') {
    return [draft.command ?? '', ...(draft.args ?? [])].filter((part) => part.length > 0).join(' ')
  }
  return draft.url ?? ''
}
