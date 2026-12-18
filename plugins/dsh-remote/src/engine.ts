import type { SshExec, SshTarget } from './ssh'
import { SshFailure, mergedOutput, shQuote, summarizeOutput } from './ssh'
import { errMsg } from '@dsh-plugins/shared'
import { buildAccessUrl, parseLaunchFromLog, type RemoteLaunch } from './launch'
import {
  buildHealthCommand,
  buildLaunchCommand,
  buildAddressProbe,
  buildPollCommand,
  buildPortProbeCommand,
  buildStopCommand,
  buildUnitContent,
  buildUnitPortProbe,
  UNIT_LOG,
  UNIT_NAME,
  type ServicePaths,
} from './service'
import {
  normalizeConnection,
  normalizeSecret,
  normalizeTarget,
  readStore,
  toRemoteConnection,
  writeStore,
  ValidationError,
  type StoredConnection,
  type SyncManifest,
  type StoreFile,
} from './connections'
import {
  collectSkillFiles,
  composeLocalRows,
  mcpConfigToDraft,
  scanMcpRows,
  type LocalPatchLayer,
  type SkillsRoot,
} from './localenv'
import {
  REMOTE_PLUGIN_NAME,
  REMOTE_PROFILE,
  compareDshVersion,
  dshDrift,
  isLegacySelfName,
  mcpRefKey,
  mcpRowSummary,
  mcpSignature,
  accessHostDisplay,
  targetRequiresSecret,
  PAYLOAD_PATH,
  RESTART_INSTANCE_PATH,
  SYNC_FACTS_PATH,
  SYNC_PROMPT_PATH,
  SYNC_SKILLS_PATH,
  type ConnOp,
  type ConnRow,
  type ConnState,
  type GatewayAnswer,
  type McpServerDraft,
  type InstanceRouteAnswer,
  type RegistryPluginInstall,
  type RemoteFactsResponse,
  type RemoteInventoryResponse,
  type RemoteMcpFact,
  type RemotePluginFact,
  type RemotePromptFact,
  type RemoteSkillFact,
  type SkillSyncPayload,
  type RunningHealth,
  type SaveRequest,
  type SshErrorKind,
  type SyncKind,
  type TestRequest,
  type TestResponse,
  type VersionDrift,
} from './shared'

/** 标记行协议：远端探查命令以 `__KEY__<值>` 单行输出多个事实（值内换行由
 *  发送侧 tr 压平），一次建连拿全——Windows 无连接复用，必经探查从六次
 *  建连缩成一次。 */
function markedValues(stdout: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^__([A-Z]+)__(.*)$/.exec(line)
    if (match !== null) values.set(match[1], match[2])
  }
  return values
}

/** 工具链探查结果（null = 缺失或版本不达标；错误文本不冒充版本）。 */
export interface ToolProbe {
  node: string | null
  npm: string | null
  pnpm: string | null
}

/**
 * 远端插件管理网关 installBundle / removeBundle 的结果形状（官方 ChangeResult
 * 中本插件消费的子集；字段以官方 typert 为准，未知字段容忍不读）。
 */
interface GatewayChangeResult {
  application: 'failed' | 'applied' | 'cancelled' | 'restart-required' | 'overridden'
  error?: { code?: string; diagnostic?: string }
  packageResult?: { kind?: string; output?: string }
  pendingBuilds?: string[]
  bundle?: string
  version?: string
}

/** 远端 Connectors watchServers 首帧（官方 CustomServersList）里本插件消费的形状。 */
export interface RemoteServersFrame {
  /** 官方乐观并发 revision：saveServer 必须携带它，行被别人先改即 conflict。 */
  revision: string
  servers: RemoteMcpFact[]
}

/** 解析 watchServers 首帧；不可用（实例缺 configuration editor / plugin
 *  manager / credentials / MCP manager）或形状不合回 null——按「无法比对」
 *  降级，弹窗不阻断同步。raw 读不出的行签名记 null（该行无法比对）。 */
export function parseRemoteServersFrame(value: unknown): RemoteServersFrame | null {
  if (typeof value !== 'object' || value === null) return null
  const list = value as { available?: unknown; revision?: unknown; servers?: unknown }
  if (list.available !== true || typeof list.revision !== 'string' || !Array.isArray(list.servers))
    return null
  const servers: RemoteMcpFact[] = []
  for (const item of list.servers) {
    if (typeof item !== 'object' || item === null) return null
    const view = item as Record<string, unknown>
    if (typeof view.name !== 'string' || typeof view.id !== 'string') return null
    const raw =
      typeof view.raw === 'object' && view.raw !== null && !Array.isArray(view.raw)
        ? (view.raw as Record<string, unknown>)
        : null
    const state = view.state === 'on' || view.state === 'off' || view.state === 'failed' ? view.state : 'off'
    servers.push({
      id: view.id,
      name: view.name,
      signature: raw === null ? null : mcpSignature(raw),
      summary: raw === null ? '' : mcpRowSummary(raw),
      state,
      ...(state === 'failed' && typeof view.error === 'string' && view.error.length > 0
        ? { error: view.error }
        : {}),
      inherited: view.inherited === true,
    })
  }
  return { revision: list.revision, servers }
}

/** sync-facts 响应的宽容形状校验（远端同版本插件产出；畸形按不可比对降级）。 */
function isRemoteFacts(value: unknown): value is RemoteFactsResponse {
  if (typeof value !== 'object' || value === null) return false
  const record = value as { skills?: unknown; prompts?: unknown }
  const skills = record.skills
  if (typeof skills !== 'object' || skills === null) return false
  const rowsOf = skills as Record<string, unknown>
  for (const key of ['user-dsh', 'user-agents'] as const) {
    const rows = rowsOf[key]
    if (!Array.isArray(rows)) return false
    for (const row of rows) {
      if (typeof row !== 'object' || row === null) return false
      if (typeof (row as { name?: unknown }).name !== 'string') return false
    }
  }
  const prompts = record.prompts
  if (typeof prompts !== 'object' || prompts === null) return false
  return typeof (prompts as { exists?: unknown }).exists === 'boolean'
}

/** `主.次.patch` 版本三元组。 */
export interface Semver {
  major: number
  minor: number
  patch: number
}

/** 解析 `v主.次.patch` 版本号（容忍尾缀）；畸形输出为 null。 */
export function parseSemver(raw: string): Semver | null {
  const match = /^v(\d+)\.(\d+)\.(\d+)/.exec(raw)
  return match === null ? null : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

/** 逐段数值比较：version 不低于 floor 为 true。 */
export function semverAtLeast(version: Semver, floor: Semver): boolean {
  if (version.major !== floor.major) return version.major > floor.major
  if (version.minor !== floor.minor) return version.minor > floor.minor
  return version.patch >= floor.patch
}

/** 远端 Node 部署下限：与本插件 engines.node 同值（远端实例与本机宿主同栈）。 */
const NODE_FLOOR: Semver = { major: 24, minor: 22, patch: 3 }

/** 解析一次性工具链探查输出；畸形输出按整体不可用处理（保守失败）。 */
export function parseToolProbe(stdout: string): ToolProbe {
  const values = markedValues(stdout)
  const version = (key: string, pattern: RegExp): string | null => {
    const value = values.get(key)
    return value !== undefined && pattern.test(value) ? value : null
  }
  // Node 在存在性之上校验部署下限：过低的版本装不出可用的 dsh，与缺失同样不可用
  const nodeRaw = version('NODE', /^v\d/)
  const nodeSemver = nodeRaw === null ? null : parseSemver(nodeRaw)
  return {
    node: nodeSemver !== null && semverAtLeast(nodeSemver, NODE_FLOOR) ? nodeRaw : null,
    npm: version('NPM', /^\d/),
    pnpm: version('PNPM', /^\d/),
  }
}

/** 解析服务事实探查输出（HOME / DSHBIN / PATH）：systemd 用户单元内容的原料，
 *  任一缺失为 null（由 ensureDeployed 在启动段前校验并显式报错）。端口不在其中
 *  ——它由既有单元或端口探测单独决定（见 parseUnitPort / parsePort）。 */
export function parseServiceProbe(
  stdout: string,
): Omit<ServicePaths, 'port' | 'host' | 'trustedHost'> | null {
  const values = markedValues(stdout)
  const home = values.get('HOME') ?? ''
  const dshPath = values.get('DSHBIN') ?? ''
  const path = values.get('PATH') ?? ''
  if (home === '' || dshPath === '' || path === '') return null
  return { home, dshPath, path }
}

/** 绑定地址候选（部署探查 `__ADDRS__` 标记，`hostname -I` 的空格分隔清单）：
 *  只保留合法的非回环 IPv4 字面量，顺序即探测顺序（首个惯例是主网卡）。 */
export function parseCandidateAddresses(raw: string): string[] {
  const out: string[] = []
  for (const token of raw.trim().split(/\s+/)) {
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(token)) continue
    const octets = token.split('.').map(Number)
    if (octets.some((value) => value > 255)) continue
    if (octets[0] === 127 || octets[0] === 0) continue
    if (!out.includes(token)) out.push(token)
  }
  return out
}

/** 有效端口：非数字、privileged 端口（< 1024）与越界值一律不认。旧版本单元里
 *  的 `--port 0` 也在这一步被识别为「没有端口」，触发重选并改写单元。 */
export function parsePort(raw: string | undefined): number | null {
  if (raw === undefined || !/^[0-9]{1,5}$/.test(raw)) return null
  const port = Number(raw)
  return port >= 1024 && port <= 65535 ? port : null
}

/** 既有单元里的端口（部署段探查的 `__UNITPORT__` 标记）：有则沿用——端口稳定
 *  是「重启不换访问地址」的前提，也是不每次重写单元、不额外 restart 的前提。 */
export function parseUnitPort(stdout: string): number | null {
  return parsePort(markedValues(stdout).get('UNITPORT'))
}

/** 存活核实结果（buildHealthCommand 的标记行）：systemd 眼中的单元状态 + 日志
 *  尾部。心跳判死之后才取一次，只读。 */
export interface LivenessFacts {
  /** ActiveState（active / activating / inactive / failed / …）；读不到为 null。 */
  active: string | null
  /** SubState（running / dead / auto-restart / …）；读不到为 null。 */
  sub: string | null
  /** NRestarts：systemd 自动拉起过几次；读不到为 null。 */
  restarts: number | null
  /** 日志尾部原文（远端把多行压成 `|`，这里还原）。 */
  log: string
  /** 远端没有 systemctl（单元不可能由 systemd 托管，按无法核实处理）。 */
  noSystemd: boolean
}

/** 解析存活核实输出；畸形输出按「读不到」处理（active 为 null），由调用方按
 *  无法核实降级——绝不在读不到状态时凭空判死并重启实例。 */
export function parseLivenessFacts(stdout: string): LivenessFacts {
  const values = markedValues(stdout)
  const active = (values.get('ACTIVE') ?? '').trim()
  const sub = (values.get('SUB') ?? '').trim()
  const restarts = Number.parseInt((values.get('RESTARTS') ?? '').trim(), 10)
  return {
    active: active.length === 0 ? null : active,
    sub: sub.length === 0 ? null : sub,
    restarts: Number.isInteger(restarts) ? restarts : null,
    log: (values.get('LOG') ?? '').replace(/\|+$/, '').split('|').join('\n'),
    noSystemd: values.has('NOSYSTEMD'),
  }
}

/** 经访问地址问到的远端实例运行身份：ok 携带 apply 时定格的版本快照；404 =
 *  实例运行着未带版本接口的旧插件；其余失败（HTTP 状态或网络 / 认证错误）。
 *  语义见 host index.ts 的 instanceVersion 接线。 */
export type InstanceVersion =
  { ok: true; dsh: string | null; plugin: string | null } | { ok: false; http?: number; error?: string }

