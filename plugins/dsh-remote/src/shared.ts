export const MCP_PLUGIN_NAME = '@deepseek-ai/dsh-mcp-client'

/** 本插件包名（scoped，weilence.com 域名空间；无 scope 包名 dsh-remote 在 npm 已被第三方占用，
 *  远端安装因此不走 registry——部署时本地打包 tgz 推送，见 engine ensureDeployed）。 */
export const REMOTE_PLUGIN_NAME = '@weilence/dsh-remote'

/** 同步清单的排除名：旧无 scope 包名 dsh-remote 已被 npm 第三方占用，registry 安装
 *  会装到别人的包——清单与引擎选中一律排除，且仅排除它。scoped 自身
 *  （@weilence/dsh-remote）不在排除之列：允许进同步清单强制重推（payload 内容盐
 *  换 specifier 必重装），装毕重启实例加载新代码（见 startSync 的 restart-instance）。 */
export function isLegacySelfName(name: string): boolean {
  return name === 'dsh-remote'
}

/** 远端实例的 profile：固定 web（shipped 模板含 dsh-web-app，token 行 / 端口转发的
 *  前提），不可配置（面板无此输入）。headless 模板无 web-app——其参数解析器
 *  不认 --no-open / --port，也永不输出 `dsh web:` 就绪行，起不了可转发的实例。 */
export const REMOTE_PROFILE = 'web'

/** sshAlias 的合法性（OpenSSH 别名字符集，拒绝 shell 元字符）。 */
export const SSH_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** 连接 id 的合法性。 */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** host 路由路径（client api.ts 复用，端点单源）。 */
export const STATE_PATH = '/dsh-remote/state'
export const LOCAL_ROWS_PATH = '/dsh-remote/local-rows'
export const SAVE_PATH = '/dsh-remote/save'
export const DELETE_PATH = '/dsh-remote/delete'
export const TEST_PATH = '/dsh-remote/test'
export const REMOTE_INVENTORY_PATH = '/dsh-remote/remote-inventory'
export const CONNECT_PATH = '/dsh-remote/connect'
export const VERSION_PATH = '/dsh-remote/version'
export const SYNC_PATH = '/dsh-remote/sync'
/** 手动升级远端（远端 dsh 落后本机时的卡片动作）：与连接同一流程的重新装配。 */
export const UPGRADE_PATH = '/dsh-remote/upgrade'
/** 手动重启远端实例（运行中卡片常驻动作）：让已同步的插件内容立即生效。 */
export const RESTART_PATH = '/dsh-remote/restart'
/** 同步事实路由（远端 half：skills 两根摘要 + 全局指令摘要，远端机器视角）。 */
export const SYNC_FACTS_PATH = '/dsh-remote/sync-facts'
/** skills 写入路由（远端 half：按勾选技能清自己的目录后整体重写）。 */
export const SYNC_SKILLS_PATH = '/dsh-remote/sync-skills'
/** 全局指令写入路由（远端 half：原子写远端 ~/.dsh/AGENTS.md）。 */
export const SYNC_PROMPT_PATH = '/dsh-remote/sync-prompt'
/** 插件 payload 上传路由（远端 half：tgz 落盘 payload 目录并清同包其他版本）。 */
export const PAYLOAD_PATH = '/dsh-remote/payload'
/** 实例重启触发路由（远端 half：先应答，随后远端本地 systemctl restart）。 */
export const RESTART_INSTANCE_PATH = '/dsh-remote/restart-instance'

/** 一次实例路由调用的应答：HTTP 状态 + 解析出的 JSON（非 JSON 为 null）+ 原文
 *  （超长截断）。状态语义由引擎解释（200 成功、404 远端插件旧版等）。 */
export interface InstanceRouteAnswer {
  status: number
  json: unknown
  text: string
}
/** 本机 ~/.ssh/config 的主机别名清单（新建 / 编辑表单的选择器）。 */
export const SSH_HOSTS_PATH = '/dsh-remote/ssh-hosts'
/** 为「记住密码」关闭的连接现场补口令：只进宿主内存，永不落盘。 */
export const SECRET_PATH = '/dsh-remote/secret'

