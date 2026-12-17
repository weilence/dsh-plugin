import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import { HttpError, isExpectedHost, isTrustedFetch, readJsonBody, writeJson } from '@dsh-plugins/shared/http'
import { errMsg } from '@dsh-plugins/shared'
import {
  collectSkillFiles,
  composeLocalRows,
  profileContextOf,
  readLocalLayers,
  scanSkillRows,
  scanMcpRows,
  scanPrompt,
  skillsRoots,
  promptFile,
} from './localenv'
import {
  RemoteEngine,
  BusyError,
  NotFoundError,
  OP_TIMEOUT_MS,
  SecretRequiredError,
  type EngineDeps,
} from './engine'
import { ValidationError } from './connections'
import {
  callRemoteGateway,
  callInstanceRoute,
  exchangeInstanceCookie,
  InstanceAuthFailure,
  openRemoteStreamFirst,
} from './gateway'
import { UNIT_NAME } from './service'
import { readSshConfig } from './sshconfig'
import { createSshTransport, SshFailure, mergedOutput, summarizeOutput, type SshTarget } from './ssh'
import { decodeLocalOutput, resolveWindowsPnpm, windowsConsoleCodepage } from './localproc'
import {
  CONNECT_PATH,
  DELETE_PATH,
  LOCAL_ROWS_PATH,
  PAYLOAD_PATH,
  REMOTE_INVENTORY_PATH,
  RESTART_INSTANCE_PATH,
  SAVE_PATH,
  SECRET_PATH,
  SYNC_FACTS_PATH,
  SYNC_PROMPT_PATH,
  SYNC_SKILLS_PATH,
  SSH_HOSTS_PATH,
  STATE_PATH,
  SYNC_PATH,
  TEST_PATH,
  UPGRADE_PATH,
  RESTART_PATH,
  VERSION_PATH,
  type LocalRowsResponse,
  type LocalSkillRow,
  type OpRequest,
  type RemoteFactsResponse,
  type SkillSyncPayload,
  type SaveRequest,
  type SecretRequest,
  type SshHostsResponse,
  type StateResponse,
  type SyncRequest,
  type TestRequest,
} from './shared'

export const inject: string[] = ['webServer']