/** 引擎的外部效应面（测试注入 fake 用；生产接线见 host index.ts）。 */
export interface EngineDeps {
  exec: SshExec
  /** 本机（浏览器所在机器）到实例地址端口的 TCP 可达性：健康检查（HTTP）失败
   *  时区分「网络不通」与「实例病了」——不通属防火墙 / 路由问题，重启实例
   *  无益，显式报错。 */
  instanceReachable(host: string, port: number): Promise<boolean>
  healthCheck(url: string): Promise<boolean>
  /** 经访问地址问远端实例的运行版本（token 换 Cookie 后 GET /version）。 */
  instanceVersion(accessUrl: string): Promise<InstanceVersion>
  /** 经访问地址调用远端实例官方网关（POST /api/<namespace>/<method> RPC，token
   *  换 Cookie 认证）。网络层失败直接 throw；RPC 信封级拒绝按 ok: false 返回，
   *  业务失败（安装失败 / build-blocked）在结果值内部表达。 */
  callGateway(accessUrl: string, method: string, args: Record<string, unknown>): Promise<GatewayAnswer>
  /** 经访问地址打开远端实例官方流式网关的 WebSocket mux，取该逻辑流的首个
   *  数据帧（MCP 同步的 Connectors 通道：watchServers 的清单 + revision）。
   *  应答语义与 callGateway 同（ok: false = 协议级失败）。 */
  gatewayStreamFirst(
    accessUrl: string,
    endpoint: string,
    args: Record<string, unknown>,
  ): Promise<GatewayAnswer>
  /** 经访问地址调用远端实例里本插件自己注册的路由（与 /version 同一道实例
   *  browser-auth 栅栏；MCP 之外的同步事实与写入走这里）。网络层失败直接
   *  throw；HTTP 状态与应答原文交引擎解释。 */
  instanceRoute(
    accessUrl: string,
    path: string,
    payload: { json?: unknown; bytes?: Uint8Array },
  ): Promise<InstanceRouteAnswer>
  /** 收集勾选技能的全部文件（镜像指纹口径；skills 同步负载）。 */
  collectSkillFiles(
    root: SkillsRoot,
    names: readonly string[],
  ): Promise<{ name: string; files: { path: string; contentBase64: string }[] }[]>
  /** 读本机文件字节（payload tgz 上传实例路由用）。 */
  readFileBytes(path: string): Promise<Uint8Array>
  /** 单文件二进制推送（tgz 落盘远端 payload 目录）——仅部署段自装用（同步域
   *  的 payload 上传已切实例路由）。 */
  pushFile(target: SshTarget, localPath: string, remoteDir: string, fileName: string): Promise<void>
  readLocalLayers(): Promise<LocalPatchLayer[]>
  scanSkills(): Promise<
    { key: 'user-dsh' | 'user-agents'; path: string; rows: { name: string; digest: string | null }[] }[]
  >
  /** 本机全局指令文件（AGENTS.md）原文；文件不存在为 null。 */
  readPrompt(): Promise<string | null>
  /** 本机 dsh 运行时版本的现读值（部署对齐目标 + 版本漂移基准）；读不到为
   *  null = 连接部署段直接失败（禁止回退安装 latest）。与 /version 自报的
   *  进程启动快照是两个口径：readHostDshVersion 每次调用读盘，宿主磁盘不
   *  经本插件改动，现读能让「本机已升级、宿主未重启」立刻成为升级远端的依据；
   *  远端实例进程的磁盘会被部署段升级，其自报必须用快照（见 host index.ts）。 */
  currentDshVersion(): Promise<string | null>
  /** 本插件版本（package.json；部署版本对比目标）；未知为 null。 */
  localPluginVersion: string | null
  /** 本地打包本插件 tgz（部署自装用）；失败抛 SshFailure。 */
  packPlugin(): Promise<{ path: string; fileName: string }>
  /** 本地打包任意本机插件包根目录（插件同步传输用）；失败抛 SshFailure。 */
  packPackage(root: string): Promise<{ path: string; fileName: string }>
  homeDir: string
  now(): string
  delay(ms: number): Promise<void>
}

/** 操作被占用（路由转 409）。 */
export class BusyError extends Error {
  constructor(message = '该连接已有操作进行中') {
    super(message)
  }
}

/** 找不到连接（路由转 404）。 */
export class NotFoundError extends Error {
  constructor(id: string) {
    super(`没有找到 id 为「${id}」的连接`)
  }
}

/** 需要口令但当前没有（路由转 409，面板据此弹口令输入框）。 */
export class SecretRequiredError extends Error {
  constructor(message = '该连接需要登录密码：请先在面板输入密码') {
    super(message)
  }
}

/** 心跳看门狗的历史（独立于 running 事实：running 被重建时不清零，收敛次数
 *  才数得准）。 */
interface HealthRuntime {
  /** 上次探测时刻（epoch ms；NaN = 从没探过）。 */
  checkedAt: number
  /** 连续失败次数（成功即清零）。 */
  failures: number
  /** 连续成功次数：用于「稳定健康过一段时间」才清零收敛计数。 */
  okStreak: number
  /** 探测进行中（同一连接不并发探）。 */
  probing: boolean
  /** 在这之前不再探测（核实之后的退避，避免对坏实例刷 ssh）。 */
  pausedUntil: number
  /** 连续自动收敛次数：达到上限即判死并停手（防崩溃循环里无限重连）。 */
  recoveries: number
}

interface ConnRuntime {
  phase: ConnState['phase']
  op: ConnOp | null
  /** 最近一次操作的 kind 与步骤时间线（面板 spinner 浮层 / 失败详情弹窗）。 */
  progress: ConnState['progress']
  error: ConnState['error']
  running: ConnState['running']
  /** 部署段探查定格的远端 $HOME 绝对路径（payload 的绝对 spec 拼装用——网关
   *  spec 不经 shell，`~` 不展开）；随 running 一起失效。 */
  remoteHome: string | null
  lastSync: ConnState['lastSync']
  health: HealthRuntime
}

function freshHealth(): HealthRuntime {
  return {
    checkedAt: Number.NaN,
    failures: 0,
    okStreak: 0,
    probing: false,
    pausedUntil: 0,
    recoveries: 0,
  }
}

function freshRuntime(): ConnRuntime {
  return {
    phase: 'idle',
    op: null,
    progress: null,
    error: null,
    remoteHome: null,
    running: null,
    lastSync: { skills: null, mcp: null, plugins: null, prompts: null },
    health: freshHealth(),
  }
}

const CONNECT_POLL_INTERVAL_MS = 2_000
// 就绪窗口必须覆盖完整冷启动：MCP server 串行启动且各自现场下载依赖
// （npm / uv 各约 2 分钟，实测两个 MCP ≈ 4 分钟）——180s 会让「断开 → 重连」
// 这种必走冷启动的路径必然超时（实际发生过），放宽到 5 分钟。
const CONNECT_POLL_LIMIT_MS = 300_000
const HEALTH_RETRY = 8
const HEALTH_INTERVAL_MS = 1_000
/** 单次远端操作（安装 / 网关调用等）的超时上限；同步安装与 CLI 时代同值。 */
export const OP_TIMEOUT_MS = 600_000
/** 存活心跳间隔（面板轮询驱动；10s ≈ 每两次轮询探一次本地回环请求）。 */
const HEARTBEAT_INTERVAL_MS = 10_000
/** 连续失败多少轮才当回事：宿主休眠、systemd 重启窗口、远端瞬时卡顿都在这条
 *  阈值内被吸收；真正的死掉要 3 次 × 10s ≈ 30s 才判定。 */
const HEARTBEAT_FAILURE_LIMIT = 3
/** 核实之后的退避：实例「活着但不应答」时不要每 10s 建一次 ssh。 */
const HEALTH_PAUSE_MS = 60_000
/** 一轮掉线里最多自动收敛几次；连续健康两轮（≈20s）才把计数清零，防止
 *  「起来就崩」的实例把重连变成风暴。 */
const RECOVERY_LIMIT = 3
const RECOVERY_RESET_STREAK = 2
export class RemoteEngine {
  private store: StoreFile = { version: 3, connections: [], manifest: {} }
  private readonly runtimes = new Map<string, ConnRuntime>()
  /** 「记住密码」关闭时的口令：只驻内存，宿主退出 / 删除连接 / 改认证方式即消失。 */
  private readonly sessionSecrets = new Map<string, string>()
  private loaded = false

  constructor(private readonly deps: EngineDeps) {}

  private runtimeOf(id: string): ConnRuntime {
    let runtime = this.runtimes.get(id)
    if (runtime === undefined) {
      runtime = freshRuntime()
      this.runtimes.set(id, runtime)
    }
    return runtime
  }

  private manifestOf(id: string): SyncManifest {
    return this.store.manifest[id] ?? { skills: {}, mcp: [], plugins: [], prompts: false }
  }

  private async persist(): Promise<void> {
    await writeStore(this.deps.homeDir, this.store)
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.store = await readStore(this.deps.homeDir)
    for (const connection of this.store.connections) this.runtimeOf(connection.id)
    this.loaded = true
  }

  rows(): ConnRow[] {
    return this.store.connections.map((connection) => ({
      ...toRemoteConnection(connection, this.sessionSecrets.has(connection.id)),
      state: this.stateOf(connection.id),
    }))
  }

  stateOf(id: string): ConnState {
    const runtime = this.runtimeOf(id)
    return {
      phase: runtime.phase,
      op: runtime.op === null ? null : { ...runtime.op },
      progress:
        runtime.progress === null
          ? null
          : { kind: runtime.progress.kind, steps: runtime.progress.steps.map((step) => ({ ...step })) },
      running: runtime.running,
      error: runtime.error,
      lastSync: {
        skills: runtime.lastSync.skills === null ? null : { ...runtime.lastSync.skills },
        mcp: runtime.lastSync.mcp === null ? null : { ...runtime.lastSync.mcp },
        plugins: runtime.lastSync.plugins === null ? null : { ...runtime.lastSync.plugins },
        prompts: runtime.lastSync.prompts === null ? null : { ...runtime.lastSync.prompts },
      },
    }
  }

  connectionOf(id: string): StoredConnection {
    const connection = this.store.connections.find((candidate) => candidate.id === id)
    if (connection === undefined) throw new NotFoundError(id)
    return connection
  }

  /** 当前可用口令：落盘优先，其次本次运行的内存口令；别名恒为 null。 */
  private secretOf(connection: StoredConnection): string | null {
    if (connection.target.kind === 'alias') return null
    return connection.secret ?? this.sessionSecrets.get(connection.id) ?? null
  }

  /** 引擎各流程统一用「连接目标 + 当前口令」调用 ssh。 */
  private sshTargetOf(connection: StoredConnection): SshTarget {
    return { target: connection.target, secret: this.secretOf(connection) }
  }

  private ensureSecret(connection: StoredConnection): void {
    if (targetRequiresSecret(connection.target) && this.secretOf(connection) === null) {
      throw new SecretRequiredError()
    }
  }

  /** 保存后的口令落点：记住 → 落盘由连接携带；不记住 → 只进内存；清除 → 两处都删。 */
  private stashSecret(connection: StoredConnection, secret: string | null): void {
    if (secret === null || connection.secret !== null) this.sessionSecrets.delete(connection.id)
    else this.sessionSecrets.set(connection.id, secret)
  }