/** 非本地（registry 形态）插件的远端安装方式：本地打包传输 / 远端自行 npm 下载。
 *  本地路径安装（link:/file:）的插件不受此选项影响——永远本地传输（开发中的
 *  未发布代码也只有这条路径能到达远端）。 */
export type RegistryPluginInstall = 'push' | 'remote'

/** 直接连接的认证方式：密钥文件（可带私钥口令）或登录密码。 */
export type DirectAuth = 'key' | 'password'

/** 面板的三种登录方式（内存模型用 kind + auth 表达，这里是表单 / 卡片用的投影）。 */
export type LoginKind = 'alias' | 'password' | 'key'

/**
 * 连接目标：`alias` 完全交给 OpenSSH 配置解析（含 agent / 证书 / ProxyJump）；
 * `direct` 显式给出地址、端口、用户与认证方式——不猜凭据，凭据必须落在
 * 密钥文件或密码上。
 */
export type ConnectionTarget =
  | { kind: 'alias'; alias: string }
  | {
      kind: 'direct'
      /** IP 或域名；IPv6 原样存（不带方括号）。 */
      host: string
      /** null = ssh 默认（22）。 */
      port: number | null
      /** null = ssh 默认（当前系统用户）。 */
      user: string | null
      auth: DirectAuth
      /** auth='key' 时的本地私钥路径（保存前已展开 ~，绝对路径）。 */
      identityFile: string | null
    }

/** 口令的可用状态：已写盘 / 只在宿主内存 / 没有。 */
export type SecretState = 'saved' | 'session' | 'none'

/** 连接的访问配置：实例在远端绑定哪个地址、浏览器经哪个主机名访问。
 *  bindAddress null = 连接时自动探测远端主网卡地址；accessHost null = 直接用
 *  绑定地址访问（URL 与公告地址都是它）。 */
export interface AccessConfig {
  /** 远端实例监听的地址字面量（IPv4 / IPv6 具体网卡地址；官方 webserver 拒绝
   *  通配绑定，回环绑定在直连模型下没有访问方）。null = 连接时自动探测。 */
  bindAddress: string | null
  /** 浏览器访问用的主机名（写进实例的 --trusted-host——Host 栅栏只认绑定 IP
   *  字面量、回环与信任名单）。null = 用绑定地址访问。 */
  accessHost: string | null
}

/** 面板看到的连接：口令只有状态，值永不出 host。 */
export interface RemoteConnection {
  id: string
  label: string
  target: ConnectionTarget
  access: AccessConfig
  secretState: SecretState
  /** 是否把口令保存到本机（别名连接恒 false）。 */
  rememberSecret: boolean
  createdAt: string
  updatedAt: string
}

/** target 对应的登录方式（表单投影）。 */
export function loginKindOf(target: ConnectionTarget): LoginKind {
  if (target.kind === 'alias') return 'alias'
  return target.auth
}

/** 卡片 / 弹窗里的连接摘要：别名原样，直连为 [user@]host[:port]。 */
export function targetSummary(target: ConnectionTarget): string {
  if (target.kind === 'alias') return target.alias
  const user = target.user === null ? '' : `${target.user}@`
  const port = target.port === null || target.port === 22 ? '' : `:${target.port}`
  const host = port.length > 0 && target.host.includes(':') ? `[${target.host}]` : target.host
  return `${user}${host}${port}`
}

/** 密码认证必须有口令；密钥文件的口令是可选的，故不强制。 */
export function targetRequiresSecret(target: ConnectionTarget): boolean {
  return target.kind === 'direct' && target.auth === 'password'
}

/** 访问地址 host 段的显示形态：IPv6 字面量加方括号（URL 权威形态），其余原样。 */
export function accessHostDisplay(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}

