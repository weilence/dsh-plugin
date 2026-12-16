// 本机清单只读扫描；本地写管理归官方 Connectors 页与 dsh-skills。
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ProfileContext } from '@deepseek-ai/dsh-app-boot'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import {
  MCP_FORM_FIELDS,
  MCP_PLUGIN_NAME,
  MCP_SERVER_ROW_NAME,
  editableMcpConfig,
  mcpRowSummary,
  mcpSignature,
  isLegacySelfName,
  type LocalMcpRow,
  type LocalPluginRow,
  type LocalPromptRow,
  type LocalSkillRow,
  type McpServerDraft,
  type McpUnsupported,
} from './shared'
import {
  emptyPatchDoc,
  parsePatchDoc,
  scanInserts,
  scanPatchRows,
  type Document,
  type InsertRow,
} from './patchDoc'

/** 用户级 skills 根（与官方 skill-filesystem 的用户根同一逻辑）。 */
export interface SkillsRoot {
  /** manifest 键（连接清单的稳定标识）。 */
  key: 'user-dsh' | 'user-agents'
  path: string
}

export function skillsRoots(env: Record<string, string | undefined> = process.env): SkillsRoot[] {
  return [
    { key: 'user-dsh', path: dshHomePath('skills') },
    { key: 'user-agents', path: resolve(env.DSH_AGENTS_HOME ?? join(homedir(), '.agents'), 'skills') },
  ]
}

/** 用户级全局指令文件（AGENTS.md）——宿主 dsh-agent-instructions 原生加载的
 *  用户全局链第一候选，也是 dsh-prompts 面板全局档管理的同一文件。
 *  home 取 profileContext.home（$DSH_HOME），与原生加载链同源。 */
export function promptFile(home: string): string {
  return join(home, 'AGENTS.md')
}

/** 扫描本机全局指令文件行（弹窗展示与判等用）；文件不存在 digest 为 null。 */
export async function scanPrompt(home: string): Promise<LocalPromptRow> {
  const path = promptFile(home)
  try {
    return { path, digest: await fileHash(path) }
  } catch {
    return { path, digest: null }
  }
}

/** 官方发现深度的根扫描：顶层 `<name>/SKILL.md` 目录包与 `<name>.md` 单文件。 */
export async function scanSkillsNames(root: SkillsRoot): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(root.path, { withFileTypes: true })
  } catch {
    return []
  }
  const names: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    // user-dsh 根的 .system 是官方跳过的系统目录（skipSystem: true）
    if (root.key === 'user-dsh' && entry.name === '.system') continue
    if (entry.isDirectory()) {
      try {
        await stat(join(root.path, entry.name, 'SKILL.md'))
        names.push(entry.name)
      } catch {
        // 目录里没有 SKILL.md：不是官方可发现的技能实体
      }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      names.push(entry.name.slice(0, -'.md'.length))
    }
  }
  return names.sort()
}

/** 折叠一个技能全部文件的摘要行 → 单一内容指纹。本机扫描与远端
 *  `find | sha256sum` 输出共用此折叠（收集规则两侧镜像：POSIX 相对路径、
 *  跳过 '.' 开头路径段、目录包与 `<name>.md` 单文件并集），保证同内容必同指纹。 */
export function foldSkillDigest(files: readonly { path: string; hash: string }[]): string {
  const material = [...files]
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    .map((file) => `${file.path}\0${file.hash}\0`)
    .join('')
  return createHash('sha256').update(material).digest('hex')
}

async function fileHash(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
}

/** 一个技能的文件清单（相对路径 + 绝对路径）：目录包递归 + `<name>.md` 单文件
 *  （两者并存取并集，镜像官方发现层的视角）；隐藏段跳过（对齐官方对 '.' 的
 *  跳过）。指纹与同步负载共用同一收集。 */
async function skillFileEntries(root: SkillsRoot, name: string): Promise<{ path: string; abs: string }[]> {
  const entries: { path: string; abs: string }[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let dirents: Dirent[]
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      return // 目录不存在（单文件技能）或扫描窗口内消失：无目录文件可计
    }
    for (const entry of dirents) {
      if (entry.name.startsWith('.')) continue
      const rel = `${prefix}${entry.name}`
      if (entry.isDirectory()) await walk(join(dir, entry.name), `${rel}/`)
      else if (entry.isFile()) entries.push({ path: rel, abs: join(dir, entry.name) })
    }
  }
  await walk(join(root.path, name), `${name}/`)
  const single = `${join(root.path, name)}.md`
  try {
    await stat(single)
    entries.push({ path: `${name}.md`, abs: single })
  } catch {
    // 无单文件形态（目录包技能的常态）
  }
  return entries
}