  async save(request: SaveRequest): Promise<{ id: string }> {
    await this.load()
    const previous = request.id === undefined ? undefined : this.connectionOf(request.id)
    // save 只管基本信息。没有「断开」操作，改目标的路径是删除后重建。
    // 同步勾选不经 save（随 startSync 直传），无此限制。
    if (previous !== undefined && this.runtimeOf(previous.id).running !== null) {
      throw new BusyError('连接使用中不能修改基本信息；如需更换目标请删除连接后重建')
    }
    const ids = new Set(
      this.store.connections
        .filter((candidate) => candidate.id !== previous?.id)
        .map((candidate) => candidate.id),
    )
    const normalized = await normalizeConnection(
      request,
      ids,
      this.deps.now(),
      previous,
      // 表单留空 = 保持：来源是「实际可用」的口令，可能只在内存里
      previous === undefined ? null : this.secretOf(previous),
    )
    const connection = normalized.connection
    if (previous === undefined) this.store.connections.push(connection)
    else
      this.store.connections = this.store.connections.map((row) =>
        row.id === connection.id ? connection : row,
      )
    this.runtimeOf(connection.id)
    this.stashSecret(connection, normalized.secret)
    await this.persist()
    return { id: connection.id }
  }

  async remove(id: string): Promise<void> {
    await this.load()
    this.connectionOf(id)
    const runtime = this.runtimeOf(id)
    if (runtime.op !== null) throw new BusyError()
    // 删除 = 本地全清（运行中也可删）；远端实例与 ~/.dsh/dsh-remote/ 产物保留，
    // 由用户自理。
    this.store.connections = this.store.connections.filter((candidate) => candidate.id !== id)
    delete this.store.manifest[id]
    this.runtimes.delete(id)
    this.sessionSecrets.delete(id)
    await this.persist()
  }

  /** 现场补口令（POST /secret）：只进内存，永不落盘。 */
  async setSessionSecret(id: string, secret: string): Promise<void> {
    await this.load()
    const connection = this.connectionOf(id)
    if (connection.target.kind === 'alias') {
      throw new ValidationError('别名连接的认证由 ~/.ssh/config 决定，不使用面板口令')
    }
    const value = normalizeSecret(secret)
    if (value === null || value === undefined) throw new ValidationError('口令不能为空')
    this.sessionSecrets.set(id, value)
  }

  /** 同步预占操作位（互斥在事件循环同一 tick 内完成，双击不会双跑）。
   *  本机缺 ssh 的失败分类由 ssh 执行器在 spawn 时给出（local-tool-missing）。 */
  private beginOp(id: string, op: ConnOp, phase: ConnRuntime['phase']): StoredConnection {
    const connection = this.connectionOf(id)
    // 密码登录却没有可用口令（典型：宿主重启后会话口令丢了）：显式要口令，
    // 不把一次注定失败的认证当成连接失败
    this.ensureSecret(connection)
    const runtime = this.runtimeOf(id)
    if (runtime.op !== null) throw new BusyError()
    runtime.op = op
    // 新操作开始即重置过程时间线（旧过程随上一操作的终态展示完它的使命）
    runtime.progress = { kind: op.kind, steps: [] }
    runtime.error = null
    runtime.phase = phase
    return connection
  }

  private settle(id: string, phase: ConnRuntime['phase']): void {
    const runtime = this.runtimeOf(id)
    runtime.op = null
    runtime.phase = phase
  }

  private fail(id: string, error: unknown): void {
    const runtime = this.runtimeOf(id)
    // 同步操作的失败不等于连接中断（连接仍在 running）；其余失败清空运行态。
    const keepRunning = runtime.op?.kind.startsWith('sync-') && runtime.running !== null
    if (!keepRunning) {
      runtime.running = null
      runtime.remoteHome = null
    }
    runtime.op = null
    runtime.phase = keepRunning ? 'running' : 'error'
    runtime.error =
      error instanceof SshFailure
        ? {
            message: error.message,
            kind: error.kind,
            detail: error.detail,
            ...(error.pendingBuilds === undefined ? {} : { pendingBuilds: error.pendingBuilds }),
          }
        : { message: errMsg(error), kind: 'unknown' }
  }

  private step(id: string, step: string, detail?: string): void {
    const runtime = this.runtimeOf(id)
    if (runtime.progress === null) return
    runtime.progress = {
      ...runtime.progress,
      steps: [...runtime.progress.steps, { step, detail, at: this.deps.now() }],
    }
  }

  private restPhase(runtime: ConnRuntime): 'idle' | 'running' {
    return runtime.running !== null ? 'running' : 'idle'
  }

  /**
   * 表单里的无状态探针（POST /test）：不占连接操作位、不改卡片阶段、不需要
   * 先保存——只回报远端 node / npm / dsh 三段版本。口令来源：表单本次输入的
   * 优先，其次 id 对应连接的已保存 / 会话口令。
   */
  async probe(request: TestRequest): Promise<TestResponse> {
    await this.load()
    const target = await normalizeTarget(request.target)
    const submitted = normalizeSecret(request.secret)
    const secret =
      submitted !== undefined
        ? submitted
        : request.id === undefined
          ? null
          : this.secretOf(this.connectionOf(request.id))
    if (targetRequiresSecret(target) && secret === null) throw new SecretRequiredError()
    const sshTarget: SshTarget = { target, secret }
    try {
      const combined = await this.deps.exec(
        sshTarget,
        `node -v && npm -v && (dsh -V || true); ${buildAddressProbe()}`,
        {
          timeoutMs: 20_000,
        },
      )
      const lines = combined.stdout.trim().split(/\r?\n/)
      return {
        ok: true,
        nodeVersion: lines[0] ?? null,
        npmVersion: lines[1] ?? null,
        dshVersion: lines[2] && lines[2].length > 0 ? lines[2] : null,
        bindAddresses: parseCandidateAddresses(markedValues(combined.stdout).get('ADDRS') ?? ''),
        error: null,
      }
    } catch (error) {
      const failure = error instanceof SshFailure ? error : new SshFailure('unknown', errMsg(error))
      if (failure.kind === 'remote-cmd-failed') {
        // 连接通但 node 缺失：算探针结果而非连接故障
        const node = await this.deps.exec(sshTarget, 'node -v || true')
        return {
          ok: false,
          nodeVersion: node.code === 0 && node.stdout.trim().length > 0 ? node.stdout.trim() : null,
          npmVersion: null,
          dshVersion: null,
          bindAddresses: [],
          error: { message: failure.message, kind: failure.kind },
        }
      }
      return {
        ok: false,
        nodeVersion: null,
        npmVersion: null,
        dshVersion: null,
        bindAddresses: [],
        error: { message: failure.message, kind: failure.kind },
      }
    }
  }

  startConnect(id: string): void {
    const connection = this.beginOp(id, { kind: 'connect' }, 'deploying')
    this.step(id, 'probe-node')
    void this.runConnect(connection)
  }