/** ssh config 条目的一行摘要（选择器与 datalist 用）。 */
export function sshHostMeta(host: SshHostEntry): string {
  const user = host.user === null ? '' : `${host.user}@`
  const name = host.hostname ?? host.alias
  const port = host.port === null || host.port === 22 ? '' : `:${host.port}`
  return `${user}${name}${port}`
}

/** SSH 失败的错误分类（面板按类给修复指引）。 */
export type SshErrorKind =
  | 'auth-failed'
  | 'host-key'
  | 'unreachable'
  /** SSH 本身可达、实例端口从本机（浏览器所在机器）不可达：远端防火墙 / 云
   *  安全组未放行，或本机到绑定地址的路由不通。重启实例无益，显式报错。 */
  | 'instance-unreachable'
  | 'remote-cmd-failed'
  | 'gateway-failed'
  /** 远端 pnpm 拦截了依赖安装脚本（ERR_PNPM_IGNORED_BUILDS）：待批准包名在
   *  error.pendingBuilds，面板据此提供「允许脚本并重试」。 */
  | 'build-blocked'
  | 'timeout'
  | 'local-tool-missing'
  | 'unknown'

/** 连接生命周期阶段（无「断开」操作：远端实例作为 systemd 用户服务常驻，
 *  浏览器经绑定地址直达，本机侧没有需要拆除的常驻进程）。 */
export type ConnPhase = 'idle' | 'probing' | 'deploying' | 'starting' | 'running' | 'error'

/** 进行中的操作（互斥：op 非空时拒绝新操作）。文字进度不在此——面板用
 *  spinner 呈现进行中，过程细节见 progress 时间线。表单里的「测试」是无状态
 *  探针，不占连接操作位。`recover` 由心跳看门狗发起（远端实例被 systemd 判为
 *  inactive / failed 后的自动收敛）——与用户点的连接共用同一全流程，面板据此
 *  区分「用户点的连接」与「自动动作」。`restart` 由运行中卡片的「重启实例」
 *  发起——模块代码不经 HMR，重启是已同步内容即时生效的唯一途径，也用于排障。 */
export interface ConnOp {
  kind:
    | 'connect'
    | 'recover'
    | 'upgrade'
    | 'restart'
    | 'sync-skills'
    | 'sync-mcp'
    | 'sync-plugins'
    | 'sync-prompts'
}

/** 操作步骤时间线的一项（进行中 hover 浮层与失败详情弹窗共用）。 */
export interface OpStep {
  /** 步骤名（host 侧事实，如 probe-node / push，原样展示不翻译）。 */
  step: string
  /** 步骤补充说明（版本号、插件名等）。 */
  detail?: string
  at: string
}

/** 最近一次操作的记录；下一次操作开始时清空，成功失败都保留至彼时。 */
export interface ConnProgress {
  kind: ConnOp['kind']
  steps: OpStep[]
}

/** 本地心跳对远端实例的结论（经访问地址直连 HTTP 探测 + systemd 核实）。null =
 *  最近一次探测正常，或尚未探测。running 为真而此处非空，说明「实例有状况」
 *  ——面板据此把状态如实标出来，而不是一直显示「运行中」。 */
export interface RunningHealth {
  /** restarting = systemd 正在拉起（Restart=on-failure / 手动 restart，绑定
   *  地址与端口不变，通常几十秒自愈）；unresponsive = 进程在（systemd active）
   *  但访问地址上不应答；unknown = 无法核实（ssh 不可达、或密码登录缺口令）。 */
  state: 'restarting' | 'unresponsive' | 'unknown'
  /** 本次结论的观测时间。 */
  at: string
  /** 诊断原文（systemd 状态 + 日志尾部），「查看完整」展示用。 */
  detail?: string
}

/** 运行中连接的 dsh 版本漂移（心跳实时刷新）：remote-behind = 远端旧于本机，
 *  可升级远端；local-behind = 本机旧于远端，提示升级本机但不强制。 */
export type VersionDrift = 'remote-behind' | 'local-behind'