/** 一个技能的文件摘要行（指纹输入）。 */
async function skillFileHashes(root: SkillsRoot, name: string): Promise<{ path: string; hash: string }[]> {
  const entries = await skillFileEntries(root, name)
  return Promise.all(entries.map(async (entry) => ({ path: entry.path, hash: await fileHash(entry.abs) })))
}

/** 收集勾选技能的全部文件（镜像指纹的收集口径；同步负载用——远端按技能清
 *  自己的目录后整体重写）。 */
export async function collectSkillFiles(
  root: SkillsRoot,
  names: readonly string[],
): Promise<{ name: string; files: { path: string; contentBase64: string }[] }[]> {
  const entries: { name: string; files: { path: string; contentBase64: string }[] }[] = []
  for (const name of names) {
    const files = await skillFileEntries(root, name)
    entries.push({
      name,
      files: await Promise.all(
        files.map(async (file) => ({
          path: file.path,
          contentBase64: (await readFile(file.abs)).toString('base64'),
        })),
      ),
    })
  }
  return entries
}

/** frontmatter 的 description 首行值（宽容提取；无 frontmatter / 失败为 null）。 */
async function skillDescription(file: string): Promise<string | null> {
  try {
    const text = await readFile(file, 'utf8')
    if (!text.startsWith('---')) return null
    const end = text.indexOf('\n---', 3)
    if (end === -1) return null
    const match = /^description:[ \t]*(.+)$/m.exec(text.slice(0, end))
    return match === null ? null : match[1].trim().replace(/^['"]|['"]$/g, '')
  } catch {
    return null
  }
}

/** 技能根扫描为 wire 行（名字 + 所在根 + description 摘要 + 内容指纹），供同步弹窗勾选。 */
export async function scanSkillRows(root: SkillsRoot): Promise<LocalSkillRow[]> {
  const rows: LocalSkillRow[] = []
  for (const name of await scanSkillsNames(root)) {
    // 目录包优先，其次单文件；两者都读不到时 description 为 null（扫描窗口内被删）
    const description =
      (await skillDescription(join(root.path, name, 'SKILL.md'))) ??
      (await skillDescription(`${join(root.path, name)}.md`))
    let digest: string | null
    try {
      digest = foldSkillDigest(await skillFileHashes(root, name))
    } catch {
      // 扫描窗口内被删等：按无法比对处理（同步侧保守推送）
      digest = null
    }
    rows.push({ name, root: root.key, description, digest })
  }
  return rows
}

/** 一层本机 patch 文件（缺失文件给空文档）。 */
export interface LocalPatchLayer {
  source: 'profile' | 'home'
  file: string
  doc: Document
  /** 同目录 package.json 的 dependencies（spec 形态判定本地/registry 的依据）。 */
  deps: Record<string, string>
  /** 同目录 package.json 的 dsh.profile.bundles——本机插件的主要登记处（link 安装
   *  等多数插件不走 patch insert 行，只有 bundles + dependencies）。 */
  bundles?: string[]
}

async function readLayer(source: 'profile' | 'home', file: string): Promise<LocalPatchLayer> {
  let text: string | null
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') text = null
    else throw error
  }
  let deps: Record<string, string> = {}
  let bundles: string[] | undefined
  try {
    const pkg = JSON.parse(await readFile(join(dirname(file), 'package.json'), 'utf8')) as {
      dependencies?: unknown
      dsh?: { profile?: { bundles?: unknown } } | undefined
    }
    if (
      typeof pkg.dependencies === 'object' &&
      pkg.dependencies !== null &&
      !Array.isArray(pkg.dependencies)
    ) {
      deps = Object.fromEntries(
        Object.entries(pkg.dependencies).filter(([, spec]) => typeof spec === 'string'),
      )
    }
    if (Array.isArray(pkg.dsh?.profile?.bundles)) {
      bundles = (pkg.dsh?.profile?.bundles as unknown[]).filter(
        (name): name is string => typeof name === 'string' && name.length > 0,
      )
    }
  } catch {
    // 层无 package.json（如 home 层未初始化）：按无 spec 处理
  }
  return {
    source,
    file,
    doc: text === null || text.trim().length === 0 ? emptyPatchDoc() : parsePatchDoc(text),
    deps,
    bundles,
  }
}

/** 防御式读取 profileContext（不可用时返回 undefined）。 */
export function profileContextOf(
  ctx: Context,
): { name: string; patchPath: string; home: string } | undefined {
  const profile = ctx.get('profileContext') as ProfileContext | undefined
  if (profile === undefined) return undefined
  return { name: profile.name, patchPath: profile.patchPath, home: profile.home }
}

/** 读两层本机 patch（profile 层经 profileContext；home 层回退到 DSH_HOME）。 */
export async function readLocalLayers(
  profile: { patchPath: string; home: string } | undefined,
): Promise<LocalPatchLayer[]> {
  const layers: LocalPatchLayer[] = []
  if (profile !== undefined) layers.push(await readLayer('profile', profile.patchPath))
  layers.push(await readLayer('home', join(profile?.home ?? dshHomePath(), 'cordis.patch.yml')))
  return layers
}

/** 官方 Connectors 的保存草稿（固定形状）：值内嵌 `${credential:REF}` 的行、
 *  OAuth 行与带表单外字段的行映射不进来——它们在扫描侧即判为不可同步。 */
export function mcpConfigToDraft(config: Record<string, unknown>): McpServerDraft {
  const editable = editableMcpConfig(config)
  if (editable === null) throw new Error('MCP 行配置不合法，无法映射为官方保存草稿')
  const rowsOf = (values: unknown): { key: string; value: string }[] => {
    const record =
      typeof values === 'object' && values !== null && !Array.isArray(values)
        ? (values as Record<string, unknown>)
        : {}
    return Object.entries(record)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([key, value]) => ({ key: key.trim(), value }))
  }
  const args = Array.isArray(editable.args)
    ? editable.args.filter((item): item is string => typeof item === 'string')
    : []
  return {
    name: editable.serverName,
    transport: editable.transport,
    url: typeof editable.url === 'string' ? editable.url.trim() : '',
    headers: rowsOf(editable.headers),
    command: typeof editable.command === 'string' ? editable.command.trim() : '',
    // 官方写入路径对 args 先 trim 再滤空——这里先归一，写盘后的 raw 才与
    // 本机行配置对得上（下次比对不再误报 diff）
    args: args.map((arg) => arg.trim()).filter((arg) => arg !== ''),
    env: rowsOf(editable.env),
    cwd: typeof editable.cwd === 'string' ? editable.cwd.trim() : '',
    auth: 'none',
    token: '',
    clientId: '',
    scope: '',
  }
}