  /** 连接的部署段：环境探针 + 绑定地址决策 + dsh 版本对齐 + 本插件安装；
   *  已装齐时立即完成。
   *  失败原样抛给 runConnect 的 catch 统一 fail（error 阶段）。
   *  十二项只读事实（node/npm/pnpm 版本、pnpm 全局 bin 目录、dsh 版本、插件 package.json、profile 登记、
   *  HOME / dsh 路径 / 登录 PATH 三项服务事实、网卡地址、既有单元端口）经一条
   *  标记行命令一次拿全——探查彼此无依赖，Windows（无连接复用）下必经建连
   *  从十二次缩成一次。
   *  端口只在单元里没有有效值时才探测（多一次建连，仅首连 / 旧单元迁移时发生）。
   *  wantVersion 由 runConnect 传入（本机现读目标，与实例版本判定共用同一值）。
   *  dsh 对齐是方向感知的：远端旧于目标才安装升级；远端新于目标**不降级**
   *  （本机落后不强制，返回值 machine.dsh 记远端实际版本，由面板提示升级本机）。
   *  返回值还携带机器事实（node / npm / dsh，与表单「测试」同一组查询的定格），
   *  由 runConnect 写进 running 供面板展示。 */
  private async ensureDeployed(
    id: string,
    wantVersion: string,
  ): Promise<{ paths: ServicePaths; machine: { node: string; npm: string; dsh: string } }> {
    const target = this.sshTargetOf(this.connectionOf(id))
    const remoteModulePkg = `~/.dsh/profiles/${REMOTE_PROFILE}/node_modules/${REMOTE_PLUGIN_NAME}/package.json`
    const remoteProfilePkg = `~/.dsh/profiles/${REMOTE_PROFILE}/package.json`

    this.step(id, 'probe', 'node / npm / pnpm / dsh / systemd')
    const probeCommand = [
      'echo __NODE__"$(node -v 2>&1)"',
      'echo __NPM__"$(npm -v 2>&1)"',
      'echo __PNPM__"$(pnpm -v 2>&1)"',
      // pnpm 全局 bin 目录：判定当前 dsh 是否由 pnpm 管理，升级必须打到同一份
      // 安装（npm -g 会装到 npm 的 prefix，被 PATH 上更靠前的 pnpm 副本遮住）。
      'echo __PNPMBIN__"$(pnpm bin -g 2>/dev/null)"',
      'echo __DSH__"$(dsh -V 2>&1)"',
      `echo __PLUGIN__"$(cat ${remoteModulePkg} 2>/dev/null | tr -d '\\n\\r')"`,
      `(grep -q ${shQuote(REMOTE_PLUGIN_NAME)} ${remoteProfilePkg} && echo __REG__1) || echo __REG__0`,
      'echo __HOME__"$HOME"',
      'echo __DSHBIN__"$(command -v dsh 2>/dev/null)"',
      'echo __PATH__"$PATH"',
      buildAddressProbe(),
      buildUnitPortProbe(),
    ].join('; ')
    const probe = await this.deps.exec(target, probeCommand)
    const tools = parseToolProbe(probe.stdout)
    const probeDetail = mergedOutput(probe.stdout, probe.stderr)
    if (tools.node === null) {
      // 版本过低与缺失同为探查失败；有可解析的版本值时按过低口径给出升级指引
      const rawNode = markedValues(probe.stdout).get('NODE') ?? ''
      const floor = `${NODE_FLOOR.major}.${NODE_FLOOR.minor}.${NODE_FLOOR.patch}`
      throw new SshFailure(
        'remote-cmd-failed',
        parseSemver(rawNode) === null
          ? `远端未安装 Node（部署要求 ≥${floor}）`
          : `远端 Node ${rawNode} 低于部署要求 ${floor}+，请升级远端 Node 或改用其他登录方式`,
        probeDetail,
      )
    }
    if (tools.npm === null) throw new SshFailure('remote-cmd-failed', '远端未安装 npm', probeDetail)

    // pnpm 缺失不自动装（corepack enable 会写系统目录且新版 Node 不再附带）：
    // 显式失败并指路，由用户在远端自行装好后重试。
    if (tools.pnpm === null) {
      throw new SshFailure(
        'remote-cmd-failed',
        '远端未安装 pnpm：请在远端执行 corepack enable 或 npm install -g pnpm 后重试（插件安装依赖它）',
        probeDetail,
      )
    }
    this.step(id, 'ensure-pnpm', `node ${tools.node} / npm ${tools.npm} / pnpm ${tools.pnpm}`)

    // 远端 dsh 版本对齐本机；目标（本机现读）解析失败直接终止——npm 的 latest
    // 标签可能落后于 next（实测 latest=0.1.7-rc.2、0.2 线在 next），回退安装会
    // 装出旧版本线，触发插件的 engines 版本闸门。null 在 runConnect 已拦截。
    this.step(id, 'install-dsh', wantVersion)
    const remoteDshRaw = markedValues(probe.stdout).get('DSH')
    // 服务事实取自探查；dsh 此刻未装（路径空）时由安装命令附带补齐——npm 全局
    // bin 目录在装与不装之间不变，但路径必须以装完后的实况为准。
    let servicePaths = parseServiceProbe(probe.stdout)
    // 远端 dsh 的实际版本：装与不装都以最终事实为准（machine.dsh 面板展示用）。
    // 未装（命令输出错误文本）或输出畸形时在安装分支里被替换为 wantVersion。
    let effectiveDsh = remoteDshRaw ?? ''
    const relation = remoteDshRaw === undefined ? null : compareDshVersion(remoteDshRaw, wantVersion)
    if (relation !== null && relation > 0) {
      // 远端新于本机：不降级（本机落后只提示不强制）——磁盘与进程保持一致的
      // 较新版本，降级会让下次 systemd 重启把实例拉回旧版本线
      this.step(id, 'dsh-newer', `远端 dsh ${remoteDshRaw} 新于本机 ${wantVersion}，跳过降级`)
    } else if (remoteDshRaw !== wantVersion) {
      const pnpmBin = (markedValues(probe.stdout).get('PNPMBIN') ?? '').trim().replace(/\/+$/, '')
      const pnpmManaged = pnpmBin !== '' && (servicePaths?.dshPath ?? '').startsWith(`${pnpmBin}/`)
      const installCommand = pnpmManaged
        ? `pnpm add -g ${shQuote(`@deepseek-ai/dsh@${wantVersion}`)}`
        : `npm install -g ${shQuote(`@deepseek-ai/dsh@${wantVersion}`)}`
      const install = await this.deps.exec(
        target,
        `${installCommand} && echo __DSHBIN__"$(command -v dsh 2>/dev/null)" && echo __DSHV__"$(dsh -V 2>&1)"`,
        {
          timeoutMs: OP_TIMEOUT_MS,
        },
      )
      if (install.code !== 0) {
        // pnpm/npm 的真实错误常打在 stdout，摘要与全文都合并两路输出
        throw new SshFailure(
          'remote-cmd-failed',
          `远端安装 @deepseek-ai/dsh 失败：${summarizeOutput(install.stdout, install.stderr)}`,
          mergedOutput(install.stdout, install.stderr),
        )
      }
      // 安装命令退出码 0 不等于当前 PATH 上的 dsh 已换版本：必须读回 dsh -V，
      // 否则 pnpm 副本遮住 npm 新装副本时会把旧版本实例当成功升级继续启动。
      const after = markedValues(install.stdout)
      const settledDsh = (after.get('DSHV') ?? '').trim()
      const settledBin = (after.get('DSHBIN') ?? '').trim()
      this.step(id, 'verify-dsh', settledDsh === '' ? '未读到 dsh -V 输出' : settledDsh)
      if (settledDsh !== wantVersion) {
        throw new SshFailure(
          'remote-cmd-failed',
          settledDsh === ''
            ? `远端安装 @deepseek-ai/dsh@${wantVersion} 后读不到 dsh -V 输出（当前 dsh：${settledBin === '' ? '未解析到' : settledBin}）`
            : `远端安装 @deepseek-ai/dsh@${wantVersion} 后 dsh -V 仍为 ${settledDsh}（当前 dsh：${settledBin === '' ? '未解析到' : settledBin}）：PATH 上可能有另一份 dsh 安装`,
          mergedOutput(install.stdout, install.stderr),
        )
      }
      // 装完后补齐 dsh 路径（探查时未装为空）；HOME / PATH 仍取原探针事实。
      if (settledBin !== '') {
        if (servicePaths !== null) {
          servicePaths = { ...servicePaths, dshPath: settledBin }
        } else {
          const facts = markedValues(probe.stdout)
          const home = facts.get('HOME') ?? ''
          const path = facts.get('PATH') ?? ''
          if (home !== '' && path !== '') servicePaths = { home, dshPath: settledBin, path }
        }
      }
      effectiveDsh = settledDsh
    }

    // 远端默认只装本插件——tgz 推送安装（无 scope 包名 dsh-remote 在 npm 已被第三方
    // 包占用，不能走 registry）；版本与 profile 登记都一致时跳过。
    this.step(id, 'install-plugin', REMOTE_PLUGIN_NAME)
    const localPluginVersion = this.deps.localPluginVersion
    let remoteVersion: string | null = null
    try {
      const parsed = JSON.parse(markedValues(probe.stdout).get('PLUGIN') ?? '') as {
        version?: unknown
      }
      remoteVersion = typeof parsed.version === 'string' && parsed.version.length > 0 ? parsed.version : null
    } catch {
      // 未安装（cat 空）或输出异常：都按未安装处理
    }
    const registered = markedValues(probe.stdout).get('REG') === '1'
    if (registered && remoteVersion !== null && remoteVersion === localPluginVersion) {
      this.step(id, 'verify', `已装 ${REMOTE_PLUGIN_NAME}@${remoteVersion}，跳过`)
    } else {
      await this.installSelfViaSsh(id, target)
    }

    // systemd 服务事实齐备才能进启动段（unit 内容的原料）——缺失即显式报错，
    // 不回退 nohup（远端不支持 systemd 是用户决策下的硬性要求）
    if (servicePaths === null) {
      throw new SshFailure(
        'remote-cmd-failed',
        '远端服务事实探测不全（HOME / dsh 路径 / PATH 任一为空）：无法生成 systemd 用户单元，已中止',
        mergedOutput(probe.stdout, probe.stderr),
      )
    }
    // 端口优先沿用既有单元：同一端口意味着重启（systemd 自动拉起 / 版本收敛）
    // 之后浏览器 Cookie 的 authority（绑定 host:port）保持有效，已登录会话不用
    // 重来。只有单元里没有有效端口（首连，或旧
    // 版本的 `--port 0`）才探测一次。
    const port = parseUnitPort(probe.stdout) ?? (await this.choosePort(target))
    this.step(id, 'port', String(port))
    // 绑定地址：连接声明的覆写优先，否则自动取探查到的第一个非回环 IPv4。
    // 直连模型下实例必须绑定具体网卡地址（官方 webserver 拒绝通配绑定，回环
    // 绑定没有浏览器能直达），无覆写又没有候选即显式报错。
    const candidates = parseCandidateAddresses(markedValues(probe.stdout).get('ADDRS') ?? '')
    const access = this.connectionOf(id).access
    const bindAddress = access.bindAddress ?? candidates[0]
    if (bindAddress === undefined) {
      throw new SshFailure(
        'remote-cmd-failed',
        '远端没有可绑定的网卡地址（hostname -I 为空）：直连模型要求实例绑定一个具体地址，请检查远端网络配置',
        mergedOutput(probe.stdout, probe.stderr),
      )
    }
    this.step(id, 'bind', bindAddress)
    return {
      paths: { ...servicePaths, port, host: bindAddress, trustedHost: access.accessHost },
      // dsh 取对齐后的实际版本：部署段要么装成 wantVersion、要么远端本就更新
      // （跳过降级，记远端实际值）；node / npm 是探查原值（面板行展示的事实）
      machine: { node: tools.node, npm: tools.npm, dsh: effectiveDsh },
    }
  }

  /** 自身经 ssh 部署通道装到远端 profile：打包（纯传输）→ 推送 payload 目录 →
   *  `dsh plugin add` → 读回 package.json 确认版本（add 退出码 0 不代表装上，
   *  VERIFY 标记行与 add 同一条连接回传）。部署段（ensureDeployed，同版本时
   *  调用方已先行跳过）与插件同步的自身段（勾选即强制重推，不判等）共用这条
   *  通道——独立于远端实例进程，对远端正在运行的旧自身零依赖。 */
  private async installSelfViaSsh(id: string, target: SshTarget): Promise<void> {
    const remoteModulePkg = `~/.dsh/profiles/${REMOTE_PROFILE}/node_modules/${REMOTE_PLUGIN_NAME}/package.json`
    const packed = await this.deps.packPlugin()
    this.step(id, 'push', packed.fileName)
    await this.deps.pushFile(target, packed.path, '~/.dsh/dsh-remote/payload', packed.fileName)
    this.step(id, 'install-plugin', packed.fileName)
    const add = await this.deps.exec(
      target,
      `dsh plugin --profile ${shQuote(REMOTE_PROFILE)} add "$HOME/.dsh/dsh-remote/payload/${packed.fileName}" && echo __VERIFY__"$(cat ${remoteModulePkg} | tr -d '\\n\\r')"`,
      {
        timeoutMs: OP_TIMEOUT_MS,
      },
    )
    if (add.code !== 0) {
      throw new SshFailure(
        'remote-cmd-failed',
        `远端安装 ${REMOTE_PLUGIN_NAME} 失败：${summarizeOutput(add.stdout, add.stderr)}`,
        mergedOutput(add.stdout, add.stderr),
      )
    }
    // 假阳性防线：add 退出码 0 不等于装上——输出末尾读回的版本确认（与 add
    //  同一条连接，多行 JSON 已压平进标记行）
    this.step(id, 'verify')
    let settledVersion: string | null = null
    try {
      const parsed = JSON.parse(markedValues(add.stdout).get('VERIFY') ?? '') as {
        version?: unknown
      }
      settledVersion = typeof parsed.version === 'string' && parsed.version.length > 0 ? parsed.version : null
    } catch {
      // 读不回即视为未装上
    }
    if (settledVersion === null) {
      throw new SshFailure(
        'remote-cmd-failed',
        `远端 ${REMOTE_PLUGIN_NAME} 安装后读不回 package.json：请重跑部署并查看远端 pnpm 输出`,
      )
    }
    const localPluginVersion = this.deps.localPluginVersion
    if (localPluginVersion !== null && settledVersion !== localPluginVersion) {
      throw new SshFailure(
        'remote-cmd-failed',
        `远端装上的版本 ${settledVersion} 与本机 ${localPluginVersion} 不一致`,
      )
    }
  }

  /** 无既有端口时的远端端口探测（loopback 试绑候选表，全占用则内核分配）。 */
  private async choosePort(target: SshTarget): Promise<number> {
    const probe = await this.deps.exec(target, buildPortProbeCommand(), { timeoutMs: 20_000 })
    const port = parsePort(markedValues(probe.stdout).get('PORT'))
    if (port === null) {
      throw new SshFailure(
        'remote-cmd-failed',
        '远端无法确定实例监听端口（端口探测没有有效输出）：请确认远端 node 可用后重试',
        mergedOutput(probe.stdout, probe.stderr),
      )
    }
    return port
  }

  /** 手动升级远端（running 卡片在「远端可升级」时出现的动作，POST /upgrade）：
   *  与连接 / 自动恢复同一流程——部署段幂等把远端 dsh 与插件对齐到本机现读
   *  版本，旧实例在版本判定处被 stop 后重启收敛，全程进度走 spinner 浮层。 */
  startUpgradeRemote(id: string): void {
    const connection = this.beginOp(id, { kind: 'upgrade' }, 'deploying')
    this.step(id, 'upgrade', '对齐远端到本机版本')
    void this.runConnect(connection)
  }

  /** 手动重启远端实例（running 卡片常驻动作，POST /restart）：让已同步的插件
   *  内容立即生效，也覆盖健康检查未判死的排障场景。模块代码不经 HMR，重启是
   *  内容即时生效的唯一途径——版本锚判定不会因内容漂移自动收敛，所以经远端
   *  half 的重启路由触发后走完整 runConnect（幂等、自带 settle / fail），与
   *  升级同一收尾形态。 */
  startRestartRemote(id: string): void {
    const connection = this.beginOp(id, { kind: 'restart' }, 'deploying')
    this.step(id, 'restart-instance', '重启远端实例')
    void (async () => {
      try {
        const running = this.runtimeOf(id).running
        if (running !== null) await this.triggerRestart(running.accessUrl)
        await this.runConnect(connection)
      } catch (error) {
        this.fail(id, error)
      }
    })()
  }

  /** 连接 / 升级 / 重启 / 恢复共用的收尾包装：装配成功 settle 到 running，
   *  失败 fail（错误详情进面板错误行）。 */
  private async runConnect(connection: StoredConnection): Promise<void> {
    const id = connection.id
    try {
      await this.ensureRunning(connection)
      this.settle(id, 'running')
    } catch (error) {
      this.fail(id, error)
    }
  }