/** 解析 semver（容忍一个前导 `v`；build 元数据忽略）；解析不了回 null。 */
interface ParsedVersion {
  core: [number, number, number]
  pre: (number | string)[]
}

function parseDshVersion(value: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    value.trim(),
  )
  if (match === null) return null
  const pre =
    match[4] === undefined ? [] : match[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id))
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre }
}

/**
 * semver 比较（prerelease 优先级照 npm 语义：无 prerelease > 有；数字标识按
 * 数值、数字 < 字母数字、短的在前）。任一侧解析不了回 null——调用方按无法
 * 判定处理，绝不把畸形输出当成某个方向的版本。
 */
export function compareDshVersion(a: string, b: string): number | null {
  const left = parseDshVersion(a)
  const right = parseDshVersion(b)
  if (left === null || right === null) return null
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const l = left.pre[i]
    const r = right.pre[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    if (typeof l === 'number' && typeof r === 'number') return l < r ? -1 : 1
    if (typeof l === 'number') return -1
    if (typeof r === 'number') return 1
    return l < r ? -1 : 1
  }
  return 0
}

/** dsh 版本漂移判定：远端旧于本机 = remote-behind（可升级远端），远端新于
 *  本机 = local-behind（提示升级本机，不强制）；相等或任一侧读不到 / 解析
 *  不了 = null（无法判定，不驱动任何动作）。 */
export function dshDrift(local: string | null, remote: string | null): VersionDrift | null {
  if (local === null || remote === null) return null
  const cmp = compareDshVersion(local, remote)
  if (cmp === null || cmp === 0) return null
  return cmp < 0 ? 'local-behind' : 'remote-behind'
}

/** running 阶段的事实（访问 URL 由启动日志的 token 与部署段探查的地址组装）。 */
export interface ConnRunning {
  /** 浏览器直达实例的 URL（含启动 token——「打开」按钮直接消费，界面不展示），
   *  也是心跳版本查询与插件同步网关调用的基地址。 */
  accessUrl: string
  /** 实例绑定的远端地址字面量（连接探查定格，unit 内容与它一致）。 */
  bindAddress: string
  /** 访问主机名（连接的 access 配置定格；null = 用绑定地址访问）。 */
  accessHost: string | null
  /** 实例监听端口（unit 里的既定值）。 */
  port: number
  /** 远端实例主进程 pid（systemd MainPID，信息展示用；进程存活性由单元管理）。 */
  pid: number
  since: string
  /** 部署段探查定格的远端机器事实——与表单「测试」同一组查询（node -v / npm -v /
   *  dsh -V），重连时刷新；远端自行升级后以重连为准。 */
  machine: { node: string; npm: string; dsh: string }
  /** 实例自报身份：连接时的版本判定种下，心跳经访问地址 GET /version 实时刷新；
   *  null = 从未问到（面板回退显示 machine.dsh）。 */
  instance: { dsh: string | null; plugin: string | null } | null
  /** 版本漂移（心跳实时刷新）：判定基准是本机现读的已装 dsh 版本（localDsh），
   *  与实例自报逐拍比对——null = 一致或任一侧读不到。 */
  drift: VersionDrift | null
  /** 漂移判定的本机侧版本（部署对齐目标的同口径现读值；读不到为 null）。 */
  localDsh: string | null
  /** 心跳结论；正常或未探测为 null。 */
  health: RunningHealth | null
}

/** 连接的运行态快照（GET /state 的组成部分）。 */
export interface ConnState {
  phase: ConnPhase
  op: ConnOp | null
  /** 最近一次操作的 kind 与步骤时间线（进行中浮层 / 失败详情弹窗用）。 */
  progress: ConnProgress | null
  running: ConnRunning | null
  /** 最近一次操作的错误（message 为单行摘要；detail 为完整输出，面板「查看完整」
   *  弹窗用）；同步失败时连接仍可处于 running。 */
  error: { message: string; kind: SshErrorKind; detail?: string; pendingBuilds?: string[] } | null
  /** 最近一次各同步的结果摘要（面板展示用；提交即执行无跳过分支，只报处理量）。 */
  lastSync: {
    skills: { at: string; pushed: number } | null
    mcp: { at: string; installed: string[] } | null
    plugins: { at: string; installed: string[] } | null
    prompts: { at: string; pushed: boolean } | null
  }
}