/** 值内嵌凭据引用（`${credential:REF}`——官方把它存进远端凭据服务，行配置里
 *  只留引用）：本机凭据不随同步走，引用过去必然失效。 */
function holdsCredentialRef(value: unknown): boolean {
  if (typeof value === 'string') return /\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}/.test(value)
  if (Array.isArray(value)) return value.some(holdsCredentialRef)
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).some(holdsCredentialRef)
  }
  return false
}

/** 值内嵌 `!!js` 表达式键（`__jsExpr`）：Loader 会在行启动时执行它，跨机同步
 *  等于把可执行表达式发去远端——不可同步。 */
function holdsJsExpression(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsJsExpression)
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return (
      typeof record.__jsExpr === 'string' ||
      Object.values(record).some(
        (item) => typeof item === 'object' && item !== null && holdsJsExpression(item),
      )
    )
  }
  return false
}

/** 一行生效配置的不可同步归类（editable 已保证 serverName / transport 合法）。 */
function mcpUnsupportedOf(config: Record<string, unknown>): McpUnsupported | undefined {
  if (config.oauth !== undefined) return 'oauth'
  if (holdsCredentialRef(config)) return 'credential-ref'
  const foreign = Object.keys(config).filter((key) => !MCP_FORM_FIELDS.has(key))
  if (foreign.length > 0) return 'foreign-fields'
  return undefined
}

/** 扫描两层本机 patch 的 MCP 行（装载官方行插件的 insert 行）：生效值按行 id
 *  fold 同 id 覆盖行（config 整体替换，同 insert 后行覆盖前行）——与官方
 *  composition 组装同构。不可同步的行保留在清单里（弹窗禁选并标注原因）。 */