  /** 装配 + 启动 + 版本判定的完整连接流程，不触碰操作状态机（settle / fail
   *  归调用方解释）：部署段幂等 → systemd 启动段 → 健康检查 → 实例版本判定 →
   *  运行态写入 running。连接（runConnect 包装收尾）与插件同步的自身段（同步
   *  op 进行中复用，settle 统一收在同步结尾）共用。 */
  private async ensureRunning(connection: StoredConnection): Promise<void> {
    const id = connection.id
    const target = this.sshTargetOf(connection)
    const runtime = this.runtimeOf(id)
    runtime.running = null

    // 本机现读目标版本（部署对齐 + 实例判定的同一基准）；读不到直接中止——
    // 禁止回退安装 npm latest 的论证见 ensureDeployed。
    const targetVersion = await this.deps.currentDshVersion()
    if (targetVersion === null) {
      throw new SshFailure(
        'unknown',
        '本机 dsh 运行时版本探测失败（无法从宿主入口解析 @deepseek-ai/dsh-app-boot 的版本）：远端不回退安装 latest，已中止装配',
      )
    }

    // 部署段先行（幂等，已装齐时直接跳过）；装配完成进入启动段（阶段驱动面板 pill）
    const { paths: servicePaths, machine } = await this.ensureDeployed(id, targetVersion)
    // 远端 $HOME 定格（payload 的绝对 spec 拼装用）；运行态清空时随之失效
    runtime.remoteHome = servicePaths.home
    runtime.phase = 'starting'

    // 复用实例先验明正身再接受：版本快照由实例自报（进程内 apply 时定格，
    // 部署段事后升级磁盘换不动活进程），与本机不一致（本机已升级 / 远端是
    // 未带版本接口的旧插件）或复用实例无响应时杀旧重启收敛一次；重启后再
    // 不匹配按原样报错，不无限回环。
    let restarted = false
    let accepted:
      | {
          accessUrl: string
          port: number
          pid: number
          instance: { dsh: string | null; plugin: string | null }
          drift: VersionDrift | null
          localDsh: string
        }
      | undefined
    for (;;) {
      const launched = await this.launchInstance(target, id, servicePaths)

      // 访问地址 = 绑定地址（或访问主机名）+ 实例真实监听口（就绪行为准）+
      // 启动 token：浏览器「打开」、心跳版本查询与插件同步网关全部走它。
      const accessHostOrIp = servicePaths.trustedHost ?? accessHostDisplay(servicePaths.host)
      const accessUrl = buildAccessUrl(accessHostOrIp, launched.launch.remotePort, launched.launch.token)
      this.step(id, 'access', `http://${accessHostOrIp}:${launched.launch.remotePort}/`)

      // 健康检查：直连访问地址取任意 HTTP 响应（远端对无凭据 GET / 应答 401，
      // 401 也算活）。失败先分网络与实例：TCP 不通属防火墙 / 安全组 / 路由
      // 问题，重启实例无益，显式报错；TCP 通而 HTTP 不应答才是实例侧问题，
      // 走复用实例的收敛路径。
      let healthy = false
      for (let attempt = 0; attempt < HEALTH_RETRY && !healthy; attempt += 1) {
        await this.deps.delay(HEALTH_INTERVAL_MS)
        healthy = await this.deps.healthCheck(accessUrl)
      }
      if (!healthy) {
        const reachable = await this.deps.instanceReachable(servicePaths.host, launched.launch.remotePort)
        if (!reachable) {
          throw new SshFailure(
            'instance-unreachable',
            `实例端口从本机不可达（TCP 连不上 ${servicePaths.host}:${launched.launch.remotePort}）：SSH 可用而端口不通几乎总是远端防火墙 / 云安全组未放行该端口的入站，请放行后重连；本机经 VPN 等才能到达该地址时同理`,
          )
        }
        // 复用实例健康检查不过 = 实例病了（旧就绪行还在、HTTP 不应答）——重启
        // 自愈一次；新启动的实例失败属于环境问题，重启无益。
        if (restarted || !launched.reused)
          throw new SshFailure(
            'unreachable',
            '实例健康检查失败：端口可达但没有取到任何 HTTP 响应（实例未正常监听）',
          )
        restarted = true
        this.step(id, 'restart', '复用实例无响应')
        await this.stopInstance(target, id)
        continue
      }

      this.step(id, 'version', '核验实例版本')
      const version = await this.deps.instanceVersion(accessUrl)
      let mismatch: string
      if (version.ok) {
        // dsh 相等或新于本机目标都接受：远端被用户单独升级后不降级也不误杀，
        // 漂移 local-behind 交面板提示本机升级。插件仍要求与本机一致——磁盘
        // 上是部署段刚对齐的版本，不一致说明旧进程还没加载到新代码。
        const relation = version.dsh === null ? null : compareDshVersion(version.dsh, targetVersion)
        const dshOk = relation !== null && relation >= 0
        const pluginOk =
          this.deps.localPluginVersion === null || version.plugin === this.deps.localPluginVersion
        if (dshOk && pluginOk) {
          accepted = {
            accessUrl,
            port: launched.launch.remotePort,
            pid: launched.pid,
            // 版本判定问到的那份自报身份直接种进 running：面板行先有东西可显，
            // 之后由心跳按 beat 实时刷新；漂移同拍种下（远端较新 = local-behind）
            instance: { dsh: version.dsh, plugin: version.plugin },
            drift: relation > 0 ? 'local-behind' : null,
            localDsh: targetVersion,
          }
          break
        }
        mismatch = `实例 dsh ${version.dsh ?? '?'} / 插件 ${version.plugin ?? '?'}，本机 dsh ${targetVersion} / 插件 ${this.deps.localPluginVersion ?? '?'}`
      } else if (version.http === 404) {
        mismatch = '实例运行着未带版本接口的旧插件'
      } else {
        // 认证 / 服务端错误重启解决不了：显式失败带原因，不盲目回环
        throw new SshFailure(
          'unknown',
          `无法确认远端实例版本：${version.error ?? `版本接口 HTTP ${String(version.http)}`}`,
        )
      }
      if (restarted) throw new SshFailure('unknown', `远端实例重启后版本仍不匹配（${mismatch}）`)
      restarted = true
      this.step(id, 'restart', '版本不匹配，重启远端实例')
      await this.stopInstance(target, id)
    }

    runtime.running = {
      accessUrl: accepted.accessUrl,
      bindAddress: servicePaths.host,
      accessHost: servicePaths.trustedHost,
      port: accepted.port,
      pid: accepted.pid,
      since: this.deps.now(),
      machine,
      instance: accepted.instance,
      drift: accepted.drift,
      localDsh: accepted.localDsh,
      // 新连接（含自动收敛后的新连接）从「未探测」开始，第一次心跳在 10s 后
      health: null,
    }
    runtime.health.checkedAt = this.nowMs()
    runtime.health.failures = 0
    runtime.health.pausedUntil = 0
  }

  /** 启动段：systemd 用户单元幂等落盘（内容不变不重写、变了经 restart 生效）
   *  + enable-linger（开机自启的前提）+ start（unit 已 active 且未变更即复用
   *  候选）+ poll 就绪行。远端缺 systemctl / 用户总线 / linger 任一环显式报错
   *  ——不回退 nohup。复用候选是否被接受由调用方在版本判定后决定（不匹配则
   *  杀旧重来，见 runConnect）。 */
  private async launchInstance(
    target: SshTarget,
    id: string,
    paths: ServicePaths,
  ): Promise<{ launch: RemoteLaunch; pid: number; reused: boolean }> {
    this.step(id, 'start', UNIT_NAME)
    // 单元内容经 stdin 落盘（与同一连接的其余逻辑合并，一次建连完成全部启动
    // 步骤）；探测 / linger / 总线的失败以标记行分类，逐类给出可操作的指引。
    const start = await this.deps.exec(target, buildLaunchCommand(), {
      stdin: buildUnitContent(paths),
      timeoutMs: 60_000,
    })
    // 标记分类先于退出码判定：__STARTFAIL__ 分支以非零码收场，通用检查在前
    // 会吞掉带 status 尾部的具体原因
    const markers = markedValues(start.stdout)
    if (start.code !== 0 && !markers.has('STARTFAIL'))
      throw new SshFailure(
        'remote-cmd-failed',
        `远端实例启动失败：${start.stderr.trim()}`,
        mergedOutput(start.stdout, start.stderr),
      )
    if (markers.has('NOSYSTEMD'))
      throw new SshFailure(
        'remote-cmd-failed',
        '远端没有可用的 systemctl / loginctl：远端实例现由 systemd 用户服务托管（开机自启、崩溃自动重启），要求远端为启用 systemd 的 Linux 发行版（systemd ≥ 240）。macOS 或无 systemd 的环境不受支持',
        mergedOutput(start.stdout, start.stderr),
      )
    if (markers.has('LINGERFAIL'))
      throw new SshFailure(
        'remote-cmd-failed',
        `远端无法启用 loginctl enable-linger（实例要在 ssh 退出后常驻、开机自启全靠它）：${markers.get('LINGERFAIL') || '原因未知'}。请确认远端 polkit 允许自启用 linger，或由管理员执行 loginctl enable-linger 后重试`,
        mergedOutput(start.stdout, start.stderr),
      )
    if (markers.has('NOBUS'))
      throw new SshFailure(
        'remote-cmd-failed',
        `无法连接 systemd 用户总线（systemctl --user）：${markers.get('NOBUS') || '原因未知'}。确认远端用户管理器在运行（/run/user/$(id -u) 存在）后重试`,
        mergedOutput(start.stdout, start.stderr),
      )
    if (markers.has('STARTFAIL'))
      throw new SshFailure(
        'remote-cmd-failed',
        `systemd 启动远端实例失败：${summarizeOutput(markers.get('STARTFAIL') ?? '', start.stderr)}（可查看 journalctl --user -u ${UNIT_NAME} 与远端日志 ${UNIT_LOG}）`,
        mergedOutput(start.stdout, start.stderr),
      )
    const reused = start.stdout.includes('reuse:')

    this.step(id, 'poll', '等待就绪信号')
    // 轮询整体在远端有界循环：一次建连等到就绪或窗口耗尽（Windows 无连接复
    //  用，拆成每 2s 一条 grep 意味着上百次建连）。本地兜底超时 = 循环上限 +
    // 建连余量；就算本地提前断开，远端循环有界自灭不泄漏进程。pid 附带在同
    // 一条连接的输出里（systemd MainPID）。
    const maxAttempts = Math.ceil(CONNECT_POLL_LIMIT_MS / CONNECT_POLL_INTERVAL_MS)
    const poll = await this.deps.exec(
      target,
      buildPollCommand(maxAttempts, CONNECT_POLL_INTERVAL_MS / 1000),
      { timeoutMs: CONNECT_POLL_LIMIT_MS + 60_000 },
    )
    const launch = poll.code === 0 ? parseLaunchFromLog(poll.stdout) : undefined
    if (launch === undefined) {
      const tail = await this.deps.exec(target, `tail -n 20 ${UNIT_LOG} || true`)
      const text = tail.stdout.trim()
      // 端口在探测之后被占：显式指出端口与出路，不让人对着通用超时猜
      const occupied = text.includes('EADDRINUSE')
      throw new SshFailure(
        'timeout',
        occupied
          ? `远端实例未能在端口 ${paths.port} 上启动（日志显示 EADDRINUSE：该端口在探测之后被别的进程占用）。请释放该端口，或删除远端单元 ~/.config/systemd/user/${UNIT_NAME} 后重连以重新选端口。日志尾部：\n${text.slice(-800)}`
          : `远端实例 ${CONNECT_POLL_LIMIT_MS / 1000}s 内未输出就绪信号。日志尾部：\n${text.slice(-800)}`,
        mergedOutput(tail.stdout, tail.stderr),
      )
    }
    // 端口以实例实际打印的为准（访问地址必须指向真实监听口）；与单元不一致说明
    // 远端 dsh 没有按 `--port` 起，记一笔便于排查——不在连接路径上失败。
    if (launch.remotePort !== paths.port) {
      this.step(id, 'port-drift', `单元 --port ${paths.port}，实例实际监听 ${launch.remotePort}`)
    }
    const pid = Number.parseInt(markedValues(poll.stdout).get('PID') ?? '', 10)
    return { launch, pid: Number.isInteger(pid) ? pid : 0, reused }
  }