/** 本机工具探针（结果缓存到进程生命周期）。 */
async function probeTool(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

// 本机 dsh 运行时版本的两个口径（同一事实源，取值时机不同）：
// - 快照（/version 自报 + 远端实例身份判定）：模块加载时定格。远端实例进程里
//   运行时读磁盘会被连接的部署段升级污染——报出「新版本」而进程跑着旧代码；
//   模块加载即进程启动，此刻磁盘 = 加载的代码。取不到回 null。
// - 现读（currentDshVersion，部署对齐目标 + 版本漂移基准）：getDshRuntimeVersion
//   每次调用读盘，宿主磁盘不经本插件改动、无污染路径——本机升级 dsh 而宿主未
//   重启时，现读让「远端可升级」立刻成立。读不到回 null，部署段据此中止——
//   不回退安装 latest 的论证见 engine ensureDeployed。
const dshAppBoot: typeof import('@deepseek-ai/dsh-app-boot') | null =
  await import('@deepseek-ai/dsh-app-boot').catch(() => null)

const localDshVersion: string | null = dshAppBoot?.getDshRuntimeVersion() ?? null

async function currentDshVersion(): Promise<string | null> {
  if (dshAppBoot === null) return null
  try {
    return dshAppBoot.getDshRuntimeVersion()
  } catch {
    return null
  }
}

/** 构建产物 lib/index.js 所在包根（lib 的上一级）。 */
function pluginPackageRoot(): string {
  return dirname(dirname(fileURLToPath(import.meta.url)))
}

/** 本插件版本，模块加载时定格（远端部署版本对比目标 + /version 上报值）。
 *  必须是快照：远端实例进程里运行时读磁盘会被连接的部署段升级污染——报出
 *  「新版本」而实际跑着旧代码；模块加载即进程启动，此刻磁盘 = 加载的代码。
 *  读不到回 null（部署侧退化为每次重装）。 */
const localPluginVersion: string | null = (() => {
  try {
    const manifest = JSON.parse(readFileSync(join(pluginPackageRoot(), 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof manifest.version === 'string' && manifest.version.length > 0 ? manifest.version : null
  } catch {
    return null
  }
})()

/** 宿主进程解析不到 pnpm 的显式报错。GUI 启动不继承 shell 配置注入的 PATH
 *  （shell rc / PowerShell profile / mise activate 等），必须落在用户或系统
 *  环境变量 PATH 上。 */
const PNPM_MISSING_MESSAGE =
  '本机未找到 pnpm：插件同步与部署的打包需要它。GUI 启动的宿主不继承 shell 配置注入的 PATH，请把 pnpm 所在目录加入用户或系统 PATH 后重启宿主'

export interface PackOptions {
  /** 测试注入：win32 的平台判定与 pnpm 解析口径。 */
  win32?: boolean
  resolvePnpm?: () => string | null
}

/** 包根是否有任何 JS 产物文件（.js/.mjs/.cjs）：产物目录随包而异（本仓库
 *  tsdown 统一 lib，第三方包可能是 dist 等），跳过 node_modules 与 .git 的
 *  递归扫描，以「存在可加载的 JS 文件」为准。 */
async function hasBuiltJs(root: string): Promise<boolean> {
  const skip = new Set(['node_modules', '.git'])
  const pending: string[] = [root]
  for (;;) {
    const dir = pending.pop()
    if (dir === undefined) return false
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue // 不可读目录不中止判定：其余部分扫到产物即算有
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) pending.push(join(dir, entry.name))
      } else if (entry.isFile() && /\.(?:js|mjs|cjs)$/i.test(entry.name)) {
        return true
      }
    }
  }
}

/**
 * 本地组装任意插件包根的 tgz：`pnpm pack --config.ignore-scripts=true` 打包
 * ——发布语义（files 白名单、catalog:/workspace: 依赖落成具体 range），产物
 * 名即 <扁平化包名>-<version>.tgz。ignore-scripts 让打包成为纯传输动作、不执行
 * 包内任何脚本：同步 / 部署传输的是本机当前已构建的产物，不隐式重构建——
 * link 安装下重建会重写本机运行中插件的产物文件，触发宿主 HMR 重载、砸掉
 * 打开中的面板页面（实际发生过）；同步第三方插件时也不在其包目录里执行任意
 * 脚本。传输前提是产物存在：包根有 package.json 而没有任何 JS 产物文件时
 * 显式报错（典型：新 clone 未构建），不静默打出缺产物的坏包。插件判等是
 * 版本号（见 shared.pluginStatus），文件选择不影响判定；workspace 协议不改写
 * 则远端 pnpm 解析不了依赖（ERR_PNPM_SPEC_NOT_SUPPORTED_BY_ANY_RESOLVER，
 * catalog: 实际发生过）。打包走标准工具，不用系统 tar 手拼；宿主进程必须
 * 解析得到 pnpm——GUI 启动不继承 shell rc 的 PATH，Windows 先按 PATH ×
 * 扩展名显式解析出绝对路径，找不到直接显式报错，也绝不把「命令不存在」交给
 * cmd 报本地化错误（不回退自实现打包：两套打包行为会让产物不确定）。staging
 * 留在系统 tmp，交给 OS 清理。
 */
export async function packPackage(
  root: string,
  options: PackOptions = {},
): Promise<{ path: string; fileName: string }> {
  const real = await realpath(root)
  const staging = await mkdtemp(join(tmpdir(), 'dsh-remote-pack-'))
  const isWin32 = options.win32 ?? process.platform === 'win32'
  let file = 'pnpm'
  if (isWin32) {
    const resolved = options.resolvePnpm ? options.resolvePnpm() : resolveWindowsPnpm(process.env.PATH)
    if (resolved === null) throw new SshFailure('local-tool-missing', PNPM_MISSING_MESSAGE)
    file = resolved
  }
  // 传输前提是产物存在：包根缺 package.json 交给 pnpm 报错（原样上抛）；
  // 有 package.json 而无任何 JS 产物在这里显式拦截（发生在 spawn 之前，不真
  // 跑 pnpm），不静默打出缺产物的坏包
  if (existsSync(join(real, 'package.json')) && !(await hasBuiltJs(real))) {
    throw new SshFailure(
      'unknown',
      `包根 ${real} 没有任何构建产物（.js）：打包不执行包内构建脚本（传输当前产物），请先构建后重试`,
    )
  }
  // 产物名不解析 pnpm 输出（--json 与包内脚本输出都不可靠），改为读全新空
  // 目录里唯一落地的 tgz。解析到 .exe 直接 spawn（不经 cmd，参数不加
  // 引号）；.cmd 只能走 shell，命令路径与目标目录都加引号；unix 保持参数数组
  // 不经 shell（临时目录路径可能含空格）。
  const isScript = isWin32 && /\.(?:cmd|bat)$/i.test(file)
  const destination = isScript ? `--pack-destination="${staging}"` : `--pack-destination=${staging}`
  const chunks: Buffer[] = []
  const result = await new Promise<{ code: number }>((resolve, reject) => {
    const child = spawn(
      isScript ? `"${file}"` : file,
      ['pack', '--config.ignore-scripts=true', destination],
      {
        cwd: real,
        windowsHide: true,
        shell: isScript,
      },
    )
    child.stdout?.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'ENOENT' ? new SshFailure('local-tool-missing', PNPM_MISSING_MESSAGE) : error)
    })
    child.on('close', (code) => {
      resolve({ code: code ?? -1 })
    })
  })
  if (result.code !== 0) {
    // cmd.exe 的本地化失败文本按控制台 OEM 代码页写管道（zh-CN 是 GBK），
    // UTF-8 优先解码、含替换符才按代码页回退（策略与边界见 localproc.ts）。
    const output = decodeLocalOutput(chunks, isWin32, isWin32 ? await windowsConsoleCodepage() : null)
    throw new SshFailure('unknown', `pnpm pack 失败：${summarizeOutput('', output)}`)
  }
  const files = (await readdir(staging)).filter((name) => name.endsWith('.tgz'))
  if (files.length !== 1) {
    throw new SshFailure('unknown', `pnpm pack 未产出唯一 tgz（得到 ${String(files.length)} 个），无法传输`)
  }
  // 内容盐：tgz 字节的 sha256 前 8 位入文件名。远端 profile 固定 hoisted linker，
  // 同 name@version 重装被 pnpm 判等跳过（--force 也绕不过）——勾选已一致项的
  // 强制重推（典型：改码后忘了 bump version）靠盐变化换 specifier 才会真正重新
  // 解包；内容真一致则同名，远端自然跳过，本来也无事可做。
  const original = join(staging, files[0])
  const salt = createHash('sha256')
    .update(await readFile(original))
    .digest('hex')
    .slice(0, 8)
  const fileName = files[0].replace(/\.tgz$/, `-${salt}.tgz`)
  const path = join(staging, fileName)
  await rename(original, path)
  return { path, fileName }
}