export function scanMcpRows(layers: readonly LocalPatchLayer[]): LocalMcpRow[] {
  const effective = new Map<string, { source: LocalPatchLayer['source']; config: unknown }>()
  for (const layer of layers) {
    const { inserts, overrides } = scanPatchRows(layer.doc)
    for (const insert of inserts) {
      if (insert.name !== MCP_SERVER_ROW_NAME) continue
      effective.set(insert.id, { source: layer.source, config: insert.config })
    }
    for (const override of overrides) {
      const current = effective.get(override.id)
      if (current !== undefined && override.config !== undefined) current.config = override.config
    }
  }
  const rows: LocalMcpRow[] = []
  for (const [id, row] of effective) {
    const editable = editableMcpConfig(row.config)
    const invalid = editable === null || holdsJsExpression(row.config)
    const unsupported = invalid ? ('invalid' as const) : mcpUnsupportedOf(editable)
    rows.push({
      id,
      name: editable === null ? id : editable.serverName,
      source: row.source,
      summary: editable === null ? '' : mcpRowSummary(editable),
      signature: mcpSignature(row.config),
      ...(unsupported === undefined ? {} : { unsupported }),
      config: editable ?? {},
    })
  }
  rows.sort((left, right) => left.name.localeCompare(right.name))
  return rows
}

/** 本地路径安装的 spec 前缀（pnpm 的 link: / file: 协议）。 */
const LOCAL_SPEC_PATTERN = /^(link|file):/i

async function readPackageVersion(root: string): Promise<string | null> {
  try {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : null
  } catch {
    return null
  }
}

/**
 * 一条插件行的安装形态与包定位：层 dependencies 的 link:/file: spec 指向本地
 * 目录；registry 依赖的包实体在层内 node_modules（.pnpm 虚拟 store 的 symlink
 * 目标，打包前须 realpath）。定位失败保留名字，安装时按形态分流或报错。
 */
async function pluginRowMeta(
  layer: LocalPatchLayer,
  name: string,
): Promise<Pick<LocalPluginRow, 'install' | 'root' | 'version'>> {
  const spec = layer.deps[name]
  if (spec !== undefined && LOCAL_SPEC_PATTERN.test(spec)) {
    const target = spec.slice(spec.indexOf(':') + 1).trim()
    // file: 允许相对层目录；link: pnpm 一律写绝对路径
    const root =
      spec.slice(0, spec.indexOf(':')).toLowerCase() === 'file'
        ? resolve(dirname(layer.file), target)
        : target
    return { install: 'local', root, version: await readPackageVersion(root) }
  }
  const root = join(dirname(layer.file), 'node_modules', name)
  const version = await readPackageVersion(root)
  return { install: 'registry', root: version === null ? null : root, version }
}

/** 组装 wire 上的本机插件行清单（MCP 行走 scanMcpRows，同样来自 patch 层扫描）。 */
export async function composeLocalRows(layers: readonly LocalPatchLayer[]): Promise<{
  pluginRows: LocalPluginRow[]
}> {
  const pluginRows: LocalPluginRow[] = []
  const seen = new Set<string>()
  for (const layer of layers) {
    for (const insert of scanInserts(layer.doc)) {
      // 旧版 MCP patch 行（mcp-client insert）是 MCP 服务器的旧声明形态，不属于插件同步清单
      if (insert.name === MCP_PLUGIN_NAME) continue
      // 官方行插件的 mcp-server-* 行是 MCP 行（scanMcpRows 的清单），不是插件行
      if (insert.name === MCP_SERVER_ROW_NAME) continue
      // 旧无 scope 包名已被 npm 第三方占用（registry 安装会装到别人的包），不进清单；
      // scoped 自身允许进清单——勾选即强制重推，装毕重启实例生效
      if (isLegacySelfName(insert.name)) continue
      if (seen.has(insert.name)) continue
      seen.add(insert.name)
      pluginRows.push({
        id: insert.id,
        name: insert.name,
        source: layer.source,
        ...(await pluginRowMeta(layer, insert.name)),
      })
    }
    // bundles 激活清单是本机插件的主要登记处（link 安装无 patch 行）；
    // @deepseek-ai/* 是随 dsh 对齐安装的平台自带包，不进同步清单。
    for (const name of layer.bundles ?? []) {
      if (isLegacySelfName(name) || name.startsWith('@deepseek-ai/') || seen.has(name)) continue
      seen.add(name)
      pluginRows.push({
        id: name,
        name,
        source: layer.source,
        ...(await pluginRowMeta(layer, name)),
      })
    }
  }
  pluginRows.sort((left, right) => left.name.localeCompare(right.name))
  return { pluginRows }
}