  /** 停止远端实例（版本不匹配 / 复用实例无响应时的收敛动作）：systemd 按单元
   *  停整组进程（cgroup 语义连 MCP server 一起收，无 pid 身份核验的必要），
   *  随后截断日志——旧就绪行不清掉，下次 poll 秒命中死实例的旧 token。单元
   *  保持 enabled：重启收敛与开机自启不受影响。 */
  private async stopInstance(target: SshTarget, id: string): Promise<void> {
    const stop = await this.deps.exec(target, buildStopCommand(), {
      timeoutMs: 60_000,
    })
    if (stop.code !== 0 || markedValues(stop.stdout).has('STOPFAIL'))
      throw new SshFailure(
        'remote-cmd-failed',
        // 摘要走横幅剔除：本机 ssh 客户端对远端 sshd 打 post-quantum 警告污染 stderr
        `远端实例停止失败：${summarizeOutput(stop.stdout, stop.stderr)}`,
        mergedOutput(stop.stdout, stop.stderr),
      )
  }

  /**
   * 存活心跳（面板轮询驱动，见 host 的 GET /state）：只探 running 连接，同一
   * 连接不并发，10s 一次。每拍就是「测试链接」的完整查询——全部直连访问地址、
   * 不开新 ssh：GET /（任何 HTTP 响应含 401 即算活着）+ GET /version（实例
   * 自报身份，面板行上的 dsh / 插件版本实时刷新）。只有连续 3 次探测失败
   * （≈30s）才建一条 ssh 向 systemd 核实，避免宿主休眠 / systemd 重启窗口
   * 被误判成「死了」。
   *
   * 为什么需要它：running 只是连接成功那一刻的内存事实。远端 dsh 被 systemctl
   * stop、崩溃循环触顶、或机器重启后 linger 没生效时，端口不再应答——没有
   * 心跳，面板会一直显示「运行中」。
   */
  heartbeat(): Promise<void> {
    const now = this.nowMs()
    const probes: Promise<void>[] = []
    for (const [id, runtime] of this.runtimes) {
      if (runtime.running === null || runtime.op !== null) continue
      const health = runtime.health
      if (health.probing || now < health.pausedUntil) continue
      if (Number.isFinite(health.checkedAt) && now - health.checkedAt < HEARTBEAT_INTERVAL_MS) continue
      health.checkedAt = now
      health.probing = true
      // 探测自身的意外异常不外抛（/state 是 fire-and-forget 调用点）：状态留在
      // 「未探测」，下一轮心跳自然会再试
      probes.push(this.probeLiveness(id).catch(() => {}))
    }
    return Promise.all(probes).then(() => undefined)
  }

  /** deps.now() 的毫秒形式（ISO 字符串；解析不了回退本机时钟）。 */
  private nowMs(): number {
    const parsed = Date.parse(this.deps.now())
    return Number.isFinite(parsed) ? parsed : Date.now()
  }

  private async probeLiveness(id: string): Promise<void> {
    try {
      const runtime = this.runtimes.get(id)
      if (runtime === undefined || runtime.running === null) return
      const url = runtime.running.accessUrl
      let healthy = false
      try {
        healthy = await this.deps.healthCheck(url)
      } catch {
        healthy = false
      }
      const current = this.runtimes.get(id)
      if (current === undefined) return
      if (healthy) {
        // 心跳即「测试链接」的完整查询：端口活着之外，顺路问实例自报身份
        // （token 换 Cookie 后 GET /version），面板行上的 dsh / 插件版本由此实时
        // 刷新。版本漂移同拍重算：基准是本机现读版本（本机升级 / 远端被单独改动
        // 都能在此显形），问不到本机版本时漂移清空（无法判定不驱动动作）。
        const version = await this.deps.instanceVersion(url)
        const live = this.runtimes.get(id)
        if (live === undefined || live.running === null || live.running.accessUrl !== url) return
        // 启动 token 被拒（401）：远端实例进程重启过，启动 token 已轮换。继续
        // 用旧 accessUrl 的同步 / 网关调用都会认证失败——复用连接全流程读取当前
        // token 并更新运行态（旧 token 同时是「打开」按钮的凭据）。
        // 网络层「问不到」仍保留上次自报，不当作异常。
        if (!version.ok && version.http === 401) {
          live.health.failures = 0
          if (live.op !== null) return
          if (live.health.recoveries >= RECOVERY_LIMIT) {
            this.setHealth(live, {
              state: 'unknown',
              at: this.deps.now(),
              detail:
                '远端实例的启动 token 连续失效：实例进程可能反复重启。请点「重启实例」或重新连接后查看 systemd 状态',
            })
            live.health.pausedUntil = this.nowMs() + HEALTH_PAUSE_MS
            return
          }
          live.health.okStreak = 0
          live.health.recoveries += 1
          const connection = this.startRecoverOp(id, '启动 token 已失效，重新读取')
          await this.runConnect(connection)
          return
        }
        live.health.failures = 0
        live.health.okStreak += 1
        // 连续健康两轮才认为「这轮掉线过去了」，清零收敛计数——否则「起来就崩」
        // 的实例会让自动恢复无限重连
        if (live.health.okStreak >= RECOVERY_RESET_STREAK) live.health.recoveries = 0
        this.setHealth(live, null)
        if (version.ok) {
          const localDsh = await this.deps.currentDshVersion()
          const fresh = this.runtimes.get(id)
          if (
            fresh !== undefined &&
            fresh.running !== null &&
            fresh.running.accessUrl === url &&
            fresh.op === null
          ) {
            fresh.running = {
              ...fresh.running,
              instance: { dsh: version.dsh, plugin: version.plugin },
              drift: dshDrift(localDsh, version.dsh),
              localDsh,
            }
          }
        }
        return
      }
      current.health.okStreak = 0
      current.health.failures += 1
      if (current.health.failures < HEARTBEAT_FAILURE_LIMIT) return
      current.health.failures = 0
      if (current.op !== null) return
      await this.classifyLiveness(id)
    } finally {
      const current = this.runtimes.get(id)
      if (current !== undefined) current.health.probing = false
    }
  }

  /** 起一次自动恢复操作：占住操作位并写入「自动恢复」进度，随后由调用方跑
   *  runConnect 全流程（连接 / 升级 / 重启 / 自动收敛共用同一流程）。 */
  private startRecoverOp(id: string, reason: string): StoredConnection {
    const runtime = this.runtimeOf(id)
    const connection = this.connectionOf(id)
    runtime.op = { kind: 'recover' }
    runtime.progress = { kind: 'recover', steps: [] }
    runtime.phase = 'deploying'
    runtime.error = null
    this.step(id, 'recover', reason)
    return connection
  }

  /** 直接调实例的入口（同步 / 远端清单）先核对运行态里的启动 token 是否仍被
   *  接受：实例进程重启会换 token，旧 accessUrl 会让后续调用全部 401。401 时
   *  复用连接全流程读取当前 token。调用方已持操作位（同步）传 opOwned = true；
   *  空闲入口（清单）自建 recover 操作位。非认证失败（网络 / 404）不在这里
   *  处理——保留各自错误路径。 */
  private async refreshExpiredAccess(id: string, reason: string, opOwned: boolean): Promise<void> {
    const runtime = this.runtimeOf(id)
    const running = runtime.running
    if (running === null) return
    let version: InstanceVersion
    try {
      version = await this.deps.instanceVersion(running.accessUrl)
    } catch {
      return
    }
    if (version.ok || version.http !== 401) return
    const current = this.runtimes.get(id)
    if (
      current === undefined ||
      current.running === null ||
      current.running.accessUrl !== running.accessUrl
    ) {
      return
    }
    if (opOwned) {
      this.step(id, 'access', reason)
      await this.ensureRunning(this.connectionOf(id))
      return
    }
    if (current.op !== null) return
    if (current.health.recoveries >= RECOVERY_LIMIT) return
    current.health.recoveries += 1
    const connection = this.startRecoverOp(id, reason)
    await this.runConnect(connection)
  }

  /** 探测判死后的核实与处置：systemd 说「正在拉起」就再等一等；说「活着」就
   *  报无响应（进程卡死，重启会丢现场）；说「inactive / failed」才自动收敛。
   *  读不到状态（ssh 不通、systemctl 缺失、输出畸形）一律按无法核实降级——
   *  绝不在没有事实时重启别人的实例。 */
  private async classifyLiveness(id: string): Promise<void> {
    const runtime = this.runtimes.get(id)
    if (runtime === undefined || runtime.running === null) return
    let connection: StoredConnection
    try {
      connection = this.connectionOf(id)
    } catch {
      return
    }
    const now = this.nowMs()
    const pause = (health: RunningHealth, ms: number): void => {
      this.setHealth(runtime, health)
      runtime.health.pausedUntil = now + ms
    }
    // 密码登录且会话口令已丢（宿主重启过）：没有可用于 ssh 的口令，无法核实
    if (targetRequiresSecret(connection.target) && this.secretOf(connection) === null) {
      pause({ state: 'unknown', at: this.deps.now() }, HEALTH_PAUSE_MS)
      return
    }
    let facts: LivenessFacts
    try {
      const verdict = await this.deps.exec(this.sshTargetOf(connection), buildHealthCommand(), {
        timeoutMs: 30_000,
      })
      facts = parseLivenessFacts(verdict.stdout)
    } catch (error) {
      // ssh 本身不可达：实例可能完好（宿主休眠 / 网络断了），恢复后还能用
      pause({ state: 'unknown', at: this.deps.now(), detail: errMsg(error) }, HEALTH_PAUSE_MS)
      return
    }
    const summary = `systemd：${facts.active ?? '未知'}${facts.sub === null ? '' : `/${facts.sub}`}${
      facts.restarts === null ? '' : `（NRestarts=${facts.restarts}）`
    }`
    const detail = [summary, facts.log].filter((line) => line.length > 0).join('\n')
    if (facts.active === 'active') {
      pause({ state: 'unresponsive', at: this.deps.now(), detail }, HEALTH_PAUSE_MS)
      return
    }
    if (facts.active === 'activating' || facts.active === 'reloading' || facts.active === 'deactivating') {
      pause({ state: 'restarting', at: this.deps.now(), detail }, HEARTBEAT_INTERVAL_MS)
      return
    }
    if (facts.active === 'inactive' || facts.active === 'failed') {
      await this.recover(id, connection, facts, detail)
      return
    }
    pause({ state: 'unknown', at: this.deps.now(), detail }, HEALTH_PAUSE_MS)
  }

  /** 自动收敛：复用正常连接流程把实例拉起来（unit 已 enabled，restart 由启动段
   *  的 systemctl 语义完成），成功后回 running 并让面板看到一次「已自动恢复」。
   *  同一轮掉线最多 RECOVERY_LIMIT 次，超了判死停手——不把重连变成风暴。 */
  private async recover(
    id: string,
    connection: StoredConnection,
    facts: LivenessFacts,
    detail: string,
  ): Promise<void> {
    const runtime = this.runtimeOf(id)
    if (runtime.running === null || runtime.op !== null) return
    if (runtime.health.recoveries >= RECOVERY_LIMIT) {
      this.declareDown(id, runtime, facts, detail)
      return
    }
    runtime.health.recoveries += 1
    this.startRecoverOp(id, `systemd ${facts.active ?? '未知'}`)
    await this.runConnect(connection)
  }