/** 一个条目与远端比对后的结论：same 跳过写入，diff 覆盖，absent 远端安装，
 *  unknown 值读不出——一律按 diff 保守执行（宁可重推不可漏装）。 */
export type ItemStatus = 'same' | 'diff' | 'absent' | 'unknown'

/** 递归按 key 排序的稳定 JSON：两侧 YAML 键序 / 注释差异不参与相等性。 */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** 官方 Connectors 行插件的模块名——两层 patch 里装载它的 `mcp-server-*`
 *  insert 行就是 Connectors 页的自定义 MCP 服务器。 */
export const MCP_SERVER_ROW_NAME = '@deepseek-ai/dsh-mcp-manager/server'

/** 官方 ServerDraft 的名称校验口径（server-form.ts 的 SERVER_NAME）。 */
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/

/** 官方保存路径会重写的行配置字段（server-form.ts 的 FORM_FIELDS 去掉
 *  `enabled`——行配置不接受它、保存即丢弃，出现即视为表单外字段）。`oauth`
 *  单独归类，不在本集合。 */
export const MCP_FORM_FIELDS = new Set([
  'serverName',
  'transport',
  'url',
  'headers',
  'command',
  'args',
  'env',
  'cwd',
])

/** 一行 MCP 不可同步的原因（官方 ServerDraft 无透传通道，写入会丢语义——
 *  一律禁选并显式标注，不静默降级）。 */
export type McpUnsupported = 'oauth' | 'credential-ref' | 'foreign-fields' | 'invalid'

/** 镜像官方 Connectors 的 editable 判定：serverName 为字符串、transport 合法
 *  时行配置可进表单（远端事实的 raw 即同一对象）；其余返回 null。 */
export function editableMcpConfig(
  config: unknown,
): (Record<string, unknown> & { serverName: string; transport: 'stdio' | 'streamable-http' }) | null {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return null
  const record = config as Record<string, unknown> & { serverName?: unknown; transport?: unknown }
  if (typeof record.serverName !== 'string' || !MCP_SERVER_NAME.test(record.serverName)) return null
  if (record.transport !== 'stdio' && record.transport !== 'streamable-http') return null
  return record as Record<string, unknown> & { serverName: string; transport: 'stdio' | 'streamable-http' }
}

/** MCP 行配置的签名：可编辑配置的规范化 JSON（键序无关；远端事实的 raw 与
 *  本机行配置同构，双端同函数成立）。配置不合法为 null（无法比对）。 */
export function mcpSignature(config: unknown): string | null {
  const editable = editableMcpConfig(config)
  return editable === null ? null : canonicalJson(editable)
}

/** 官方凭据前缀归一（credentialRef(name, '')）：大小写、`-`、`_` 差异映射到
 *  同一凭据命名空间——官方 saveServer 按它判 name-taken，远端已有行的匹配
 *  也按它对齐（同名编辑、前缀等价同样算已存在）。 */
export function mcpRefKey(name: string): string {
  return `MCP_${name}_`.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
}

/** 行配置的传输形态摘要（stdio 命令行或 http 端点；推断不出给占位）——本机
 *  清单与远端事实共用同一构建。 */
export function mcpRowSummary(config: Record<string, unknown>): string {
  const args = Array.isArray(config.args) ? config.args.filter((item) => typeof item === 'string') : []
  if (typeof config.command === 'string' && config.command.length > 0) {
    return [config.command, args.join(' ')].filter((part) => part.length > 0).join(' ') || 'stdio'
  }
  if (typeof config.url === 'string' && config.url.length > 0) return config.url
  return '未声明传输'
}

