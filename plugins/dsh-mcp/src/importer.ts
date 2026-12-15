import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CustomServersList, DraftRow, ServerDraft } from '@deepseek-ai/dsh-client-ui-connectors/types'
import { errMsg } from '@dsh-plugins/shared'
import type { PanelMessage } from './client/locales'
import { SERVER_NAME_PATTERN, type JsonRow } from './mcpConfig'

/** 官方 connectors Remote 面（ctx.remote.connectors，/remote 声明合并供给类型）。 */
export type ConnectorsFace = ClientContext['remote']['connectors']

/**
 * 取服务器列表流的首帧：当前 revision 与现有行集合。流在每次行变更后都会
 * 重发一帧，所以每次写入前现取一帧即为最新 revision；读完即断开订阅。
 */
export async function currentList(connectors: ConnectorsFace): Promise<CustomServersList> {
  for await (const list of connectors.watchServers()) return list
  throw new Error('服务器列表流已结束且未返回任何一帧')
}

function rowsOf(record: Record<string, string> | undefined): DraftRow[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ key, value, secret: false }))
}

/**
 * JsonRow → 官方 ServerDraft：auth 固定 none（不从 JSON 猜测鉴权形态；
 * Authorization 头作为普通 header 原样落行，官方保存校验在 auth=none 下放行），
 * headers / env 以普通键值行映射（secret=false，值明文进 patch 行，与粘贴来源一致）。
 */
export function draftOfRow(row: JsonRow): ServerDraft {
  const { draft } = row
  return {
    name: row.serverName,
    transport: draft.transport,
    url: draft.url ?? '',
    headers: rowsOf(draft.headers),
    command: draft.command ?? '',
    args: draft.args ?? [],
    env: rowsOf(draft.env),
    cwd: draft.cwd ?? '',
    auth: 'none',
    token: '',
    clientId: '',
    scope: '',
  }
}

/**
 * 凭据引用前缀归一：与官方 credentialRef(name, '') 同源（大小写、-、_ 折叠），
 * 名称占用与批内重复按它判定——同主名称会共用凭据引用命名空间。
 */
export function credentialPrefix(name: string): string {
  return `MCP_${name}_`.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
}

/**
 * 单台服务器在官方保存校验下会遇到的静态问题（预览期提示；保存仍以官方
 * 校验为准，这里只覆盖纯 JSON 就能判定的形态）。
 */
export function rowProblems(row: JsonRow): PanelMessage[] {
  const problems: PanelMessage[] = []
  const keyed = row.draft.transport === 'stdio' ? row.draft.env : row.draft.headers
  for (const key of Object.keys(keyed ?? {})) {
    if (key.trim().length === 0) problems.push({ key: 'import.rowKeyEmpty' })
    else if (key.trim() === '__jsExpr') problems.push({ key: 'import.rowKeyReserved', params: { key } })
  }
  if (row.draft.transport === 'streamable-http' && row.draft.url !== undefined) {
    let parsed: URL | undefined
    try {
      parsed = new URL(row.draft.url)
    } catch {
      parsed = undefined
    }
    if (parsed === undefined || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      problems.push({ key: 'import.urlInvalid' })
    }
  }
  return problems
}

/** 名称冲突（预览期提示）：批内重复与现有服务器占用，一台一个持有者。 */
export function nameConflicts(
  rows: readonly JsonRow[],
  existing: readonly string[],
): { name: string; holder: string }[] {
  const conflicts: { name: string; holder: string }[] = []
  const seen = new Map<string, string>()
  for (const row of rows) {
    if (!SERVER_NAME_PATTERN.test(row.serverName)) continue
    const prefix = credentialPrefix(row.serverName)
    const inBatch = seen.get(prefix)
    if (inBatch !== undefined) {
      conflicts.push({ name: row.serverName, holder: inBatch })
      continue
    }
    seen.set(prefix, row.serverName)
    const holder = existing.find((other) => credentialPrefix(other) === prefix)
    if (holder !== undefined) conflicts.push({ name: row.serverName, holder })
  }
  return conflicts
}

/** 一台服务器的写入结论：ok=false 时 message 是失败原因（官方拒绝为 text 原样）。 */
export interface ImportOutcome {
  name: string
  ok: boolean
  message?: PanelMessage
}

/**
 * 逐台导入：每台先取当前列表拿 revision 再 saveServer（新建行，官方落
 * `mcp-server-<名称>` 并立刻挂载）；一台失败不影响其余，失败原因原样上抛。
 */
export async function importRows(
  connectors: ConnectorsFace,
  rows: readonly JsonRow[],
  onOutcome?: (outcome: ImportOutcome) => void,
): Promise<readonly ImportOutcome[]> {
  const outcomes: ImportOutcome[] = []
  for (const row of rows) {
    const outcome = await importRow(connectors, row)
    outcomes.push(outcome)
    onOutcome?.(outcome)
  }
  return outcomes
}

async function importRow(connectors: ConnectorsFace, row: JsonRow): Promise<ImportOutcome> {
  const name = row.serverName
  try {
    const list = await currentList(connectors)
    if (!list.available) {
      return { name, ok: false, message: { key: 'dialog.unavailable' } }
    }
    // 线上编码按形参数量校验：saveServer 声明 (draft, revision, id) 三个参数，
    // id 类型上可选但必须显式传 undefined（官方表单新建行也是传满三个实参）。
    const answer = await connectors.saveServer(draftOfRow(row), list.revision, undefined)
    if (!answer.ok) throw answer.error
    return { name, ok: true }
  } catch (error) {
    return { name, ok: false, message: { text: errMsg(error) } }
  }
}