  /** 判死：清空运行态、进入 error，并把 systemd 侧的事实留在错误详情里
   *  （面板「查看完整」）。之后只能由用户重新连接。 */
  private declareDown(id: string, runtime: ConnRuntime, facts: LivenessFacts, detail: string): void {
    runtime.running = null
    runtime.op = null
    runtime.phase = 'error'
    runtime.progress = { kind: 'recover', steps: [] }
    runtime.error = {
      kind: 'unknown',
      message: `远端实例已停止（systemd：${facts.active ?? '未知'}${facts.sub === null ? '' : `/${facts.sub}`}），自动恢复 ${RECOVERY_LIMIT} 次仍未恢复：请重新连接`,
      detail,
    }
  }

  /** 写入 / 清除心跳结论（running 被重建即视为旧结论作废）。 */
  private setHealth(runtime: ConnRuntime, health: RunningHealth | null): void {
    if (runtime.running === null) return
    if (health === null && runtime.running.health === null) return
    runtime.running = { ...runtime.running, health }
  }

  /** 远端 half 的同步事实（skills 两根摘要 + 全局指令摘要）：远端实例里同版本
   *  插件的 sync-facts 路由用远端视角扫描，指纹与本机折叠同函数同版本。路由
   *  失败（含远端插件旧版的 404）按整体 null 降级——弹窗「无法比对」，写入
   *  侧遇旧版会显式报错指引重连升级。 */
  private async remoteAgentEnvFacts(accessUrl: string): Promise<RemoteFactsResponse | null> {
    try {
      const answer = await this.deps.instanceRoute(accessUrl, SYNC_FACTS_PATH, {})
      if (answer.status !== 200 || !isRemoteFacts(answer.json)) return null
      return answer.json
    } catch {
      return null
    }
  }

  /** 远端插件事实：官方 pluginManager.listBundles 一次取激活选择 + 已装版本
   *  （口径优于 ssh 时代的 bundles 清单 + node 读版本）。只列激活中的 bundle
   *  （enabled）——未激活按 absent（与旧 bundles 口径一致）。通道失败按 null
   *  降级——弹窗「无法比对」，同步侧保守安装。 */
  private async remotePluginFacts(accessUrl: string): Promise<RemotePluginFact[] | null> {
    try {
      const answer = await this.deps.callGateway(accessUrl, 'pluginManager/listBundles', {})
      if (!answer.ok || !Array.isArray(answer.value)) return null
      const facts: RemotePluginFact[] = []
      for (const bundle of answer.value) {
        if (typeof bundle !== 'object' || bundle === null) continue
        const info = bundle as { enabled?: unknown; name?: unknown; version?: unknown }
        if (info.enabled !== true || typeof info.name !== 'string') continue
        facts.push({ name: info.name, version: typeof info.version === 'string' ? info.version : null })
      }
      return facts
    } catch {
      // 网关网络层 / 认证失败按整体无法比对降级（不升级成弹窗全局错误）
      return null
    }
  }

  /** 远端 Connectors 行事实：实例运行时经流式网关取 watchServers 首帧（MCP
   *  徽标的判定源）；实例未运行、通道失败或清单不可用都回 null——按「无法
   *  比对」降级（同步只新增/覆盖，无删除风险）。 */
  private async remoteMcpFacts(id: string): Promise<RemoteMcpFact[] | null> {
    const running = this.runtimeOf(id).running
    if (running === null) return null
    try {
      const answer = await this.deps.gatewayStreamFirst(running.accessUrl, 'connectors/watchServers', {})
      if (!answer.ok) return null
      const frame = parseRemoteServersFrame(answer.value)
      return frame === null ? null : frame.servers
    } catch {
      return null
    }
  }

  /** POST /remote-inventory：同步弹窗的徽标判定源（远端四类条目的事实）。
   *  读侧任一环节失败按该类 null 降级——弹窗按「无法比对」渲染但不阻断同步
   *  （只有新增/覆盖，无删除风险）。skills / prompts 经远端 half 的同步事实路由，
   *  MCP 经官方 connectors 流、插件经官方 pluginManager——全部挂在运行中的远端
   *  实例上，实例未运行时四类事实为 null；同步域不走 ssh。 */
  async remoteInventory(id: string): Promise<RemoteInventoryResponse> {
    await this.load()
    // 实例进程重启会换启动 token；先刷新失效的运行态 URL，避免整包清单都按
    // 「无法比对」降级。刷新本身失败不阻断：下面仍按类 null 返回。
    try {
      await this.refreshExpiredAccess(id, '启动 token 已失效，重新读取', false)
    } catch {
      // 认证探测 / 刷新失败按各类不可比对处理
    }
    const running = this.runtimeOf(id).running
    let skills: Record<'user-dsh' | 'user-agents', RemoteSkillFact[] | null> = {
      'user-dsh': null,
      'user-agents': null,
    }
    let prompts: RemotePromptFact | null = null
    let mcp: RemoteMcpFact[] | null = null
    let plugins: RemotePluginFact[] | null = null
    if (running !== null) {
      const accessUrl = running.accessUrl
      const [facts, pluginFacts] = await Promise.all([
        this.remoteAgentEnvFacts(accessUrl),
        this.remotePluginFacts(accessUrl),
      ])
      if (facts !== null) {
        skills = {
          'user-dsh': facts.skills['user-dsh'].map((row) => ({ name: row.name, digest: row.digest })),
          'user-agents': facts.skills['user-agents'].map((row) => ({ name: row.name, digest: row.digest })),
        }
        prompts = { exists: facts.prompts.exists, digest: facts.prompts.digest }
      }
      plugins = pluginFacts
      mcp = await this.remoteMcpFacts(id)
    }
    return { skills, mcp, plugins, prompts }
  }

  /** 触发同步：names 为勾选项（提交即执行——勾选项全量安装/覆盖；
   *  未勾选 = 不动——同步只往远端新增/覆盖，永不删除远端内容）。 */
  startSync(
    id: string,
    kind: SyncKind,
    names: readonly string[],
    registryInstall: RegistryPluginInstall = 'remote',
    approveBuilds: readonly string[] = [],
  ): void {
    const restPhase = this.runtimeOf(id).running !== null ? 'running' : 'idle'
    const kindOfOp =
      kind === 'skills'
        ? 'sync-skills'
        : kind === 'mcp'
          ? 'sync-mcp'
          : kind === 'plugins'
            ? 'sync-plugins'
            : 'sync-prompts'
    this.beginOp(id, { kind: kindOfOp }, restPhase)
    this.step(id, kind === 'skills' ? 'scan' : 'read-local')
    const selected = new Set(names)
    void (async () => {
      const runtime = this.runtimeOf(id)
      try {
        // 同步写入开始前先确认启动 token 仍有效：远端实例进程重启后旧 token
        // 会让写入路由全部 401；刷新后保证本操作后续调用用当前 accessUrl。
        await this.refreshExpiredAccess(id, '启动 token 已失效，重新读取', true)
        if (kind === 'skills') await this.doSkillsSync(id, selected)
        else if (kind === 'mcp') await this.doMcpSync(id, selected)
        else if (kind === 'plugins') await this.doPluginSync(id, selected, registryInstall, approveBuilds)
        else await this.doPromptSync(id, selected)
        this.settle(id, this.restPhase(runtime))
      } catch (error) {
        this.fail(id, error)
      }
    })()
  }

  /** 调远端 half 的同步路由：200 → JSON 应答；404 = 远端实例里的插件是旧版
   *  （没有该路由）→ 显式报错指引重连升级；其余状态按显式失败（原文进
   *  detail）。同步域的事实 / 写入全走这里，不经 ssh。 */
  private async instanceJson(
    id: string,
    accessUrl: string,
    path: string,
    payload: { json?: unknown; bytes?: Uint8Array },
  ): Promise<unknown> {
    const answer = await this.deps.instanceRoute(accessUrl, path, payload)
    if (answer.status === 200) return answer.json
    if (answer.status === 404) {
      throw new SshFailure(
        'gateway-failed',
        `远端实例里的 dsh-remote 插件是旧版本，没有 ${path} 接口：请重连一次（部署段会把远端插件升级到本机版本）后重试`,
      )
    }
    throw new SshFailure(
      'remote-cmd-failed',
      `远端接口 ${path} 失败（HTTP ${answer.status}）：${answer.text}`,
    )
  }

  /** 经远端 half 触发实例重启（远端本地 systemctl restart，先应答后执行）——
   *  手动重启动作的触发不走 ssh；应答未及送达即断开属预期。插件同步的自身段
   *  在 ssh 域（installSelfViaSsh + stopInstance），不经此路由。 */
  private async triggerRestart(accessUrl: string): Promise<void> {
    try {
      await this.deps.instanceRoute(accessUrl, RESTART_INSTANCE_PATH, {})
    } catch {
      // 连接随重启重置属预期：runConnect 收尾会重新装配并等待就绪
    }
  }

  /** Skills 同步：提交即执行——勾选技能经远端 half 的同步路由按技能清自己的
   *  目录后整体重写（弹窗判定是事实源，勾选已一致项即强制重推）；未勾选与
   *  远端独有技能不动——同步只往远端新增/覆盖。远端实例必须运行态（路由挂在
   *  实例进程上）。 */
  private async doSkillsSync(id: string, selected: ReadonlySet<string>): Promise<void> {
    const runtime = this.runtimeOf(id)
    if (runtime.running === null) {
      throw new SshFailure(
        'gateway-failed',
        '远端实例未运行：Skills 同步经远端实例里 dsh-remote 的同步接口（挂在该实例进程上），请先连接远端再同步',
      )
    }
    const accessUrl = runtime.running.accessUrl
    const next: Record<string, string[]> = {}
    let pushed = 0
    for (const root of await this.deps.scanSkills()) {
      const chosen = root.rows.filter((row) => selected.has(row.name)).map((row) => row.name)
      next[root.key] = chosen
      if (chosen.length > 0) {
        this.step(id, 'push', `${root.key} ${chosen.length} 项`)
        const entries = await this.deps.collectSkillFiles(root, chosen)
        const payload: SkillSyncPayload = { root: root.key, entries }
        await this.instanceJson(id, accessUrl, SYNC_SKILLS_PATH, { json: payload })
        pushed += chosen.length
      }
    }
    this.store.manifest[id] = { ...this.manifestOf(id), skills: next }
    await this.persist()
    runtime.lastSync.skills = { at: this.deps.now(), pushed }
  }