/** 部署自装：本插件打包（--ignore-scripts 纯传输；宿主进程正在运行本插件，
 *  产物必然已在盘上，打包只是把它装进 tgz）。 */
async function packPlugin(): Promise<{ path: string; fileName: string }> {
  return packPackage(pluginPackageRoot())
}

/** 单文件二进制推送：tgz 经 ssh stdin 直写远端 payload 目录。 */
async function pushFile(
  transport: { exec: EngineDeps['exec'] },
  target: SshTarget,
  localPath: string,
  remoteDir: string,
  fileName: string,
): Promise<void> {
  const payload = await readFile(localPath)
  const pushed = await transport.exec(target, `mkdir -p ${remoteDir} && cat > ${remoteDir}/${fileName}`, {
    stdin: payload,
    timeoutMs: 120_000,
  })
  if (pushed.code !== 0)
    throw new SshFailure(
      'remote-cmd-failed',
      `推送 ${fileName} 失败：${summarizeOutput('', pushed.stderr)}`,
      mergedOutput('', pushed.stderr),
    )
}

function makeEngine(ctx: Context): RemoteEngine {
  const homeDir = dshHomePath()
  const transport = createSshTransport(homeDir)
  const deps: EngineDeps = {
    exec: transport.exec,
    // 实例端口从本机（浏览器所在机器）的 TCP 可达性：健康检查（HTTP）失败时
    // 区分「网络不通」与「实例病了」——不通属防火墙 / 安全组 / 路由问题，重启
    // 实例无益，引擎据此显式报错。任何错误（拒绝 / 超时 / DNS）一律按不可达。
    instanceReachable: (host, port) =>
      new Promise<boolean>((resolve) => {
        const socket = connect({ host, port, timeout: 5_000 })
        socket.once('connect', () => {
          socket.destroy()
          resolve(true)
        })
        socket.once('timeout', () => {
          socket.destroy()
          resolve(false)
        })
        socket.once('error', () => {
          socket.destroy()
          resolve(false)
        })
      }),
    // 健康检查只证明隧道通：远端对无凭据的 GET / 应答 401（index 由
    // browser-auth 把守），任何 HTTP 响应都表示隧道可用，仅网络层失败视为不可用。
    healthCheck: async (url) => {
      try {
        await fetch(url, { redirect: 'manual' })
        return true
      } catch {
        return false
      }
    },
    // 经访问地址问远端实例的运行身份：token 换 Cookie 后 GET /version（apply 时
    // 定格的快照）。404 = 实例运行着未带该接口的旧插件；其余失败回错误原文，
    // 由引擎按「无法判定」显式失败（不盲目重启）。
    instanceVersion: async (accessUrl) => {
      try {
        const url = new URL(accessUrl)
        const signal = AbortSignal.timeout(15_000)
        let cookie: string
        try {
          cookie = await exchangeInstanceCookie(url, signal)
        } catch (error) {
          return {
            ok: false as const,
            ...(error instanceof InstanceAuthFailure ? { http: error.status } : {}),
            error: errMsg(error),
          }
        }
        const response = await fetch(new URL(VERSION_PATH, url.origin), {
          redirect: 'manual',
          signal,
          headers: { cookie, 'sec-fetch-site': 'same-origin', origin: url.origin },
        })
        if (response.status === 404) return { ok: false as const, http: 404 }
        if (!response.ok) return { ok: false as const, http: response.status }
        const body = (await response.json()) as { dsh?: unknown; plugin?: unknown }
        return {
          ok: true as const,
          dsh: typeof body.dsh === 'string' ? body.dsh : null,
          plugin: typeof body.plugin === 'string' ? body.plugin : null,
        }
      } catch (error) {
        return { ok: false as const, error: errMsg(error) }
      }
    },
    // 经访问地址调用远端实例官方网关（插件同步的安装通道）；超时与 CLI 时代同值
    callGateway: (accessUrl, method, args) =>
      callRemoteGateway(new URL(accessUrl), method, args, AbortSignal.timeout(OP_TIMEOUT_MS)),
    // 经访问地址打开远端实例官方流式网关取首帧（MCP 同步的 Connectors 通道）
    gatewayStreamFirst: (accessUrl, endpoint, args) =>
      openRemoteStreamFirst(new URL(accessUrl), endpoint, args, AbortSignal.timeout(OP_TIMEOUT_MS)),
    // 经访问地址调用远端实例里本插件自己注册的路由（同步域的事实与写入）；
    // 超时与网关调用同值
    instanceRoute: (accessUrl, path, payload) =>
      callInstanceRoute(new URL(accessUrl), path, payload, AbortSignal.timeout(OP_TIMEOUT_MS)),
    // 技能文件收集（镜像指纹口径；skills 同步负载）
    collectSkillFiles: (root, names) => collectSkillFiles(root, names),
    readFileBytes: (path) => readFile(path),
    pushFile: (target, localPath, remoteDir, fileName) =>
      pushFile(transport, target, localPath, remoteDir, fileName),
    readLocalLayers: () => readLocalLayers(profileContextOf(ctx)),
    // 技能行带内容摘要：同步弹窗的「一致」判定源
    scanSkills: async () => {
      const roots = []
      for (const root of skillsRoots()) {
        roots.push({
          key: root.key,
          path: root.path,
          rows: (await scanSkillRows(root)).map(({ name, digest }) => ({ name, digest })),
        })
      }
      return roots
    },
    readPrompt: async () => {
      const home = profileContextOf(ctx)?.home ?? dshHomePath()
      try {
        return await readFile(promptFile(home), 'utf8')
      } catch {
        return null
      }
    },
    currentDshVersion,
    localPluginVersion,
    packPlugin,
    packPackage,
    homeDir,
    now: () => new Date().toISOString(),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
  return new RemoteEngine(deps)
}

function statusOf(error: unknown): number {
  if (error instanceof HttpError) return error.status
  if (error instanceof ValidationError) return 400
  if (error instanceof BusyError) return 409
  if (error instanceof SecretRequiredError) return 409
  if (error instanceof NotFoundError) return 404
  return 500
}

/** 读取原始请求体（上限保护）——payload 上传路由用（tgz 二进制）。 */
async function readRawBody(req: IncomingMessage, limitBytes = 512 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const piece = chunk as Buffer
    size += piece.byteLength
    if (size > limitBytes) throw new HttpError(413, 'payload 超过大小上限')
    chunks.push(piece)
  }
  return Buffer.concat(chunks)
}