/** 远端一个技能的事实（digest = 内容摘要；null = 远端摘要管道失败）。 */
export interface RemoteSkillFact {
  name: string
  digest: string | null
}

/** 远端一个 Connectors 行的事实（name 即 serverName；raw 签名与本机行配置
 *  同函数同口径）。 */
export interface RemoteMcpFact {
  /** 行 id（官方行的 `mcp-server-<名称>`；编辑远端行时传给 saveServer）。 */
  id: string
  name: string
  /** 行配置签名（官方 raw 读不出为 null → 无法比对）。 */
  signature: string | null
  /** 传输形态摘要（弹窗「远端：…」对比行用）。 */
  summary: string
  /** 行状态：开启 / 停用 / 启动失败。 */
  state: 'on' | 'off' | 'failed'
  /** failed 时的启动错误原文。 */
  error?: string
  /** 非远端 profile patch 插入的继承行——saveServer 新建会 name-taken，禁选。 */
  inherited: boolean
}

/** 远端一个插件的事实（列表恒为 bundles 激活清单；version null = 读不到）。 */
export interface RemotePluginFact {
  name: string
  version: string | null
}

export function skillStatus(local: string | null, remote: RemoteSkillFact | undefined): ItemStatus {
  if (remote === undefined) return 'absent'
  if (local === null || remote.digest === null) return 'unknown'
  return local === remote.digest ? 'same' : 'diff'
}

/** 全局指令文件（~/.dsh/AGENTS.md）的远端事实；null = 读取失败（无法比对，同步侧保守推送）。 */
export interface RemotePromptFact {
  exists: boolean
  /** 存在时的内容摘要；读不到（权限等）为 null。 */
  digest: string | null
}

export function promptStatus(local: string, remote: RemotePromptFact | null): ItemStatus {
  if (remote === null) return 'unknown'
  if (!remote.exists) return 'absent'
  if (remote.digest === null) return 'unknown'
  return local === remote.digest ? 'same' : 'diff'
}

export function mcpStatus(localSignature: string | null, remote: RemoteMcpFact | undefined): ItemStatus {
  if (remote === undefined) return 'absent'
  if (localSignature === null || remote.signature === null) return 'unknown'
  return remote.signature === localSignature ? 'same' : 'diff'
}

/** 插件条目比对（remote 缺席 = 远端 bundles 未激活，任侧值缺失 = 无法比对）。
 *  比对值恒为版本号——npm 语义下版本即内容契约，本地打包传输与远端 npm 下载
 *  同判；同版本换内容不可见，改码推远端必须 bump version。 */
export function pluginStatus(local: string | null, remote: string | null | undefined): ItemStatus {
  if (remote === undefined) return 'absent'
  if (local === null || remote === null) return 'unknown'
  return local === remote ? 'same' : 'diff'
}

/** 面板一行：持久化声明 + 运行态快照。 */
export type ConnRow = RemoteConnection & { state: ConnState }

/** 本机工具探针结果（ssh 缺失时面板置顶告警并禁用操作）。 */
export interface LocalEnv {
  profileName: string | null
  /** $DSH_HOME 绝对路径（同步源与存储定位用）。 */
  home: string
  ssh: boolean
}

/** 同步事实路由的响应（远端机器视角的四类中 skills / prompts 两类事实；
 *  MCP 走官方 connectors、插件走官方 pluginManager，不经此路由）。 */
export interface RemoteFactsResponse {
  skills: Record<'user-dsh' | 'user-agents', { name: string; digest: string | null }[]>
  prompts: { exists: boolean; digest: string | null }
}

/** skills 写入路由的负载：勾选技能逐个分组（path 为 POSIX 相对路径；远端按
 *  技能清自己的目录后整体重写——远端独有技能不受影响）。 */
export interface SkillSyncPayload {
  root: 'user-dsh' | 'user-agents'
  entries: { name: string; files: { path: string; contentBase64: string }[] }[]
}