  /** MCP 同步：提交即执行——勾选行逐台经远端实例官方 Connectors 写为
   *  `mcp-server-<名称>` 行（saveServer：行 schema 校验、凭据处理、revision
   *  乐观并发、写入即挂载都是官方语义），远端已有同凭据前缀名的行走编辑、
   *  否则新建；不调 removeServer——只新增/覆盖，永不删除。逐台串行、一台
   *  失败不影响其余台（失败汇总进错误摘要，成功台照常记 lastSync）。不可
   *  同步行（凭据引用 / OAuth / 表单外字段 / 配置不合法）引擎侧再守一道——
   *  勾选随请求直传不信任面板。远端实例必须运行态（通道挂在实例进程上）。 */
  private async doMcpSync(id: string, selectedIn: ReadonlySet<string>): Promise<void> {
    const runtime = this.runtimeOf(id)
    if (runtime.running === null) {
      throw new SshFailure(
        'gateway-failed',
        '远端实例未运行：MCP 同步经远端实例的官方 Connectors 通道（挂在该实例进程上），请先连接远端再同步 MCP',
      )
    }
    const accessUrl = runtime.running.accessUrl
    const rows = scanMcpRows(await this.deps.readLocalLayers())
    const byName = new Map(rows.filter((row) => row.unsupported === undefined).map((row) => [row.name, row]))
    const selected = [...selectedIn].filter((name) => byName.has(name))

    const installed: string[] = []
    const failures: string[] = []
    for (const name of selected) {
      const row = byName.get(name)
      if (row === undefined) continue
      this.step(id, 'write-remote', name)
      try {
        await this.gatewaySaveServer(accessUrl, mcpConfigToDraft(row.config))
        installed.push(name)
      } catch (error) {
        failures.push(`${name}：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    this.store.manifest[id] = { ...this.manifestOf(id), mcp: installed }
    await this.persist()
    runtime.lastSync.mcp = { at: this.deps.now(), installed }
    if (failures.length > 0) {
      throw new SshFailure(
        'gateway-failed',
        `远端写入 ${failures.length} 个 MCP 条目失败：${failures.join('；')}`,
      )
    }
  }

  /**
   * 经官方 Connectors 网关写一个服务器行（saveServer）。每台写入前现取
   * watchServers 首帧拿 revision（多台串行时逐台现取，不用过期 revision——
   * 官方导入器同款序列）；远端已有同凭据前缀名（大小写 / - / _ 等价）的行按
   * 其 id 编辑、否则新建。首帧之后行被别人先改即 conflict：重取一帧重试一次，
   * 再冲突原样上抛；refused（schema / 校验拒绝）不重试。
   */
  private async gatewaySaveServer(accessUrl: string, draft: McpServerDraft): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const frame = await this.deps.gatewayStreamFirst(accessUrl, 'connectors/watchServers', {})
      if (!frame.ok) {
        throw new SshFailure('gateway-failed', `远端 Connectors 清单读取失败：${frame.code} ${frame.message}`)
      }
      const servers = parseRemoteServersFrame(frame.value)
      if (servers === null) {
        throw new SshFailure(
          'gateway-failed',
          '远端 Connectors 清单不可用（实例缺 configuration editor / plugin manager / credentials / MCP manager）',
        )
      }
      const existing = servers.servers.find((fact) => mcpRefKey(fact.name) === mcpRefKey(draft.name))
      const args: Record<string, unknown> =
        existing === undefined
          ? { draft, revision: servers.revision }
          : { draft, revision: servers.revision, id: existing.id }
      const saved = await this.deps.callGateway(accessUrl, 'connectors/saveServer', args)
      if (saved.ok) return
      if (saved.code === 'connectors/conflict' && attempt === 0) continue
      throw new SshFailure('gateway-failed', `远端写入 MCP 条目被拒绝（${saved.code}）：${saved.message}`)
    }
  }

  /** 插件同步：提交即安装（弹窗判定是事实源，勾选已一致项即强制重推）。
   *  自身在勾选里时最先同步且只走 ssh 部署通道（installSelfViaSsh + stopInstance
   *  + ensureRunning）：新自身的安装不依赖远端正在运行的旧自身——远端是旧版
   *  时同步路由可能不存在，先卸后装动摇的恰是承载网关链路的插件自己；装毕
   *  重启加载新代码后，其余插件改经重启后版本对齐的新实例安装。其余插件走
   *  远端实例的官方网关 pluginManager.installBundle（GUI 插件页同一后端：
   *  build 审批闭环、bundle 校验、失败回滚、HMR 下装毕即生效都在官方实现
   *  里）。同版本换内容由 payload 文件名的内容盐区分 specifier，hoisted
   *  linker 会真正重新解包。未勾选不动（不删除）。registry 插件按调用选项
   *  分流推送 / 远端 npm 下载；本地路径安装恒本地打包传输（未发布的开发版
   *  本也只有这条路径能到达远端）。远端实例必须处于运行态（网关挂在实例进
   *  程上）——同步入口的设计即先连接后同步。 */
  private async doPluginSync(
    id: string,
    selectedIn: ReadonlySet<string>,
    registryInstall: RegistryPluginInstall,
    approveBuilds: readonly string[],
  ): Promise<void> {
    const runtime = this.runtimeOf(id)
    const connection = this.connectionOf(id)
    if (runtime.running === null || runtime.remoteHome === null) {
      throw new SshFailure(
        'gateway-failed',
        '远端实例未运行：插件同步经远端实例的官方安装通道（挂在该实例进程上），请先连接远端再同步插件',
      )
    }
    const { pluginRows } = await composeLocalRows(await this.deps.readLocalLayers())
    const byName = new Map(pluginRows.map((row) => [row.name, row]))
    // 旧无 scope 名是 npm 第三方包，registry 路径绝不可安装——清单虽已排除，
    // 勾选随请求直传不信任面板，这里再守一道
    // 自身置首（其余保持勾选相对顺序）：ssh 先行装毕重启，其余经新实例网关安装
    const picked = [...selectedIn].filter((name) => !isLegacySelfName(name) && byName.has(name))
    const selected = picked.includes(REMOTE_PLUGIN_NAME)
      ? [REMOTE_PLUGIN_NAME, ...picked.filter((name) => name !== REMOTE_PLUGIN_NAME)]
      : picked

    const installed: string[] = []
    // 自身段会重启实例：accessUrl 随重启换新（token 绑定本次启动），其余插件
    // 的安装一律现取 runtime.running 的地址
    let accessUrl = runtime.running.accessUrl
    for (const name of selected) {
      if (name === REMOTE_PLUGIN_NAME) {
        await this.installSelfViaSsh(id, this.sshTargetOf(connection))
        this.step(id, 'restart-instance', name)
        await this.stopInstance(this.sshTargetOf(connection), id)
        await this.ensureRunning(connection)
        const fresh = this.runtimeOf(id).running
        if (fresh === null) {
          throw new SshFailure('unknown', '远端实例重启后未进入运行态：请查看错误详情或重新连接收敛')
        }
        accessUrl = fresh.accessUrl
        installed.push(name)
        continue
      }
      const row = byName.get(name)
      if (row === undefined) continue
      const viaPush = row.install === 'local' || registryInstall === 'push'
      let spec: string
      if (viaPush) {
        if (row.root === null) {
          throw new SshFailure(
            'unknown',
            `本机未能定位 ${row.name} 的包目录，无法本地传输；请检查其安装后重试`,
          )
        }
        this.step(id, 'push', row.name)
        const packed = await this.deps.packPackage(row.root)
        // payload 上传走远端 half 的路由（附同包其他版本清理——当前文件保留，
        // package.json 的 file: spec 持续引用它；版本段锚定数字：
        // @weilence/dsh-mcp 不误删 @weilence/dsh-mcp-x 的文件）
        const flat = row.name.replace(/^@/, '').replace(/\//g, '-')
        const bytes = await this.deps.readFileBytes(packed.path)
        await this.instanceJson(
          id,
          accessUrl,
          `${PAYLOAD_PATH}?name=${encodeURIComponent(packed.fileName)}&pkg=${encodeURIComponent(flat)}`,
          { bytes },
        )
        // 网关 spec 必须是远端视角的绝对路径（不经 shell，`~` 不展开）
        spec = `${runtime.remoteHome}/.dsh/dsh-remote/payload/${packed.fileName}`
      } else {
        spec = row.version === null ? row.name : `${row.name}@${row.version}`
      }
      this.step(id, 'install', row.name)
      const install = await this.gatewayInstall(id, accessUrl, spec, row.name, approveBuilds)
      if (!install) {
        throw new SshFailure('remote-cmd-failed', `远端安装 ${row.name} 失败：远端网关未确认安装结果`)
      }
      installed.push(row.name)
    }

    this.store.manifest[id] = { ...this.manifestOf(id), plugins: selected }
    await this.persist()
    runtime.lastSync.plugins = { at: this.deps.now(), installed }
  }

  /**
   * 经远端实例官方网关安装一个插件包（installBundle），返回安装是否确认成功。
   * HMR 开启的实例对已装同包拒绝重装（already-installed），官方更新语义就是
   * 先卸后装——这里按同一序列处理（GUI 的 updateBundle 对 file: spec 不可用，
   * 卸装两步是它与 installBundle 的内部组合）。失败分类：build-blocked 携带
   * pendingBuilds 抛出，供面板「允许脚本并重试」；approveBuilds 非空时随请求
   * 传给官方审批（allowBuilds 按 key 持久写入远端 profile，别名失效即报
   * stale-approval 原样上抛）。
   */
  private async gatewayInstall(
    id: string,
    accessUrl: string,
    spec: string,
    name: string,
    approveBuilds: readonly string[],
  ): Promise<boolean> {
    const args: Record<string, unknown> = {
      spec,
      ...(approveBuilds.length === 0 ? {} : { options: { approvedBuilds: [...approveBuilds] } }),
    }
    const install = await this.deps.callGateway(accessUrl, 'pluginManager/installBundle', args)
    if (!install.ok) {
      throw new SshFailure('gateway-failed', `远端安装通道拒绝请求：${install.code} ${install.message}`)
    }
    let result = install.value as GatewayChangeResult
    if (result.application === 'failed' && result.error?.code === 'already-installed') {
      this.step(id, 'remove', name)
      const removed = await this.deps.callGateway(accessUrl, 'pluginManager/removeBundle', { name })
      if (!removed.ok) {
        throw new SshFailure(
          'gateway-failed',
          `远端卸载旧版 ${name} 被拒绝：${removed.code} ${removed.message}`,
        )
      }
      const removeResult = removed.value as GatewayChangeResult
      if (removeResult.application === 'failed') {
        throw new SshFailure(
          'remote-cmd-failed',
          `远端卸载旧版 ${name} 失败：${removeResult.error?.diagnostic ?? removeResult.error?.code ?? '原因未知'}`,
          removeResult.packageResult?.output,
        )
      }
      this.step(id, 'install', name)
      const retried = await this.deps.callGateway(accessUrl, 'pluginManager/installBundle', args)
      if (!retried.ok) {
        throw new SshFailure('gateway-failed', `远端安装通道拒绝请求：${retried.code} ${retried.message}`)
      }
      result = retried.value as GatewayChangeResult
    }
    if (result.application !== 'failed') return true
    if (result.packageResult?.kind === 'build-blocked') {
      const pending = result.pendingBuilds ?? []
      throw new SshFailure(
        'build-blocked',
        pending.length > 0
          ? `远端要求先批准依赖安装脚本：${pending.join('、')}`
          : '远端拦截了依赖安装脚本（未回传待批准包名）',
        result.packageResult.output,
        pending,
      )
    }
    throw new SshFailure(
      'remote-cmd-failed',
      `远端安装 ${name} 失败：${result.error?.diagnostic ?? result.error?.code ?? summarizeOutput('', result.packageResult?.output ?? '')}`,
      result.packageResult?.output,
    )
  }

  /** 全局指令同步：提交即推送（经远端 half 的同步路由原子落盘远端
   *  ~/.dsh/AGENTS.md）；未勾选不动。远端实例由 dsh-agent-instructions 原生
   *  加载（无需装任何插件），下一次尚未开始的模型步骤组装时读取新内容。远端
   *  实例必须运行态（路由挂在实例进程上）。 */
  private async doPromptSync(id: string, selected: ReadonlySet<string>): Promise<void> {
    const runtime = this.runtimeOf(id)
    if (runtime.running === null) {
      throw new SshFailure(
        'gateway-failed',
        '远端实例未运行：全局指令同步经远端实例里 dsh-remote 的同步接口（挂在该实例进程上），请先连接远端再同步',
      )
    }
    const content = await this.deps.readPrompt()
    if (content === null) {
      throw new SshFailure('unknown', '本机没有全局指令文件（~/.dsh/AGENTS.md），无可同步')
    }
    let pushed = false
    if (selected.size > 0) {
      this.step(id, 'push', 'AGENTS.md')
      await this.instanceJson(id, runtime.running.accessUrl, SYNC_PROMPT_PATH, { json: { content } })
      pushed = true
    }
    this.store.manifest[id] = { ...this.manifestOf(id), prompts: pushed }
    await this.persist()
    runtime.lastSync.prompts = { at: this.deps.now(), pushed }
  }
}