export async function apply(ctx: Context): Promise<void> {
  const engine = makeEngine(ctx)
  await engine.load()
  applyWithEngine(ctx, engine)
}

/** 路由挂载（engine 注入口：host.test.ts 用假引擎依赖驱动集成往返）。 */
export function applyWithEngine(ctx: Context, engine: RemoteEngine): void {
  let toolsProbe: Promise<{ ssh: boolean }> | undefined

  const probeTools = (): Promise<{ ssh: boolean }> => {
    toolsProbe ??= probeTool('ssh', ['-V']).then((ssh) => ({ ssh }))
    return toolsProbe
  }

  const guard = (req: IncomingMessage, res: ServerResponse, method: 'GET' | 'POST'): boolean => {
    // 认证由宿主路由默认 required 准入在分发前完成，这里只做 Host / 方法 / 来源校验。
    if (!isExpectedHost(req, ctx.webServer.host) || req.method !== method) {
      writeJson(res, 403, { error: 'forbidden' })
      return false
    }
    if (method === 'POST' && !isTrustedFetch(req)) {
      writeJson(res, 403, { error: 'forbidden' })
      return false
    }
    return true
  }

  const connIdOf = async (req: IncomingMessage): Promise<string> => {
    const body = await readJsonBody(req)
    const id = (body as unknown as OpRequest).id
    if (typeof id !== 'string' || id.length === 0) throw new HttpError(400, '缺少 id')
    return id
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: STATE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'GET')) return
            await engine.load()
            // 存活心跳搭在面板轮询上：只探 running 连接、内部 10s 节流、不占本次
            // 响应（结论在下一轮 /state 里体现）。刻意不用后台定时器——面板关掉
            // 就没有探测，也就没有无人观察时的自动重启。
            void engine.heartbeat()
            const profile = profileContextOf(ctx)
            const tools = await probeTools()
            const response: StateResponse = {
              env: {
                profileName: profile?.name ?? null,
                home: dshHomePath(),
                ssh: tools.ssh,
              },
              connections: engine.rows(),
            }
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: state bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: LOCAL_ROWS_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'GET')) return
            const profile = profileContextOf(ctx)
            if (profile === undefined) {
              const response: LocalRowsResponse = {
                skillRows: [],
                mcpRows: [],
                pluginRows: [],
                promptRow: { path: promptFile(dshHomePath()), digest: null },
                available: false,
              }
              writeJson(res, 200, response as unknown as Record<string, unknown>)
              return
            }
            const layers = await readLocalLayers(profile)
            const { pluginRows } = await composeLocalRows(layers)
            // MCP 行来自同一份两层 patch（装载官方行插件的 insert 行）
            const mcpRows = scanMcpRows(layers)
            // skills 根与全局指令文件是 DSH 用户级全局（非 profile 内），清单与 profile 无关
            const skillRows: LocalSkillRow[] = []
            for (const root of skillsRoots()) skillRows.push(...(await scanSkillRows(root)))
            skillRows.sort((left, right) => left.name.localeCompare(right.name))
            const response: LocalRowsResponse = {
              skillRows,
              mcpRows,
              pluginRows,
              promptRow: await scanPrompt(profile.home),
              available: true,
            }
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: local-rows bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SAVE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const body = await readJsonBody(req)
            const response = await engine.save(body as unknown as SaveRequest)
            writeJson(res, 200, response)
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: save bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: DELETE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const id = await connIdOf(req)
            await engine.remove(id)
            writeJson(res, 200, { removed: true })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: delete bridge',
  )

  // 表单里的无状态探针（新增 / 编辑时「测试」按钮）：不保存、不占连接操作位。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: TEST_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const body = await readJsonBody(req)
            const response = await engine.probe(body as unknown as TestRequest)
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: test bridge',
  )

  // ~/.ssh/config 的主机别名清单（表单选择器）：只读展示，连接参数仍由 ssh 解析。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SSH_HOSTS_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'GET')) return
            const response: SshHostsResponse = await readSshConfig()
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: ssh-hosts bridge',
  )

  // 现场补口令（「记住密码」关闭的连接在宿主重启后需要）：只进内存，不写盘。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SECRET_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const body = (await readJsonBody(req)) as unknown as SecretRequest
            if (typeof body.id !== 'string' || body.id.length === 0) throw new HttpError(400, '缺少 id')
            if (typeof body.secret !== 'string') throw new HttpError(400, 'secret 必须是字符串')
            await engine.setSessionSecret(body.id, body.secret)
            writeJson(res, 200, { ok: true })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: secret bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: REMOTE_INVENTORY_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const id = await connIdOf(req)
            const response = await engine.remoteInventory(id)
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: remote-inventory bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: CONNECT_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const id = await connIdOf(req)
            await engine.load()
            engine.connectionOf(id)
            engine.startConnect(id)
            const row = engine.rows().find((candidate) => candidate.id === id)
            writeJson(res, 200, { started: true, state: row?.state ?? null })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: connect bridge',
  )

  // 手动升级远端（running 卡片在「远端可升级」时出现的动作）：与连接同一流程
  // 的重新装配——部署段幂等对齐远端 dsh / 插件到本机现读版本，旧实例在版本判
  // 定处 stop 后重启收敛。缺口令转 409，面板据此弹补录框后继续。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: UPGRADE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const id = await connIdOf(req)
            await engine.load()
            engine.connectionOf(id)
            engine.startUpgradeRemote(id)
            const row = engine.rows().find((candidate) => candidate.id === id)
            writeJson(res, 200, { started: true, state: row?.state ?? null })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: upgrade bridge',
  )

  // 手动重启远端实例（running 卡片常驻动作）：让已同步的插件内容立即生效，
  // 也覆盖排障——stop + 完整 runConnect，与升级同一收尾形态。缺口令转 409，
  // 面板据此弹补录框后继续。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: RESTART_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const id = await connIdOf(req)
            await engine.load()
            engine.connectionOf(id)
            engine.startRestartRemote(id)
            const row = engine.rows().find((candidate) => candidate.id === id)
            writeJson(res, 200, { started: true, state: row?.state ?? null })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: restart bridge',
  )

  // 实例运行身份上报（连接的版本判定用）：两个值都是模块加载时定格的快照——
  // 远端实例进程里此刻磁盘 = 加载的代码；运行时读会被连接的部署段升级污染。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: VERSION_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          if (!guard(req, res, 'GET')) return
          writeJson(res, 200, { dsh: localDshVersion, plugin: localPluginVersion })
        },
      }),
    'dsh-remote: version bridge',
  )

  // ===== 同步域的远端 half 路由 =====
  // 这些路由服务于「远端实例里已部署的本插件」：引擎经实例的 browser-auth 栅栏
  // （启动 token 换 Cookie）调用它们完成同步域的事实读取与写入——本机侧与远端
  // 侧是同一份插件代码（版本随部署段对齐），同步域因此不经 ssh。

  // 同步事实：skills 两根摘要 + 全局指令摘要（远端机器视角；远端实例有自己的
  // profileContext，home 即远端 $DSH_HOME）
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SYNC_FACTS_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const skillRows: Record<'user-dsh' | 'user-agents', { name: string; digest: string | null }[]> = {
              'user-dsh': [],
              'user-agents': [],
            }
            for (const root of skillsRoots()) {
              skillRows[root.key] = (await scanSkillRows(root)).map((row) => ({
                name: row.name,
                digest: row.digest,
              }))
            }
            const prompt = await scanPrompt(profileContextOf(ctx)?.home ?? dshHomePath())
            const response: RemoteFactsResponse = {
              skills: skillRows,
              prompts: { exists: prompt.digest !== null, digest: prompt.digest },
            }
            writeJson(res, 200, response as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: sync-facts route',
  )

  // skills 写入：按勾选技能清自己的目录后整体重写（其余技能与远端独有技能不动）
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SYNC_SKILLS_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const payload = (await readJsonBody(req)) as unknown as SkillSyncPayload
            if (payload.root !== 'user-dsh' && payload.root !== 'user-agents') {
              throw new HttpError(400, 'root 必须是 user-dsh / user-agents')
            }
            if (!Array.isArray(payload.entries)) throw new HttpError(400, 'entries 必须是数组')
            const rootDir = skillsRoots().find((root) => root.key === payload.root)?.path
            if (rootDir === undefined) throw new HttpError(400, '未知技能根')
            for (const entry of payload.entries) {
              if (
                typeof entry?.name !== 'string' ||
                entry.name.length === 0 ||
                entry.name.startsWith('.') ||
                entry.name.includes('/') ||
                entry.name.includes('\\')
              ) {
                throw new HttpError(400, '技能名不合法')
              }
              if (!Array.isArray(entry.files)) throw new HttpError(400, 'files 必须是数组')
              for (const file of entry.files) {
                const segments = typeof file?.path === 'string' ? file.path.split('/') : ['\0']
                if (
                  typeof file?.path !== 'string' ||
                  file.path.length === 0 ||
                  file.path.startsWith('/') ||
                  segments.some((segment) => segment === '..' || segment === '')
                ) {
                  throw new HttpError(400, '技能文件路径不合法（须为技能根内的 POSIX 相对路径）')
                }
                if (typeof file.contentBase64 !== 'string') throw new HttpError(400, '文件内容不合法')
              }
            }
            await mkdir(rootDir, { recursive: true })
            let written = 0
            for (const entry of payload.entries) {
              // 覆盖 = 该技能整体替换：目录与同名单文件都清掉再重写
              await rm(join(rootDir, entry.name), { recursive: true, force: true })
              await rm(`${join(rootDir, entry.name)}.md`, { force: true })
              for (const file of entry.files) {
                const dest = join(rootDir, ...file.path.split('/'))
                await mkdir(dirname(dest), { recursive: true })
                await writeFile(dest, Buffer.from(file.contentBase64, 'base64'))
                written += 1
              }
            }
            writeJson(res, 200, { written })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: sync-skills route',
  )

  // 全局指令写入：原子替换远端 ~/.dsh/AGENTS.md（dsh-agent-instructions 原生加载）
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SYNC_PROMPT_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const body = (await readJsonBody(req)) as unknown as { content?: unknown }
            if (typeof body.content !== 'string') throw new HttpError(400, 'content 必须是字符串')
            const home = profileContextOf(ctx)?.home ?? dshHomePath()
            await mkdir(home, { recursive: true })
            const target = promptFile(home)
            const tmp = `${target}.tmp-dsh-remote`
            await writeFile(tmp, body.content, 'utf8')
            await rename(tmp, target)
            writeJson(res, 200, { written: true })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: sync-prompt route',
  )

  // 插件 payload 上传：tgz 二进制落盘 payload 目录并清同包其他版本（当前文件
  // 保留——package.json 的 file: spec 持续引用它）。清理语义与旧 ssh find 等价：
  // 前缀 `<pkg>-` + 版本段锚定数字。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: PAYLOAD_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const requestUrl = new URL(req.url ?? '/', 'http://localhost')
            const name = requestUrl.searchParams.get('name') ?? ''
            const pkg = requestUrl.searchParams.get('pkg') ?? ''
            if (!/^[A-Za-z0-9._-]+\.tgz$/.test(name)) throw new HttpError(400, 'payload 文件名不合法')
            if (!/^[A-Za-z0-9._-]+$/.test(pkg)) throw new HttpError(400, 'payload 包名前缀不合法')
            const bytes = await readRawBody(req)
            const dir = join(dshHomePath(), 'dsh-remote', 'payload')
            await mkdir(dir, { recursive: true })
            await writeFile(join(dir, name), bytes)
            const prefix = `${pkg}-`
            let removed = 0
            for (const file of await readdir(dir)) {
              if (file === name) continue
              if (file.startsWith(prefix) && /[0-9]/.test(file.charAt(prefix.length) ?? '')) {
                await rm(join(dir, file), { force: true })
                removed += 1
              }
            }
            writeJson(res, 200, { written: true, removed })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: payload route',
  )

  // 实例重启触发：先应答再远端本地 systemctl restart（不经 ssh）——引擎侧
  // triggerRestart 容忍连接重置，runConnect 收尾重新装配并等待就绪。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: RESTART_INSTANCE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          if (!guard(req, res, 'POST')) return
          writeJson(res, 200, { restarting: true })
          const restart = setTimeout(() => {
            const child = spawn('systemctl', ['--user', 'restart', UNIT_NAME], {
              stdio: 'ignore',
              windowsHide: true,
            })
            child.on('error', () => {})
          }, 50)
          restart.unref()
        },
      }),
    'dsh-remote: restart-instance route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SYNC_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!guard(req, res, 'POST')) return
            const body = await readJsonBody(req)
            const request = body as unknown as SyncRequest
            if (
              request.kind !== 'skills' &&
              request.kind !== 'mcp' &&
              request.kind !== 'plugins' &&
              request.kind !== 'prompts'
            ) {
              throw new HttpError(400, 'kind 必须是 skills / mcp / plugins / prompts')
            }
            if (!Array.isArray(request.names) || request.names.some((name) => typeof name !== 'string')) {
              throw new HttpError(400, 'names 必须是字符串数组（勾选清单随请求直传）')
            }
            if (
              request.approveBuilds !== undefined &&
              (!Array.isArray(request.approveBuilds) ||
                request.approveBuilds.some((name) => typeof name !== 'string'))
            ) {
              throw new HttpError(400, 'approveBuilds 必须是字符串数组（待批准的依赖安装脚本包名）')
            }
            await engine.load()
            engine.connectionOf(request.id)
            engine.startSync(
              request.id,
              request.kind,
              request.names,
              request.registryPluginInstall,
              request.approveBuilds,
            )
            const row = engine.rows().find((candidate) => candidate.id === request.id)
            writeJson(res, 200, { started: true, state: row?.state ?? null })
          } catch (error) {
            writeJson(res, statusOf(error), { error: errMsg(error) })
          }
        },
      }),
    'dsh-remote: sync bridge',
  )
}