/** 本机技能行（两个用户级根扫描，供勾选同步）。 */
export interface LocalSkillRow {
  name: string
  /** 所在根：$DSH_HOME/skills 或 ~/.agents/skills。 */
  root: 'user-dsh' | 'user-agents'
  /** frontmatter 的 description（提取失败为 null）。 */
  description: string | null
  /** 内容摘要（技能全部文件的折叠指纹；读取失败为 null → 按无法比对处理）。 */
  digest: string | null
}

/** 本机 MCP 行（两层 patch 里装载官方行插件的 `mcp-server-*` insert 行，生效
 *  值按行 id fold 覆盖行；即本机 Connectors 页管理的同一批行，供勾选下发）。 */
export interface LocalMcpRow {
  /** patch 行 id（`mcp-server-<名称>`；手写行的 id 不保证此形态）。 */
  id: string
  /** 服务器名（config.serverName，即官方 ServerDraft 的 name）。 */
  name: string
  /** 声明所在层。 */
  source: 'profile' | 'home'
  /** 传输形态摘要（stdio 命令或 http 端点）。 */
  summary: string
  /** 行配置签名（canonicalJson；配置不合法为 null → 无法比对）。 */
  signature: string | null
  /** 不可同步原因；undefined = 可勾选同步。 */
  unsupported?: McpUnsupported
  /** 生效行配置（引擎转官方保存草稿用；不参与判等）。 */
  config: Record<string, unknown>
}

/** 官方 Connectors ServerDraft 的镜像（固定形状、无透传通道；映射语义见
 *  docs/sync.md「MCP 同步」）。凭据引用与 OAuth 的行进不了这个形状——它们
 *  正是禁选的原因。 */
export interface McpServerDraft {
  name: string
  transport: 'streamable-http' | 'stdio'
  url: string
  headers: { key: string; value: string }[]
  command: string
  args: string[]
  env: { key: string; value: string }[]
  cwd: string
  auth: 'none'
  token: ''
  clientId: ''
  scope: ''
}

/** 本机插件行（两层用户 patch 的 insert 清单，供勾选同步到远端）。 */
export interface LocalPluginRow {
  /** patch 行 id。 */
  id: string
  /** 插件包名（同步安装的目标名）。 */
  name: string
  /** 声明所在层。 */
  source: 'profile' | 'home'
  /** 安装形态：本地路径（link:/file: spec）或 registry 依赖。 */
  install: 'local' | 'registry'
  /** 本机包根目录（local 为 spec 目标；registry 为层内 node_modules 实体）；定位失败为 null。 */
  root: string | null
  /** 本机包版本（root 下 package.json 的 version）；读取失败为 null。 */
  version: string | null
}

/** 本机全局指令文件行（AGENTS.md——宿主原生加载的用户全局指令，dsh-prompts 面板全局档管理的同一文件）。 */
export interface LocalPromptRow {
  /** 本机文件绝对路径。 */
  path: string
  /** 内容摘要；文件不存在为 null（无可同步）。 */
  digest: string | null
}

/** GET /local-rows 的响应。 */
export interface LocalRowsResponse {
  skillRows: LocalSkillRow[]
  mcpRows: LocalMcpRow[]
  pluginRows: LocalPluginRow[]
  promptRow: LocalPromptRow
  /** profileContext 不可用（非 profile 启动）时为 false，清单为空。 */
  available: boolean
}

/** POST /remote-inventory 的响应：四类条目的远端事实（弹窗徽标的判定源——弹窗判定即事实源，
 *  提交时不再重判）。字段 null = 该类事实读取失败——弹窗按「无法比对」降级渲染，
 *  不阻断同步（同步只新增/覆盖，无删除风险）；ssh 连接级失败仍原样抛。 */
export interface RemoteInventoryResponse {
  /** 远端两个 skills 根的技能摘要（按根区分：本机同名技能在不同根是不同条目）。 */
  skills: Record<'user-dsh' | 'user-agents', RemoteSkillFact[] | null>
  /** 远端实例 Connectors 行的事实（按 serverName 对齐）；实例未运行或通道
   *  失败为 null——弹窗按「无法比对」渲染。 */
  mcp: RemoteMcpFact[] | null
  /** 远端 bundles 激活清单及各自已装版本。 */
  plugins: RemotePluginFact[] | null
  /** 远端全局指令文件（AGENTS.md）事实；null = 读取失败。 */
  prompts: RemotePromptFact | null
}

export interface SaveRequest {
  /** 编辑时的连接 id；缺省为新建。 */
  id?: string
  label: string
  target: ConnectionTarget
  /** 访问配置：缺省 = 自动探测绑定地址、直接用绑定地址访问。 */
  access?: AccessConfig
  /** 新口令：缺省 = 沿用原值；'' = 清除；非空 = 覆盖（不 trim，密码允许首尾空格）。 */
  secret?: string
  /** 记住口令 = 写入本机连接库；缺省 / false 只进宿主内存。 */
  rememberSecret: boolean
}

/** 表单里的无状态探针：不要求名称、不保存、不占连接操作位。 */
export interface TestRequest {
  /** 编辑已有连接时带上：没填口令就复用它的已保存 / 本次会话口令。 */
  id?: string
  target: ConnectionTarget
  /** 表单里新输入的口令（优先于 id 对应的口令）。 */
  secret?: string
}

/** 现场补口令：只进宿主内存，永不写盘。 */
export interface SecretRequest {
  id: string
  secret: string
}

/** ~/.ssh/config 里一个可选的别名（字段是配置里的声明值，不是 ssh 的生效值）。 */
export interface SshHostEntry {
  alias: string
  hostname: string | null
  user: string | null
  port: number | null
  identityFile: string | null
  /** ProxyJump / ProxyCommand 的原文（仅展示）。 */
  proxy: string | null
}

export interface SshHostsResponse {
  /** ~/.ssh/config 的绝对路径（展示、可复制）。 */
  path: string
  exists: boolean
  hosts: SshHostEntry[]
  /** 读取 / 解析失败原因；hosts 仍返回已解析出的部分。 */
  error: string | null
}

export interface StateResponse {
  env: LocalEnv
  connections: ConnRow[]
}

export interface TestResponse {
  ok: boolean
  nodeVersion: string | null
  npmVersion: string | null
  dshVersion: string | null
  /** 远端候选绑定地址（非回环 IPv4 字面量，hostname -I 顺序）；读不到为空。
   *  「绑定地址」留空时引擎自动取第一个，清单在此供表单挑选展示。 */
  bindAddresses: readonly string[]
  error: { message: string; kind: SshErrorKind } | null
}

export interface OpRequest {
  id: string
}

export type SyncKind = 'skills' | 'mcp' | 'plugins' | 'prompts'

/** 远端实例官方网关（POST /api/<namespace>/<method> RPC）的单次应答：ok: true
 *  携带端点结果值；ok: false 是网关级拒绝（代码 + 原文），业务失败在结果值内。 */
export type GatewayAnswer = { ok: true; value: unknown } | { ok: false; code: string; message: string }

/** POST /sync：勾选清单随请求直传（提交即执行——勾选项全量安装/覆盖；
 *  未勾选 = 不动——同步只往远端新增/覆盖，永不删除远端内容）。 */
export interface SyncRequest {
  id: string
  kind: SyncKind
  /** 勾选项（skills 技能名 / MCP serverName / 插件包名 / prompts 恒为 AGENTS.md）。 */
  names: string[]
  /** 非本地插件安装方式（仅 plugins 类别；缺省 'remote'）。 */
  registryPluginInstall?: RegistryPluginInstall
  /** build-blocked 失败后用户批准的依赖安装脚本包名（仅 plugins 类别的重试；
   *  随 installBundle 的 approvedBuilds 传给远端官方安装通道）。 */
  approveBuilds?: string[]
}
