/**
 * 连接引擎：fake ssh / 转发 / 扫描依赖上的全链集成——save/test/connect
 * （含部署段：环境装配 / tgz 推送 / 版本对比 / 实例版本判定与重启回环）
 * /三类同步（提交即执行：已一致项勾选即强制重推 / 未勾选不动 / 不删除远端）/互斥/删除。
 */

import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BusyError,
  parseToolProbe,
  RemoteEngine,
  SecretRequiredError,
  type EngineDeps,
  type InstanceVersion,
} from '../../src/engine'
import type { SshResult, SshTarget } from '../../src/ssh'
import { emptyPatchDoc, parsePatchDoc } from '../../src/patchDoc'
import { readStore, writeStore } from '../../src/connections'
import { foldSkillDigest, type LocalPatchLayer } from '../../src/localenv'
import {
  mcpSignature,
  type GatewayAnswer,
  type RegistryPluginInstall,
  type SaveRequest,
  type SkillSyncPayload,
  type SyncKind,
} from '../../src/shared'

interface Recorded {
  target: SshTarget
  command: string
  stdin?: string | Uint8Array
}

const OK: SshResult = { code: 0, stdout: '', stderr: '' }

/** 64 位十六进制摘要（远端管线输出行的哈希段形态）。 */
const hex = (char: string): string => char.repeat(64)

/** 部署段直通脚本：远端已装齐且版本一致（与 makeDeps 缺省版本对齐）——
 *  连接测试不关心装配细节时前置它，让流程直达启动段。九项事实一次探查返回。 */
function deployReady(command: string, dsh?: string): SshResult | undefined {
  if (command.includes('__NODE__')) {
    return { code: 0, stdout: probeOutput(dsh === undefined ? {} : { dsh }), stderr: '' }
  }
  return undefined
}

/** 探查输出装配：十一项标记行（工具链 + 插件登记 + systemd 服务事实 + 网卡地址 + 既有单元端口）。
 *  unitPort：null = 单元里读不到端口（首连 / 旧 `--port 0` 单元），缺省与就绪
 *  行的端口一致（4321），让既有用例不产生 port-drift 步骤。 */
function probeOutput(
  options: {
    dsh?: string
    plugin?: string
    registered?: boolean
    dshBin?: string
    unitPort?: number | null
    /** hostname -I 的原样输出；空串 = 远端没有可绑定地址。 */
    addresses?: string
  } = {},
): string {
  const {
    dsh = '0.1.7-rc.2',
    plugin = '{"name":"@weilence/dsh-remote","version":"0.1.0"}',
    registered = true,
    dshBin = '/usr/local/bin/dsh',
    unitPort = 4321,
    addresses = '192.168.1.5 10.0.0.5',
  } = options
  return (
    `__NODE__v24.22.3\n__NPM__10.8.2\n__PNPM__10.12.0\n__DSH__${dsh}\n` +
    `__PLUGIN__${plugin}\n__REG__${registered ? 1 : 0}\n` +
    `__HOME__/home/u\n__DSHBIN__${dshBin}\n__PATH__/usr/local/bin:/usr/bin:/bin\n` +
    `__ADDRS__${addresses}\n` +
    (unitPort === null ? '' : `__UNITPORT__${unitPort}\n`)
  )
}

/** 就绪轮询命中：launch 行 + 同连接附带的 pid。 */
function launchResult(): SshResult {
  return { code: 0, stdout: 'dsh web: http://127.0.0.1:4321/?token=tok43\n__PID__4242\n', stderr: '' }
}

interface FakeOptions {
  /** 按命令文本返回结果；未命中回 OK。抛异常则原样传播。 */
  respond?: (command: string) => SshResult | Promise<SshResult> | undefined
  profilePatch?: string
  homePatch?: string
  /** profile 层所在目录（registry 包实体定位在层内 node_modules 下）。 */
  layerDir?: string
  /** 层 package.json 的 dependencies（install 形态判定依据）。 */
  profileDeps?: Record<string, string>
  /** 技能扫描结果（name + 内容摘要；同步弹窗「一致」判定的输入）。 */
  skills?: {
    key: 'user-dsh' | 'user-agents'
    path: string
    rows: { name: string; digest: string | null }[]
  }[]
  /** 本机全局指令文件（AGENTS.md）内容；缺省 null（本机没有该文件）。 */
  prompt?: string | null
  tar?: boolean
  /** 本机 dsh 版本（部署对齐目标）；缺省 0.1.7-rc.2。 */
  localDshVersion?: string | null
  /** 本插件版本（部署版本对比目标）；缺省 0.1.0。 */
  localPluginVersion?: string | null
  /** 经隧道问到的实例版本；函数形式按判定次序变化（回环用例），缺省与本机
   *  版本一致（复用直连）。 */
  instanceVersion?: InstanceVersion | ((attempt: number) => InstanceVersion)
  /** 健康检查结果；函数形式按尝试次序变化（自愈回环用例），缺省恒 true。 */
  healthCheck?: (attempt: number) => boolean
  /** 远端官方网关应答（插件同步的安装通道）；缺省一律 applied（安装成功）。 */
  gateway?: (method: string, args: Record<string, unknown>) => GatewayAnswer
  /** 远端流式网关（connectors/watchServers 首帧）应答；函数形式按调用次序变化
   *  （conflict 重试用例），缺省一律不可用帧（MCP 用例自行提供）。 */
  stream?: (attempt: number) => GatewayAnswer
  /** 远端 half 同步路由应答；缺省 200（成功，与旧 pushFile 缺省一致）。 */
  instance?: (
    path: string,
    payload: { json?: unknown; bytes?: Uint8Array },
    accessUrl: string,
  ) => {
    status: number
    json: unknown
    text: string
  }
  /** 实例端口的 TCP 可达性（健康检查失败后的网络/实例分流）；缺省恒可达。 */
  instanceReachable?: (host: string, port: number) => boolean
  /** 引擎时钟（心跳节流与退避的判定依据）；缺省恒定——心跳用例传可推进的假时钟。 */
  now?: () => string
}

function makeDeps(options: FakeOptions = {}) {
  const calls: Recorded[] = []
  const filePushes: { target: SshTarget; localPath: string; remoteDir: string; fileName: string }[] = []
  const packedRoots: string[] = []
  const gatewayCalls: { method: string; args: Record<string, unknown> }[] = []
  const streamCalls: { endpoint: string; args: Record<string, unknown> }[] = []
  const instanceCalls: { path: string; payload: { json?: unknown; bytes?: Uint8Array } }[] = []
  const reachableCalls: { host: string; port: number }[] = []
  let packCount = 0
  let versionAttempt = 0
  let healthAttempt = 0
  // 现读口径可变：模拟「本机已升级、宿主未重启」——升级用例里先连接再换新版本
  let currentDsh = options.localDshVersion === undefined ? '0.1.7-rc.2' : options.localDshVersion
  const deps: EngineDeps = {
    async exec(target, command, execOptions) {
      calls.push({ target, command, stdin: execOptions?.stdin })
      const scripted = options.respond?.(command)
      if (scripted instanceof Promise) return scripted
      return scripted ?? OK
    },
    async instanceVersion() {
      versionAttempt += 1
      const scripted = options.instanceVersion
      if (scripted === undefined) {
        return {
          ok: true as const,
          dsh: options.localDshVersion === undefined ? '0.1.7-rc.2' : options.localDshVersion,
          plugin: options.localPluginVersion === undefined ? '0.1.0' : options.localPluginVersion,
        }
      }
      return typeof scripted === 'function' ? scripted(versionAttempt) : scripted
    },
    instanceReachable: async (host, port) => {
      reachableCalls.push({ host, port })
      return options.instanceReachable === undefined ? true : options.instanceReachable(host, port)
    },
    async healthCheck() {
      healthAttempt += 1
      return options.healthCheck === undefined ? true : options.healthCheck(healthAttempt)
    },
    async instanceRoute(_accessUrl, path, payload) {
      instanceCalls.push({ path, payload })
      if (options.instance !== undefined) return options.instance(path, payload, _accessUrl)
      return { status: 200, json: {}, text: '' }
    },
    async callGateway(_accessUrl, method, args) {
      gatewayCalls.push({ method, args })
      if (options.gateway !== undefined) return options.gateway(method, args)
      return {
        ok: true as const,
        value: { application: 'applied', changed: true, stage: 'enable', target: '' },
      }
    },
    async gatewayStreamFirst(_accessUrl, endpoint, args) {
      streamCalls.push({ endpoint, args })
      if (options.stream !== undefined) return options.stream(streamCalls.length)
      return { ok: false as const, code: 'gateway-stream', message: '测试未提供流应答' }
    },
    async pushFile(target, localPath, remoteDir, fileName) {
      filePushes.push({ target, localPath, remoteDir, fileName })
    },
    readLocalLayers: async () => {
      const docOf = (text: string | undefined) => (text === undefined ? emptyPatchDoc() : parsePatchDoc(text))
      const layers: LocalPatchLayer[] = [
        {
          source: 'profile',
          file: join(options.layerDir ?? '/profile', 'cordis.patch.yml'),
          doc: docOf(options.profilePatch),
          deps: options.profileDeps ?? {},
        },
        {
          source: 'home',
          file: '/home/cordis.patch.yml',
          doc: docOf(options.homePatch),
          deps: {},
        },
      ]
      return layers
    },
    scanSkills: async () => options.skills ?? [],
    collectSkillFiles: async (_root, names) =>
      names.map((name) => ({
        name,
        files: [{ path: `${name}/SKILL.md`, contentBase64: Buffer.from(`${name}:body`).toString('base64') }],
      })),
    readFileBytes: async () => new Uint8Array([1, 2, 3]),
    readPrompt: async () => options.prompt ?? null,
    currentDshVersion: async () => currentDsh,
    localPluginVersion: options.localPluginVersion === undefined ? '0.1.0' : options.localPluginVersion,
    async packPlugin() {
      packCount += 1
      return { path: 'C:/tmp/weilence-dsh-remote-0.1.0.tgz', fileName: 'weilence-dsh-remote-0.1.0.tgz' }
    },
    async packPackage(root) {
      packedRoots.push(root)
      return { path: `C:/tmp/packed.tgz`, fileName: 'packed-1.0.0.tgz' }
    },
    homeDir: '',
    now: options.now ?? (() => '2027-01-01T00:00:00.000Z'),
    delay: async () => {},
  }
  return {
    deps,
    calls,
    gatewayCalls,
    streamCalls,
    instanceCalls,
    filePushes,
    reachableCalls,
    packedRoots: () => packedRoots,
    packCount: () => packCount,
    setCurrentDsh: (version: string | null) => {
      currentDsh = version
    },
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('waitFor 超时')
}

/** 可推进的假时钟：心跳节流 / 退避都按 deps.now() 判定，测试推进它而不是等真实时间。 */
function fakeClock(startMs = Date.parse('2027-01-01T00:00:00.000Z')) {
  let current = startMs
  return {
    advance: (ms: number) => {
      current += ms
    },
    now: () => new Date(current).toISOString(),
  }
}

function saveRequest(overrides: Partial<SaveRequest> = {}): SaveRequest {
  return {
    label: '开发机',
    target: { kind: 'alias', alias: 'dev-box' },
    rememberSecret: false,
    ...overrides,
  }
}

describe('RemoteEngine', () => {
  let home: string
  let engine: RemoteEngine
  let fake: ReturnType<typeof makeDeps>

  function makeEngine(options: FakeOptions = {}): RemoteEngine {
    fake = makeDeps(options)
    fake.deps.homeDir = home
    engine = new RemoteEngine(fake.deps)
    return engine
  }

  /** 插件同步用例的公共前置：连接到 running（官方网关挂在远端实例进程上，
   *  GUI 的同步入口本就引导先连接），随后触发插件同步并等待操作收尾。
   *  连接阶段的命令记录在进同步前清空，用例只面对同步段的输出。 */
  async function syncPlugins(
    names: readonly string[],
    options: FakeOptions = {},
    registryInstall?: RegistryPluginInstall,
    approveBuilds?: readonly string[],
  ): Promise<void> {
    makeEngine({
      ...options,
      respond: (command) => {
        const scripted = options.respond?.(command)
        if (scripted !== undefined) return scripted
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    fake.calls.length = 0
    fake.gatewayCalls.length = 0
    engine.startSync('dev-box', 'plugins', [...names], registryInstall, approveBuilds)
    await waitFor(() => engine.stateOf('dev-box').op === null)
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-remote-engine-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('save → rows：id 派生与状态快照', async () => {
    makeEngine()
    const { id } = await engine.save(saveRequest())
    expect(id).toBe('dev-box')
    const rows = engine.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'dev-box',
      target: { kind: 'alias', alias: 'dev-box' },
      secretState: 'none',
      state: { phase: 'idle', op: null },
    })
  })

  it('probe：无状态探针解析三段版本（不占连接操作位、不改阶段）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('node -v && npm -v')) {
          return {
            code: 0,
            stdout: 'v22.19.0\n10.8.2\n0.1.7-rc.2\n__ADDRS__192.168.1.5 10.0.0.5\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    const result = await engine.probe({ target: { kind: 'alias', alias: 'dev-box' } })
    expect(result.ok).toBe(true)
    expect(result).toMatchObject({
      nodeVersion: 'v22.19.0',
      npmVersion: '10.8.2',
      dshVersion: '0.1.7-rc.2',
      bindAddresses: ['192.168.1.5', '10.0.0.5'],
    })
    expect(engine.stateOf('dev-box').phase).toBe('idle')
    // 未保存的目标同样能测（表单新建路径）
    expect((await engine.probe({ target: { kind: 'alias', alias: 'not-saved' } })).ok).toBe(true)
  })

  it('会话口令：不记住时只驻内存（不落盘），重启后需要现场补录', async () => {
    const target = {
      kind: 'direct',
      host: '10.0.0.5',
      port: null,
      user: null,
      auth: 'password',
      identityFile: null,
    } as const
    makeEngine({
      respond: (command) =>
        command.includes('node -v && npm -v')
          ? { code: 0, stdout: 'v22.19.0\n10.8.2\n0.1.7-rc.2\n', stderr: '' }
          : undefined,
    })
    const { id } = await engine.save(saveRequest({ target, secret: 'pw', rememberSecret: false }))
    expect(id).toBe('10-0-0-5')
    expect(engine.rows()[0].secretState).toBe('session')
    const persisted = await readStore(home)
    expect(persisted.connections[0]?.secret).toBeNull()

    // 表单没带口令：靠连接里的会话口令
    await expect(engine.probe({ target })).rejects.toThrow(SecretRequiredError)
    await expect(engine.probe({ id, target })).resolves.toMatchObject({ ok: true })

    // 模拟宿主重启：同一 home 新引擎，内存口令丢失
    const restarted = makeEngine()
    await restarted.load()
    expect(restarted.rows()[0]?.secretState).toBe('none')
    expect(() => restarted.startConnect(id)).toThrow(SecretRequiredError)
    await restarted.setSessionSecret(id, 'pw')
    expect(restarted.rows()[0]?.secretState).toBe('session')
    await expect(restarted.probe({ id, target })).resolves.toMatchObject({ ok: true })
  })

  it('记住口令：写入连接库 0600 文件，重启后仍可用', async () => {
    const target = {
      kind: 'direct',
      host: '10.0.0.5',
      port: 2222,
      user: 'root',
      auth: 'password',
      identityFile: null,
    } as const
    makeEngine()
    const { id } = await engine.save(saveRequest({ target, secret: 'pw', rememberSecret: true }))
    expect(engine.rows()[0]?.secretState).toBe('saved')
    const persisted = await readStore(home)
    expect(persisted.connections[0]?.secret).toBe('pw')

    const restarted = makeEngine()
    await restarted.load()
    expect(restarted.rows()[0]?.secretState).toBe('saved')
    // 重启后仍可用：probe 经 id 取到已落盘的口令
    await expect(restarted.probe({ id, target })).resolves.toMatchObject({ ok: true })
  })

  it('connect 部署段：未装 → 打包推送 tgz 并安装（web profile），verify 读回版本', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          // 插件未装：PLUGIN 空、REG 0
          return { code: 0, stdout: probeOutput({ plugin: '', registered: false }), stderr: '' }
        }
        if (command.includes('dsh plugin --profile') && command.includes(' add ')) {
          // add 同条连接附带 verify 读回：装上了 0.1.0
          return {
            code: 0,
            stdout: '__VERIFY__{"name":"@weilence/dsh-remote","version":"0.1.0"}\n',
            stderr: '',
          }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const state = engine.stateOf('dev-box')
    expect(state.running).not.toBeNull()
    expect(state.error).toBeNull()
    const commands = fake.calls.map((call) => call.command)
    expect(
      commands.some(
        (command) =>
          command.includes('dsh plugin --profile') &&
          command.includes(' add ') &&
          command.includes('__VERIFY__'),
      ),
    ).toBe(true)
    expect(fake.packCount()).toBe(1)
    expect(fake.filePushes).toEqual([
      {
        target: { target: { kind: 'alias', alias: 'dev-box' }, secret: null },
        localPath: 'C:/tmp/weilence-dsh-remote-0.1.0.tgz',
        remoteDir: '~/.dsh/dsh-remote/payload',
        fileName: 'weilence-dsh-remote-0.1.0.tgz',
      },
    ])
    expect(commands.some((command) => command.includes('npm install -g'))).toBe(false)
  })

  it('connect 部署段：远端已装同版本且 profile 已登记 → 跳过打包与安装', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(fake.packCount()).toBe(0)
    expect(fake.filePushes).toEqual([])
    expect(fake.calls.some((call) => call.command.includes('dsh plugin '))).toBe(false)
    expect(engine.stateOf('dev-box').op).toBeNull()
  })

  it('connect 部署段：add 成功但读不回版本 → error（假阳性防线）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          // 插件未装：PLUGIN 空、REG 0
          return {
            code: 0,
            stdout:
              '__NODE__v24.22.3\n__NPM__10.8.2\n__PNPM__10.12.0\n__DSH__0.1.7-rc.2\n__PLUGIN__\n__REG__0\n',
            stderr: '',
          }
        }
        // add 成功但同条连接读不回（VERIFY 空）
        if (command.includes('dsh plugin --profile') && command.includes(' add ')) return OK
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.error).toMatchObject({ kind: 'remote-cmd-failed' })
    expect(state.error?.message).toContain('读不回')
  })

  it('connect 部署段：远端 dsh 版本与本机不一致 → npm 装对齐版本', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return { code: 0, stdout: probeOutput({ dsh: '0.1.0' }), stderr: '' }
        }
        if (command.startsWith('npm install -g')) {
          return { code: 0, stdout: '__DSHBIN__/usr/local/bin/dsh\n__DSHV__0.1.7-rc.2\n', stderr: '' }
        }
        if (command.includes('dsh plugin --profile') && command.includes(' add ')) {
          return {
            code: 0,
            stdout: '__VERIFY__{"name":"@weilence/dsh-remote","version":"0.1.0"}\n',
            stderr: '',
          }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(
      fake.calls.some(
        (call) =>
          call.command ===
          'npm install -g \'@deepseek-ai/dsh@0.1.7-rc.2\' && echo __DSHBIN__"$(command -v dsh 2>/dev/null)" && echo __DSHV__"$(dsh -V 2>&1)"',
      ),
    ).toBe(true)
  })

  it('connect 部署段：远端 dsh 由 pnpm 全局安装 → pnpm add -g 升级并读回 dsh -V', async () => {
    const pnpmBin = '/home/u/.local/share/pnpm/bin'
    const pnpmDsh = `${pnpmBin}/dsh`
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout: `${probeOutput({ dsh: '0.1.7-rc.1', dshBin: pnpmDsh })}__PNPMBIN__${pnpmBin}\n`,
            stderr: '',
          }
        }
        if (command.includes("pnpm add -g '@deepseek-ai/dsh@0.1.7-rc.2'")) {
          return { code: 0, stdout: `__DSHBIN__${pnpmDsh}\n__DSHV__0.1.7-rc.2\n`, stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(
      fake.calls.some((call) => call.command.startsWith("pnpm add -g '@deepseek-ai/dsh@0.1.7-rc.2'")),
    ).toBe(true)
    expect(fake.calls.some((call) => call.command.includes('npm install -g'))).toBe(false)
    expect(engine.stateOf('dev-box').running?.machine.dsh).toBe('0.1.7-rc.2')
  })

  it('connect 部署段：安装命令成功但 dsh -V 仍是旧版本 → 显式报错、不进入启动段', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return { code: 0, stdout: probeOutput({ dsh: '0.1.0' }), stderr: '' }
        }
        if (command.startsWith('npm install -g')) {
          return { code: 0, stdout: '__DSHBIN__/usr/local/bin/dsh\n__DSHV__0.1.0\n', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error' && engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.error).toMatchObject({ kind: 'remote-cmd-failed' })
    expect(state.error?.message).toContain('dsh -V 仍为 0.1.0')
    expect(state.error?.message).toContain('/usr/local/bin/dsh')
    expect(state.error?.message).toContain('PATH 上可能有另一份 dsh 安装')
    expect(fake.calls.some((call) => call.command.includes("grep -m1 '^dsh web: http'"))).toBe(false)
  })

  it('connect 部署段：远端原本未装 dsh → 安装后用读回的 dsh 路径生成单元', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout: probeOutput({ dsh: 'bash: line 1: dsh: command not found', dshBin: '' }),
            stderr: '',
          }
        }
        if (command.startsWith('npm install -g')) {
          return { code: 0, stdout: '__DSHBIN__/usr/local/bin/dsh\n__DSHV__0.1.7-rc.2\n', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const unit = fake.calls.find((call) => typeof call.stdin === 'string' && call.stdin.includes('[Unit]'))
    expect(unit?.stdin).toContain('ExecStart="/usr/local/bin/dsh" --profile web')
  })

  it('connect 部署段：本机版本探测失败（null）→ 直接失败，不回退安装 latest', async () => {
    makeEngine({
      localDshVersion: null,
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout:
              '__NODE__v24.22.3\n__NPM__10.8.2\n__PNPM__10.12.0\n__DSH__0.1.7-rc.2\n__PLUGIN__\n__REG__0\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.error?.message).toContain('探测失败')
    // 不得出现任何 npm install（不回退安装 latest）
    expect(fake.calls.some((call) => call.command.includes('npm install -g'))).toBe(false)
  })

  it('connect 部署段：远端缺 node → error 阶段（remote-cmd-failed）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout:
              '__NODE__bash: node: command not found\n__NPM__10.8.2\n__PNPM__10.12.0\n__DSH__\n__PLUGIN__\n__REG__0\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.error).toMatchObject({ kind: 'remote-cmd-failed' })
    expect(state.error?.message).toContain('Node')
  })

  it('connect 部署段：远端 Node 低于部署下限 → error 并给出升级指引', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          // v22.19.0 是旧门槛的放行值：现在探查即判不可用
          return {
            code: 0,
            stdout:
              '__NODE__v22.19.0\n__NPM__10.8.2\n__PNPM__10.12.0\n__DSH__0.1.7-rc.2\n__PLUGIN__\n__REG__0\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.error).toMatchObject({ kind: 'remote-cmd-failed' })
    expect(state.error?.message).toContain('v22.19.0 低于部署要求 24.22.3+')
    // 版本不足不进入装配：不发生任何 npm install（dsh 对齐也不开始）
    expect(fake.calls.some((call) => call.command.includes('npm install -g'))).toBe(false)
  })

  it('探查解析：Node 24.22.3 恰好达到部署下限（放行）', () => {
    expect(parseToolProbe('__NODE__v24.22.3\n__NPM__10.8.2\n__PNPM__10.12.0\n').node).toBe('v24.22.3')
  })

  it('探查解析：Node 26.13.1+ 通过部署下限校验（放行）', () => {
    expect(parseToolProbe('__NODE__v26.13.1\n__NPM__10.8.2\n__PNPM__10.12.0\n').node).toBe('v26.13.1')
  })

  it('connect 部署段：远端缺 pnpm → error 并指路手动安装（不做 corepack 自动启用）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout:
              '__NODE__v24.22.3\n__NPM__10.8.2\n__PNPM__bash: pnpm: command not found\n__DSH__\n__PLUGIN__\n__REG__0\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.error).toMatchObject({ kind: 'remote-cmd-failed' })
    expect(state.error?.message).toContain('npm install -g pnpm')
    // 不尝试 corepack，也不推进到 dsh 安装
    expect(fake.calls.some((call) => call.command.includes('corepack'))).toBe(false)
    expect(fake.calls.some((call) => call.command.includes('npm install -g'))).toBe(false)
  })

  /** 本机 MCP 行的两层 patch 夹具：demo / samesrv / hand 三行可同步行。 */
  const MCP_PATCH = [
    '- insert:',
    '    - id: mcp-server-demo',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: demo',
    '        transport: stdio',
    '        command: node',
    '        args: [server.js]',
    '- insert:',
    '    - id: mcp-server-samesrv',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: samesrv',
    '        transport: stdio',
    '        command: npx',
    '- insert:',
    '    - id: mcp-server-hand',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: hand',
    '        transport: stdio',
    '        command: new-cmd',
  ].join('\n')

  /** 远端 watchServers 首帧的行清单：demo 配置不同、samesrv 已一致、remote-only 远端独有。 */
  const remoteServers = (): unknown[] => [
    {
      id: 'mcp-server-demo',
      name: 'demo',
      raw: { serverName: 'demo', transport: 'stdio', command: 'npx' },
      state: 'on',
      inherited: false,
    },
    {
      id: 'mcp-server-samesrv',
      name: 'samesrv',
      raw: { serverName: 'samesrv', transport: 'stdio', command: 'npx' },
      state: 'on',
      inherited: false,
    },
    {
      id: 'mcp-server-remote-only',
      name: 'remote-only',
      raw: { serverName: 'remote-only', transport: 'stdio', command: 'keep-cmd' },
      state: 'on',
      inherited: false,
    },
  ]

  const frameOf = (servers: unknown[], revision = 'rev-1'): unknown => ({
    available: true,
    revision,
    servers,
  })

  const streamOf =
    (servers: unknown[]): FakeOptions['stream'] =>
    () => ({
      ok: true as const,
      value: frameOf(servers),
    })

  /** 同步用例的公共前置：连接到 running（同步域的事实与写入都挂在远端实例
   *  进程上，GUI 的同步入口本就引导先连接），触发同步并等待收尾；连接阶段的
   *  命令与网关记录在进同步前清空，用例只面对同步段。 */
  async function syncConnected(
    kind: SyncKind,
    names: readonly string[],
    options: FakeOptions = {},
    registryInstall?: RegistryPluginInstall,
    approveBuilds?: readonly string[],
  ): Promise<void> {
    makeEngine({
      ...options,
      respond: (command) => {
        const scripted = options.respond?.(command)
        if (scripted !== undefined) return scripted
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    fake.calls.length = 0
    fake.gatewayCalls.length = 0
    fake.streamCalls.length = 0
    fake.instanceCalls.length = 0
    engine.startSync('dev-box', kind, [...names], registryInstall, approveBuilds)
    await waitFor(() => engine.stateOf('dev-box').op === null)
  }

  /** MCP 同步用例的公共前置（连接后触发 MCP 同步并等待收尾）。 */
  async function syncMcp(names: readonly string[], options: FakeOptions = {}): Promise<void> {
    return syncConnected('mcp', names, options)
  }

  it('connect：部署段直通 → start → poll token → access → health → running（连接路径零同步）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      skills: [
        {
          key: 'user-dsh',
          path: 'C:/skills',
          rows: [
            { name: 'alpha', digest: 'a' },
            { name: 'beta', digest: 'b' },
          ],
        },
      ],
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const state = engine.stateOf('dev-box')
    expect(state.running).toMatchObject({
      accessUrl: 'http://192.168.1.5:4321/?token=tok43',
      bindAddress: '192.168.1.5',
      accessHost: null,
      port: 4321,
      pid: 4242,
      // 机器事实来自部署段探查（与表单「测试」同一组查询），实例身份由版本判定种下
      machine: { node: 'v24.22.3', npm: '10.8.2', dsh: '0.1.7-rc.2' },
      instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
      health: null,
    })
    // 连接路径零同步动作：skills 只在手动「同步 skills」时推送
    expect(fake.instanceCalls).toEqual([])
    expect(state.lastSync.skills).toBeNull()
  })

  it('connect：健康检查不过且 TCP 不可达 → instance-unreachable（防火墙指引，不重启实例）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      healthCheck: () => false,
      instanceReachable: () => false,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error' && engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.error?.kind).toBe('instance-unreachable')
    expect(state.error?.message).toContain('防火墙')
    // 网络问题重启无益：没有任何 stop 动作；可达性探测按绑定地址 + 实际端口
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
    expect(fake.reachableCalls).toEqual([{ host: '192.168.1.5', port: 4321 }])
  })

  it('connect：TCP 可达而 HTTP 不应答 → 复用实例走一轮自愈收敛，再失败显式报错', async () => {
    let startCount = 0
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          startCount += 1
          return startCount === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      healthCheck: () => false,
      instanceReachable: () => true,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error' && engine.stateOf('dev-box').op === null)
    // 端口通但 HTTP 不应答 = 实例侧问题：收敛一轮回环后按原样报错（不无限回环）
    expect(engine.stateOf('dev-box').error?.kind).toBe('unreachable')
    expect(fake.calls.filter((call) => call.command.includes('systemctl --user stop'))).toHaveLength(1)
  })

  it('connect：连接声明的绑定地址覆写探测值（--host / --trusted-host 写进单元）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest({ access: { bindAddress: '10.0.0.5', accessHost: 'dev.example.com' } }))
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const launchCall = fake.calls.find((call) =>
      call.command.includes('cat > ~/.config/systemd/user/dsh-web.service.tmp-dsh-remote'),
    )
    expect(launchCall?.stdin).toContain('--host 10.0.0.5 --port 4321 --trusted-host dev.example.com')
    expect(engine.stateOf('dev-box').running).toMatchObject({
      bindAddress: '10.0.0.5',
      accessHost: 'dev.example.com',
      accessUrl: 'http://dev.example.com:4321/?token=tok43',
    })
  })

  it('connect：远端没有可绑定地址且无覆写 → 显式报错（直连模型要求具体地址）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return { code: 0, stdout: probeOutput({ addresses: '' }), stderr: '' }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error' && engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').error?.kind).toBe('remote-cmd-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('可绑定的网卡地址')
  })

  it('运行中同步失败只报告操作错误，不丢运行态', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      prompt: null,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )

    engine.startSync('dev-box', 'prompts', ['AGENTS.md'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box')).toMatchObject({
      phase: 'running',
      running: { port: 4321 },
      error: { message: expect.stringContaining('本机没有全局指令') },
    })
  })

  it('connect：远端实例仍存活且版本一致时复用（不叠加新实例，单元未变更不 restart）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) return { code: 0, stdout: 'reuse:4242\n', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running).toMatchObject({ pid: 4242, port: 4321 })
    // 复用直连：不杀实例（无 stop 命令）、只建一次转发
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
  })

  it('connect：启动段写入 systemd 用户单元（stdin 携带单元内容，原料来自探查）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) return { code: 0, stdout: '', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const launchCall = fake.calls.find((call) => call.command.includes('is-active'))
    expect(launchCall?.command).toContain('cat > ~/.config/systemd/user/dsh-web.service.tmp-dsh-remote')
    // 单元内容经 stdin：ExecStart 用探查到的 dsh 绝对路径，日志走 append（就绪行解析不变）
    expect(launchCall?.stdin).toContain('[Unit]')
    expect(launchCall?.stdin).toContain('Type=exec')
    expect(launchCall?.stdin).toContain('Environment="PATH=/usr/local/bin:/usr/bin:/bin"')
    expect(launchCall?.stdin).toContain(
      'ExecStart="/usr/local/bin/dsh" --profile web --no-open --host 192.168.1.5 --port 4321',
    )
    expect(launchCall?.stdin).toContain(`ExecStartPre=/bin/sh -c ': > "/home/u/.dsh/dsh-remote/web.log"'`)
    expect(launchCall?.stdin).toContain('StandardOutput=append:/home/u/.dsh/dsh-remote/web.log')
    expect(launchCall?.stdin).toContain('Restart=on-failure')
    // 单元名、描述与日志路径都不含连接 id：同一台机器换别名连复用同一单元，
    // 内容不变 → cmp 命中 → 不重写、不 restart
    expect(launchCall?.stdin).not.toContain('dev-box')
    expect(launchCall?.command).toContain('systemctl --user restart dsh-web.service')
    // enable-linger 是开机自启的前提，每次连接幂等开启并验证
    expect(launchCall?.command).toContain('loginctl enable-linger')
  })

  it('connect：远端没有 systemctl → 显式报错，不回退 nohup', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) return { code: 0, stdout: '__NOSYSTEMD__\n', stderr: '' }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.error?.kind).toBe('remote-cmd-failed')
    expect(state.error?.message).toContain('systemd 用户服务托管')
    expect(state.error?.message).toContain('systemd ≥ 240')
    // 不发生任何启动尝试与转发
    expect(fake.calls.some((call) => call.command.includes("grep -m1 '^dsh web: http'"))).toBe(false)
  })

  it('connect：enable-linger 失败 → 显式报错并带远端原因', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          return { code: 0, stdout: '__LINGERFAIL__Not allowed\n', stderr: '' }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.error?.message).toContain('enable-linger')
    expect(state.error?.message).toContain('Not allowed')
  })

  it('connect：用户总线不可达 → 显式报错', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          return { code: 0, stdout: '__NOBUS__Failed to connect to bus\n', stderr: '' }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    expect(engine.stateOf('dev-box').error?.message).toContain('用户总线')
  })

  it('connect：systemd 启动单元失败 → 显式报错并指路 journal 与日志', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          return {
            code: 1,
            stdout: '__STARTFAIL__Job for dsh-web.service failed\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.error?.message).toContain('systemd 启动远端实例失败')
    expect(state.error?.message).toContain('journalctl --user -u dsh-web.service')
  })

  it('connect：远端服务事实探测不全（无 HOME）→ 部署段显式失败', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__')) {
          return {
            code: 0,
            stdout: probeOutput().replace('__HOME__/home/u\n', '__HOME__\n'),
            stderr: '',
          }
        }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.error?.kind).toBe('remote-cmd-failed')
    expect(state.error?.message).toContain('无法生成 systemd 用户单元')
  })

  it('connect：token 行迟迟不出现 → timeout 错误并附日志尾部', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return OK
        if (command.includes('tail -n 20')) return { code: 0, stdout: 'boom\nboom\n', stderr: '' }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.error?.kind).toBe('timeout')
    expect(state.error?.message).toContain('boom')
  })

  it('connect：复用实例自报版本落后 → 杀旧重启收敛（一轮回环）', async () => {
    // 场景：本机 dsh 已升级，部署段把磁盘升到新版本，但活实例进程还是旧代码
    // ——实例经 /version 自报旧版本，不匹配 → systemctl stop 杀旧（cgroup 整组
    // 收进程 + 日志截断）→ 新启动加载新磁盘 → 二轮判定通过。
    let startCount = 0
    makeEngine({
      localDshVersion: '0.2.0',
      respond: (command) => {
        const ready = deployReady(command, '0.2.0')
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          startCount += 1
          return startCount === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      instanceVersion: (attempt) =>
        attempt === 1
          ? { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }
          : { ok: true, dsh: '0.2.0', plugin: '0.1.0' },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running).toMatchObject({ pid: 4242 })
    const stop = fake.calls.find((call) => call.command.includes('systemctl --user stop'))
    expect(stop?.command).toContain(': >')
    // 真实 bash 语法校验全部远端命令：join(' ') 拼接缺分号只在真 shell 暴露
    // （实际发生过 stopInstance 的 fi 后缺分号 → bash -c 整条拒绝执行，mock
    //  全绿——单元测试不解析 shell，语法防线只能靠 bash -n）
    if (process.platform !== 'win32') {
      for (const call of fake.calls) {
        const check = spawnSync('bash', ['-n', '-c', call.command])
        expect(check.status, call.command.slice(0, 80)).toBe(0)
      }
    }
  })

  it('connect：实例未带版本接口（旧插件 404）→ 视为不匹配重启一轮', async () => {
    let startCount = 0
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          startCount += 1
          return startCount === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      instanceVersion: (attempt) =>
        attempt === 1 ? { ok: false, http: 404 } : { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(true)
  })

  it('connect：版本接口非 404 失败（如认证 401）→ 显式报错，不盲目重启', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) return { code: 0, stdout: 'reuse:4242\n', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      instanceVersion: { ok: false, http: 401 },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    expect(engine.stateOf('dev-box').error?.message).toContain('无法确认远端实例版本')
    expect(engine.stateOf('dev-box').error?.message).toContain('401')
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
  })

  it('connect：重启后版本仍不匹配 → 报错终止，不无限回环', async () => {
    let startCount = 0
    makeEngine({
      localDshVersion: '0.2.0',
      respond: (command) => {
        const ready = deployReady(command, '0.2.0')
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          startCount += 1
          return startCount === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      instanceVersion: () => ({ ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }),
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    expect(engine.stateOf('dev-box').error?.message).toContain('重启后版本仍不匹配')
    // 只杀过一次（二轮判定失败即终止）
    expect(fake.calls.filter((call) => call.command.includes('systemctl --user stop'))).toHaveLength(1)
  })

  it('connect：复用实例健康检查不过 → 视为实例病了，重启自愈一轮', async () => {
    let startCount = 0
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('is-active')) {
          startCount += 1
          return startCount === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      // 第一轮 8 次健康检查全不过（旧就绪行还在、实例不应答），第二轮通过
      healthCheck: (attempt) => attempt > 8,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(true)
    // 病实例的转发被丢弃后重建（两次 kill：丢弃 + fail 无关……此处只验证成功）
    expect(engine.stateOf('dev-box').running).toMatchObject({ port: 4321 })
  })

  it('connect：单元里没有端口（首连 / 旧 --port 0 单元）→ 远端探测空闲端口写进单元', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__'))
          return { code: 0, stdout: probeOutput({ unitPort: null }), stderr: '' }
        if (command.includes('node -e ') && command.includes('__PORT__'))
          return { code: 0, stdout: '__PORT__3081\n', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const launchCall = fake.calls.find((call) =>
      call.command.includes('cat > ~/.config/systemd/user/dsh-web.service.tmp-dsh-remote'),
    )
    expect(launchCall?.stdin).toContain('--profile web --no-open --host 192.168.1.5 --port 3081')
    expect(engine.stateOf('dev-box').running).toMatchObject({ port: 4321 })
  })

  it('connect：端口探测无有效输出 → 显式失败（不静默回退随机端口）', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__'))
          return { code: 0, stdout: probeOutput({ unitPort: null }), stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    expect(engine.stateOf('dev-box').error?.message).toContain('无法确定实例监听端口')
  })

  it('connect：单元端口与实例实际监听不一致 → 访问地址以实际端口为准并记 port-drift', async () => {
    makeEngine({
      respond: (command) => {
        if (command.includes('__NODE__'))
          return { code: 0, stdout: probeOutput({ unitPort: 3080 }), stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const state = engine.stateOf('dev-box')
    expect(state.running?.port).toBe(4321)
    expect(state.progress?.steps.some((step) => step.step === 'port-drift')).toBe(true)
  })

  it('connect：就绪信号迟迟不出现且日志含 EADDRINUSE → 错误指明端口冲突与出路', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return { code: 1, stdout: '', stderr: '' }
        if (command.includes('tail -n 20'))
          return { code: 0, stdout: 'Error: listen EADDRINUSE :::4321\n', stderr: '' }
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const error = engine.stateOf('dev-box').error
    expect(error?.message).toContain('EADDRINUSE')
    expect(error?.message).toContain('4321')
    expect(error?.message).toContain('dsh-web.service')
  })

  // ───────────────────────── 存活心跳（面板轮询驱动，不建新 ssh） ─────────────────────────

  it('heartbeat：探测健康 → 状态不变、不额外建连', async () => {
    const clock = fakeClock()
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const callsBefore = fake.calls.length
    await engine.heartbeat()
    expect(fake.calls.length).toBe(callsBefore)
    clock.advance(10_000)
    await engine.heartbeat()
    expect(fake.calls.length).toBe(callsBefore)
    expect(engine.stateOf('dev-box').running?.health).toBeNull()
  })

  it('heartbeat：每拍顺路问实例自报身份，行上版本实时刷新', async () => {
    const clock = fakeClock()
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
      // 连接时的版本判定（attempt 1）与本机一致；心跳的那次（attempt 2）报出
      // 升级后的身份——只刷新展示，不触发任何动作
      instanceVersion: (attempt) =>
        attempt === 1
          ? { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }
          : { ok: true, dsh: '0.2.0', plugin: '0.2.0' },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running?.instance).toEqual({
      dsh: '0.1.7-rc.2',
      plugin: '0.1.0',
    })
    clock.advance(10_000)
    await engine.heartbeat()
    expect(engine.stateOf('dev-box').running?.instance).toEqual({ dsh: '0.2.0', plugin: '0.2.0' })
    expect(engine.stateOf('dev-box').running?.health).toBeNull()
    expect(engine.stateOf('dev-box').phase).toBe('running')
  })

  it('heartbeat：启动 token 被拒（/version 401）→ 复用连接流程重读当前 token 并更新访问地址', async () => {
    const clock = fakeClock()
    let token = 'tok43'
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'"))
          return {
            code: 0,
            stdout: `dsh web: http://127.0.0.1:4321/?token=${token}\n__PID__4242\n`,
            stderr: '',
          }
        return undefined
      },
      now: clock.now,
      instanceVersion: (attempt) => {
        if (attempt === 2) {
          // 心跳这一拍：远端实例进程已重启，旧 token 被拒；连接流程随后读到新 token
          token = 'tok44'
          return {
            ok: false,
            http: 401,
            error: '远端启动 token 换取 Cookie 失败（HTTP 401）',
          }
        }
        return { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running?.accessUrl).toContain('token=tok43')
    clock.advance(10_000)
    await engine.heartbeat()
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.op).toBeNull()
    expect(state.running?.accessUrl).toContain('token=tok44')
    expect(state.running?.health).toBeNull()
    expect(state.progress?.kind).toBe('recover')
    expect(fake.calls.filter((call) => call.command.includes('__NODE__')).length).toBe(2)
  })

  it('heartbeat：10s 节流 + 连续 2 次失败不核实（判死阈值是 3 次）', async () => {
    const clock = fakeClock()
    let up = true
    let probes = 0
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
      healthCheck: () => {
        if (up) return true
        probes += 1
        return false
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    up = false
    await engine.heartbeat()
    expect(probes).toBe(0)
    clock.advance(10_000)
    await engine.heartbeat()
    expect(probes).toBe(1)
    await engine.heartbeat()
    expect(probes).toBe(1)
    clock.advance(10_000)
    await engine.heartbeat()
    expect(probes).toBe(2)
    // 两次失败只是计数，没有核实命令、没有改状态
    expect(engine.stateOf('dev-box').running?.health).toBeNull()
    expect(fake.calls.some((call) => call.command.includes('__ACTIVE__'))).toBe(false)
  })

  it('heartbeat：3 次失败 + systemd active → 无响应（保留 running，退避 60s）', async () => {
    const clock = fakeClock()
    let up = true
    let probes = 0
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        if (command.includes('__ACTIVE__')) {
          return {
            code: 0,
            stdout:
              '__ACTIVE__active\n__SUB__running\n__RESTARTS__2\n__LOG__dsh web: http://127.0.0.1:4321/?token=tok43|FATAL|',
            stderr: '',
          }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
      healthCheck: () => {
        if (up) return true
        probes += 1
        return false
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    up = false
    for (let i = 0; i < 3; i += 1) {
      clock.advance(10_000)
      await engine.heartbeat()
    }
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.running).not.toBeNull()
    expect(state.running?.health).toMatchObject({ state: 'unresponsive' })
    expect(state.running?.health?.detail).toContain('systemd：active/running')
    expect(state.running?.health?.detail).toContain('FATAL')
    const activeCalls = () => fake.calls.filter((call) => call.command.includes('__ACTIVE__')).length
    expect(activeCalls()).toBe(1)
    // 退避窗口（60s）内继续心跳不探测、不重复核实
    clock.advance(10_000)
    await engine.heartbeat()
    expect(activeCalls()).toBe(1)
    // 窗口过后恢复探测（失败重新从 1 计数，不足 3 次不再核实）
    clock.advance(60_000)
    await engine.heartbeat()
    expect(probes).toBe(4)
    expect(activeCalls()).toBe(1)
  })

  it('heartbeat：systemd activating → 实例重启中（短退避，不重启）', async () => {
    const clock = fakeClock()
    let up = true
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('__ACTIVE__'))
          return {
            code: 0,
            stdout: '__ACTIVE__activating\n__SUB__auto-restart\n__RESTARTS__1\n__LOG__|',
            stderr: '',
          }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
      healthCheck: () => up,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    up = false
    const restartsBefore = fake.calls.filter((call) =>
      call.command.includes('systemctl --user restart'),
    ).length
    for (let i = 0; i < 3; i += 1) {
      clock.advance(10_000)
      await engine.heartbeat()
    }
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.running?.health).toMatchObject({ state: 'restarting' })
    expect(fake.calls.filter((call) => call.command.includes('systemctl --user restart')).length).toBe(
      restartsBefore,
    )
  })

  it('heartbeat：systemd inactive → 自动收敛走完整连接流程，成功回 running（op 为 recover）', async () => {
    const clock = fakeClock()
    let alive = true
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('__ACTIVE__'))
          return { code: 0, stdout: '__ACTIVE__inactive\n__SUB__dead\n__RESTARTS__0\n__LOG__|', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) {
          alive = true
          return launchResult()
        }
        return undefined
      },
      now: clock.now,
      healthCheck: () => alive,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(fake.calls.filter((call) => call.command.includes('__NODE__')).length).toBe(1)
    alive = false
    for (let i = 0; i < 3; i += 1) {
      clock.advance(10_000)
      await engine.heartbeat()
    }
    // 收敛 = 重跑连接流程（部署段探查再来一遍），不是盲目 systemctl start
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.op).toBeNull()
    expect(state.progress?.kind).toBe('recover')
    expect(state.running).not.toBeNull()
    expect(state.running?.health).toBeNull()
    expect(fake.calls.filter((call) => call.command.includes('__NODE__')).length).toBe(2)
  })

  it('heartbeat：自动恢复失败 → error（progress.kind = recover，面板按「自动恢复失败」取词）', async () => {
    const clock = fakeClock()
    let alive = true
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('__ACTIVE__'))
          return { code: 0, stdout: '__ACTIVE__failed\n__SUB__dead\n__RESTARTS__5\n__LOG__|', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      now: clock.now,
      healthCheck: () => alive,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    alive = false
    for (let i = 0; i < 3; i += 1) {
      clock.advance(10_000)
      await engine.heartbeat()
    }
    await waitFor(() => engine.stateOf('dev-box').phase === 'error')
    const state = engine.stateOf('dev-box')
    expect(state.running).toBeNull()
    expect(state.progress?.kind).toBe('recover')
    expect(state.error?.message).toBeTruthy()
  })

  it('heartbeat：连续掉线超过收敛上限 → 判死停手（不再无限重连）', async () => {
    const clock = fakeClock()
    let alive = true
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('__ACTIVE__'))
          return { code: 0, stdout: '__ACTIVE__inactive\n__SUB__dead\n__RESTARTS__0\n__LOG__|', stderr: '' }
        if (command.includes("grep -m1 '^dsh web: http'")) {
          alive = true
          return launchResult()
        }
        return undefined
      },
      now: clock.now,
      healthCheck: () => alive,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    // 三轮「死了又收敛成功」：每轮都没有连续两轮健康探测，收敛计数不清零
    for (let episode = 0; episode < 3; episode += 1) {
      alive = false
      for (let i = 0; i < 3; i += 1) {
        clock.advance(10_000)
        await engine.heartbeat()
      }
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
    }
    alive = false
    for (let i = 0; i < 3; i += 1) {
      clock.advance(10_000)
      await engine.heartbeat()
    }
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('error')
    expect(state.running).toBeNull()
    expect(state.error?.message).toContain('自动恢复 3 次')
  })

  it('heartbeat：核实命令 ssh 失败 → 状态未知（不判死、不重启、运行态保留）', async () => {
    const clock = fakeClock()
    let alive = true
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        if (command.includes('__ACTIVE__')) throw new Error('ssh: connect refused')
        return undefined
      },
      now: clock.now,
      healthCheck: () => alive,
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const callsBefore = fake.calls.length
    alive = false
    clock.advance(10_000)
    await engine.heartbeat()
    clock.advance(10_000)
    await engine.heartbeat()
    clock.advance(10_000)
    await engine.heartbeat()
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.running?.health).toMatchObject({ state: 'unknown' })
    expect(state.running?.health?.detail).toContain('ssh: connect refused')
    expect(fake.calls.length).toBe(callsBefore + 1)
  })

  it('save：运行中改基本信息被拒（同步勾选不经 save，直传 startSync）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      skills: [],
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    // save 只管基本信息：运行中修改（转发进程锚在旧别名上）一律拒绝
    // （save 是 async，BusyError 经 promise rejection 抛出）
    await expect(engine.save(saveRequest({ id: 'dev-box', label: '改名' }))).rejects.toThrow(BusyError)
    await expect(
      engine.save(saveRequest({ id: 'dev-box', target: { kind: 'alias', alias: 'other-box' } })),
    ).rejects.toThrow(BusyError)
    // 同步勾选随 startSync 直传，不受运行态限制
    engine.startSync('dev-box', 'skills', ['alpha'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').phase).toBe('running')
  })

  it('sync mcp：逐台经官方 Connectors 写行——远端已有前缀等价名行走编辑、否则新建；远端独有条目零接触', async () => {
    await syncMcp(['demo', 'samesrv', 'hand'], {
      profilePatch: MCP_PATCH,
      stream: streamOf(remoteServers()),
    })
    // 每台写入前现取 watchServers 首帧（多台串行不用过期 revision，官方导入器同款）
    expect(fake.streamCalls.map((call) => call.endpoint)).toEqual([
      'connectors/watchServers',
      'connectors/watchServers',
      'connectors/watchServers',
    ])
    const saves = fake.gatewayCalls.filter((call) => call.method === 'connectors/saveServer')
    expect(saves).toHaveLength(3)
    // 远端已有 demo（配置不同）与 samesrv（已一致也照写）：带其行 id 编辑
    expect(saves[0]?.args).toMatchObject({
      revision: 'rev-1',
      id: 'mcp-server-demo',
      draft: { name: 'demo', transport: 'stdio', command: 'node', args: ['server.js'], auth: 'none' },
    })
    expect(saves[1]?.args).toMatchObject({
      id: 'mcp-server-samesrv',
      draft: { name: 'samesrv', command: 'npx' },
    })
    // hand 远端没有：新建（不带 id）
    expect(saves[2]?.args).toEqual({
      revision: 'rev-1',
      draft: {
        name: 'hand',
        transport: 'stdio',
        url: '',
        headers: [],
        command: 'new-cmd',
        args: [],
        env: [],
        cwd: '',
        auth: 'none',
        token: '',
        clientId: '',
        scope: '',
      },
    })
    expect(engine.stateOf('dev-box').lastSync.mcp).toMatchObject({ installed: ['demo', 'samesrv', 'hand'] })
    expect((await readStore(home)).manifest['dev-box'].mcp).toEqual(['demo', 'samesrv', 'hand'])
    // MCP 同步不再触碰 ssh 侧任何文件（旧 mcp.json 通道已删）
    expect(fake.calls.some((call) => call.command.includes('mcp.json'))).toBe(false)
  })

  it('sync mcp：conflict（首帧后行被别人改）→ 重取一帧重试一次并成功', async () => {
    const frames = [frameOf(remoteServers(), 'rev-1'), frameOf(remoteServers(), 'rev-2')]
    let saveCalls = 0
    await syncMcp(['demo'], {
      profilePatch: MCP_PATCH,
      stream: (attempt) => ({ ok: true as const, value: frames[attempt - 1] ?? frames[0] }),
      gateway: (method, args) => {
        if (method !== 'connectors/saveServer')
          return { ok: true as const, value: { application: 'applied' } }
        saveCalls += 1
        if (saveCalls === 1)
          return { ok: false as const, code: 'connectors/conflict', message: 'rows changed' }
        expect((args as { revision: string }).revision).toBe('rev-2')
        return { ok: true as const, value: null }
      },
    })
    expect(saveCalls).toBe(2)
    expect(engine.stateOf('dev-box').phase).toBe('running')
    expect(engine.stateOf('dev-box').lastSync.mcp).toMatchObject({ installed: ['demo'] })
  })

  it('sync mcp：再 conflict 不无限重试 → op 失败并透传官方拒绝', async () => {
    let saveCalls = 0
    await syncMcp(['demo'], {
      profilePatch: MCP_PATCH,
      stream: streamOf(remoteServers()),
      gateway: (method) => {
        if (method !== 'connectors/saveServer') return { ok: true as const, value: null }
        saveCalls += 1
        return { ok: false as const, code: 'connectors/conflict', message: 'rows changed' }
      },
    })
    expect(saveCalls).toBe(2)
    // 同步失败不等于连接中断：运行态保留，错误进摘要行
    expect(engine.stateOf('dev-box').phase).toBe('running')
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('connectors/conflict')
  })

  it('sync mcp：refused 不重试；一台失败不影响其余台（失败汇总、成功台记 lastSync、运行态保留）', async () => {
    await syncMcp(['demo', 'hand'], {
      profilePatch: MCP_PATCH,
      stream: streamOf(remoteServers()),
      gateway: (method, args) => {
        if (method !== 'connectors/saveServer') return { ok: true as const, value: null }
        const refused = (args as { draft: { name: string } }).draft.name === 'demo'
        return refused
          ? {
              ok: false as const,
              code: 'connectors/refused',
              message: 'the server cannot be saved: url-invalid',
            }
          : { ok: true as const, value: null }
      },
    })
    const saves = fake.gatewayCalls.filter((call) => call.method === 'connectors/saveServer')
    expect(saves).toHaveLength(2)
    expect(engine.stateOf('dev-box').phase).toBe('running')
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('1 个 MCP 条目失败')
    expect(engine.stateOf('dev-box').error?.message).toContain('demo')
    expect(engine.stateOf('dev-box').error?.message).toContain('url-invalid')
    expect(engine.stateOf('dev-box').lastSync.mcp).toMatchObject({ installed: ['hand'] })
    expect(engine.stateOf('dev-box').running).not.toBeNull()
  })

  it('sync mcp：不可同步行（凭据引用）引擎侧再守一道——直传名字也不进官方写入', async () => {
    const credPatch = [
      MCP_PATCH,
      '- insert:',
      '    - id: mcp-server-cred',
      "      name: '@deepseek-ai/dsh-mcp-manager/server'",
      '      config:',
      '        serverName: cred',
      '        transport: stdio',
      '        command: npx',
      '        env:',
      '          TOKEN: ${credential:DEMO_TOKEN}',
    ].join('\n')
    await syncMcp(['cred', 'demo'], { profilePatch: credPatch, stream: streamOf(remoteServers()) })
    const saves = fake.gatewayCalls.filter((call) => call.method === 'connectors/saveServer')
    expect(saves).toHaveLength(1)
    expect((saves[0]?.args as { draft: { name: string } }).draft.name).toBe('demo')
  })

  it('sync mcp：实例未运行 → gateway-failed 指引先连接（Connectors 通道挂在实例进程上）', async () => {
    makeEngine({ profilePatch: MCP_PATCH })
    await engine.save(saveRequest())
    engine.startSync('dev-box', 'mcp', ['demo'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').phase).toBe('error')
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('远端实例未运行')
  })

  const PLUGIN_PATCH = [
    '- insert:',
    '    - id: dsh-mcp',
    "      name: '@weilence/dsh-mcp'",
    '- insert:',
    '    - id: dsh-skills',
    "      name: '@weilence/dsh-skills'",
  ].join('\n')

  it('sync plugins：本地（link）插件恒打包推送，registry 插件默认远端下载；未勾选不动（不 remove）', async () => {
    makeEngine({
      profilePatch: PLUGIN_PATCH,
      profileDeps: {
        '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp',
        '@weilence/dsh-skills': '^1.0.0',
      },
      respond: (command) => {
        // 远端 bundles：dsh-skills 已激活（版本 9.9.9），dsh-mcp 未激活
        if (command.startsWith('cat ~/.dsh/profiles/web/package.json')) {
          return {
            code: 0,
            stdout:
              '{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@weilence/dsh-remote","@weilence/dsh-skills"]}}}\n',
            stderr: '',
          }
        }
        if (command.startsWith('cd ~/.dsh/profiles/web/node_modules')) {
          return { code: 0, stdout: '@weilence/dsh-skills\t9.9.9\n', stderr: '' }
        }
        return undefined
      },
    })
    await syncPlugins(['@weilence/dsh-mcp', '@weilence/dsh-skills'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: {
        '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp',
        '@weilence/dsh-skills': '^1.0.0',
      },
      respond: (command) => {
        // 远端 bundles：dsh-skills 已激活（版本 9.9.9），dsh-mcp 未激活
        if (command.startsWith('cat ~/.dsh/profiles/web/package.json')) {
          return {
            code: 0,
            stdout:
              '{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@weilence/dsh-remote","@weilence/dsh-skills"]}}}\n',
            stderr: '',
          }
        }
        if (command.startsWith('cd ~/.dsh/profiles/web/node_modules')) {
          return { code: 0, stdout: '@weilence/dsh-skills\t9.9.9\n', stderr: '' }
        }
        return undefined
      },
    })
    // 本地插件：pack + push payload；registry 插件：本机版本读不到 → 按名字安装。
    // 安装都走远端官方网关 installBundle（CLI 通道退出插件同步），payload 的
    // spec 是远端视角的绝对路径（探查定格的 $HOME，网关调用不经 shell 不展开 ~）
    expect(fake.packedRoots()).toEqual(['D:/Code/dsh-plugins/plugins/dsh-mcp'])
    // payload 上传走远端 half 的路由（ssh 通道退出插件同步）
    const uploads = fake.instanceCalls.filter((call) => call.path.includes('/dsh-remote/payload'))
    expect(uploads).toHaveLength(1)
    expect(uploads[0]?.path).toContain('name=packed-1.0.0.tgz')
    expect(fake.calls.some((call) => call.command.includes("dsh plugin --profile 'web' add"))).toBe(false)
    const installSpecs = fake.gatewayCalls
      .filter((call) => call.method === 'pluginManager/installBundle')
      .map((call) => (call.args as { spec: string }).spec)
    expect(installSpecs).toEqual(['/home/u/.dsh/dsh-remote/payload/packed-1.0.0.tgz', '@weilence/dsh-skills'])
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp', '@weilence/dsh-skills'],
    })

    fake.calls.length = 0
    fake.gatewayCalls.length = 0
    engine.startSync('dev-box', 'plugins', ['@weilence/dsh-mcp'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    // 未勾选的 dsh-skills 不动：无 removeBundle、无针对它的 installBundle（同步永不删远端内容）
    expect(fake.gatewayCalls.some((call) => call.method === 'pluginManager/removeBundle')).toBe(false)
    expect(fake.gatewayCalls.filter((call) => call.method === 'pluginManager/installBundle')).toHaveLength(1)
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp'],
    })
  })

  it('sync plugins：远端已有同包（already-installed）→ 官方更新序列先卸后装', async () => {
    const methods: string[] = []
    let installs = 0
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
      gateway: (method) => {
        methods.push(method)
        if (method === 'pluginManager/installBundle') {
          installs += 1
          if (installs > 1) {
            return { ok: true, value: { application: 'applied', changed: true, stage: 'enable', target: '' } }
          }
          // HMR 开启的实例拒绝重装已装包；官方更新语义 = removeBundle + installBundle
          return {
            ok: true,
            value: {
              application: 'failed',
              stage: 'install',
              target: '',
              error: { code: 'already-installed' },
            },
          }
        }
        return { ok: true, value: { application: 'applied', changed: true, stage: 'remove', target: '' } }
      },
    })
    expect(methods).toEqual([
      'pluginManager/installBundle',
      'pluginManager/removeBundle',
      'pluginManager/installBundle',
    ])
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp'],
    })
  })

  it('sync plugins：build-blocked → error 携带 pendingBuilds；批准重试随请求携带 approvedBuilds', async () => {
    let installs = 0
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
      gateway: (method) => {
        if (method === 'pluginManager/installBundle') {
          installs += 1
          if (installs === 1) {
            return {
              ok: true,
              value: {
                application: 'failed',
                stage: 'install',
                target: '',
                error: { code: 'operation-error' },
                packageResult: {
                  exitCode: 1,
                  kind: 'build-blocked',
                  output: 'Ignored build scripts: protobufjs\nCommand failed with exit code 1\n',
                  truncated: false,
                  logPath: '/home/u/.plugin-manager/logs/op/pnpm.log',
                },
                pendingBuilds: ['protobufjs'],
              },
            }
          }
        }
        return { ok: true, value: { application: 'applied', changed: true, stage: 'enable', target: '' } }
      },
    })
    const failure = engine.stateOf('dev-box').error
    expect(failure?.kind).toBe('build-blocked')
    expect(failure?.message).toContain('protobufjs')
    expect(failure?.pendingBuilds).toEqual(['protobufjs'])
    // 同步失败不丢失仍在运行的连接（fail 的 keepForward）
    expect(engine.stateOf('dev-box').phase).toBe('running')

    // 用户批准后按原勾选重试：installBundle 的 options 携带 approvedBuilds，
    // 远端官方审批把 allowBuilds 按包名持久写入 profile
    engine.startSync('dev-box', 'plugins', ['@weilence/dsh-mcp'], undefined, ['protobufjs'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({ installed: ['@weilence/dsh-mcp'] })
    const retry = fake.gatewayCalls.filter((call) => call.method === 'pluginManager/installBundle').at(-1)
    expect((retry?.args as { options?: { approvedBuilds?: string[] } }).options).toEqual({
      approvedBuilds: ['protobufjs'],
    })
  })

  it('sync plugins：实例未运行 → gateway-failed 指引先连接（网关挂在实例进程上）', async () => {
    makeEngine({
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
    })
    await engine.save(saveRequest())
    engine.startSync('dev-box', 'plugins', ['@weilence/dsh-mcp'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('远端实例未运行')
    expect(fake.gatewayCalls).toEqual([])
  })

  it('sync plugins：gateway 安装失败——官方诊断进 message，pnpm 原文进 detail（查看完整）', async () => {
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
      gateway: (method) => {
        if (method === 'pluginManager/installBundle') {
          return {
            ok: true,
            value: {
              application: 'failed',
              stage: 'install',
              target: '',
              error: { code: 'operation-error', diagnostic: 'pnpm exited with code 254' },
              packageResult: {
                exitCode: 254,
                output:
                  "[ENOENT] ENOENT: no such file or directory, open '.../weilence-dsh-mcp-0.1.0-6a05d7ad.tgz'\nThis error happened while installing a direct dependency of ~/.dsh/profiles/web",
                truncated: false,
                logPath: '/home/u/.plugin-manager/logs/op/pnpm.log',
              },
            },
          }
        }
        return { ok: true, value: { application: 'applied', changed: true, stage: 'remove', target: '' } }
      },
    })
    const failure = engine.stateOf('dev-box').error
    expect(failure?.message).toContain('远端安装 @weilence/dsh-mcp 失败')
    expect(failure?.message).toContain('pnpm exited with code 254')
    // detail 携带官方封装的完整原文（「查看完整」弹窗的数据源）
    expect(failure?.detail).toContain('[ENOENT] ENOENT: no such file or directory')
  })

  it('sync plugins：gateway 失败原文超长 → detail 直通尾部（官方已按 outputBytes 截尾）', async () => {
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
      gateway: (method) => {
        if (method === 'pluginManager/installBundle') {
          return {
            ok: true,
            value: {
              application: 'failed',
              stage: 'install',
              target: '',
              error: { code: 'operation-error' },
              packageResult: {
                exitCode: 254,
                output: `${'x'.repeat(20 * 1024)}\ntail-root-cause\n`,
                truncated: true,
                logPath: '/home/u/.plugin-manager/logs/op/pnpm.log',
              },
            },
          }
        }
        return { ok: true, value: { application: 'applied', changed: true, stage: 'remove', target: '' } }
      },
    })
    expect(engine.stateOf('dev-box').error?.detail).toContain('tail-root-cause')
  })

  it('sync plugins：registry 插件在 push 选项下也走本地传输', async () => {
    await syncPlugins(
      ['@weilence/dsh-skills'],
      {
        profilePatch: PLUGIN_PATCH,
        profileDeps: { '@weilence/dsh-skills': '^1.0.0' },
      },
      'push',
    )
    // registry 的包实体定位在层内 node_modules（fixture 假路径下不存在 → 报错可证分流）
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.error?.message).toContain('未能定位 @weilence/dsh-skills 的包目录')
  })

  it('sync plugins：payload 上传携带同包清理参数——当前文件保留，file: 依赖持续引用', async () => {
    // 实际事故：清理删掉刚装好的 tgz 后，下一个插件的 add 在重解析 file: 依赖时
    // ENOENT、以退出码 254 失败——payload 不是纯传输介质，当前文件必须保留。
    // 清理随上传路由下发（pkg 前缀参数；版本段锚定数字的判定在远端 half）。
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
    })
    const upload = fake.instanceCalls.find((call) => call.path.includes('/dsh-remote/payload'))
    expect(upload).toBeDefined()
    expect(upload?.path).toContain('name=packed-1.0.0.tgz')
    expect(upload?.path).toContain('pkg=weilence-dsh-mcp')
  })

  it('sync plugins：勾选自身 → ssh 部署通道装毕重启实例（不经远端任何路由）', async () => {
    const clock = fakeClock()
    let activeChecks = 0
    makeEngine({
      now: clock.now,
      profilePatch: ['- insert:', '    - id: dsh-remote-self', "      name: '@weilence/dsh-remote'"].join(
        '\n',
      ),
      profileDeps: { '@weilence/dsh-remote': 'link:D:/Code/dsh-plugins/plugins/dsh-remote' },
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('dsh plugin --profile') && command.includes(' add ')) {
          // 同步段的 ssh 自装：add 同条连接读回版本（0.1.0 = 本机版本，验证通过）
          return {
            code: 0,
            stdout: '__VERIFY__{"name":"@weilence/dsh-remote","version":"0.1.0"}\n',
            stderr: '',
          }
        }
        if (command.includes('is-active')) {
          activeChecks += 1
          // 首次连接单元复用；重启分支 stop 之后走全新启动
          return activeChecks === 1
            ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
            : { code: 0, stdout: '', stderr: '' }
        }
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    fake.calls.length = 0
    engine.startSync('dev-box', 'plugins', ['@weilence/dsh-remote'])
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    // 自身走 ssh 部署通道（对远端旧版自身零依赖）：packPlugin 打包 → pushFile
    // 推 payload 目录 → dsh plugin add 强制安装 → systemctl stop 重启 → 完整装配
    expect(fake.packCount()).toBe(1)
    expect(fake.packedRoots()).toEqual([])
    expect(fake.filePushes).toHaveLength(1)
    expect(
      fake.calls.some(
        (call) => call.command.includes('dsh plugin --profile') && call.command.includes(' add '),
      ),
    ).toBe(true)
    expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(true)
    expect(fake.instanceCalls.filter((call) => call.path.includes('/dsh-remote/payload'))).toHaveLength(0)
    expect(fake.instanceCalls.some((call) => call.path.includes('/dsh-remote/restart-instance'))).toBe(false)
    // 只勾自身：无网关安装
    expect(fake.gatewayCalls).toEqual([])
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.running).not.toBeNull()
    expect(state.progress?.steps.map((step) => step.step)).toContain('restart-instance')
    expect(state.lastSync.plugins).toMatchObject({ installed: ['@weilence/dsh-remote'] })
  })

  it('sync plugins：自身与插件同勾 → 自身最先 ssh 装毕重启，其余经新实例网关安装', async () => {
    const timeline: string[] = []
    await syncPlugins(['@weilence/dsh-mcp', '@weilence/dsh-remote'], {
      // 本机清单两行：自身 + dsh-mcp（勾选过滤按清单行，deps 只定安装形态）
      profilePatch: [
        '- insert:',
        '    - id: dsh-remote-self',
        "      name: '@weilence/dsh-remote'",
        '- insert:',
        '    - id: dsh-mcp',
        "      name: '@weilence/dsh-mcp'",
      ].join('\n'),
      profileDeps: {
        '@weilence/dsh-remote': 'link:D:/Code/dsh-plugins/plugins/dsh-remote',
        '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp',
      },
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes('dsh plugin --profile') && command.includes(' add ')) {
          timeline.push('self-add')
          return {
            code: 0,
            stdout: '__VERIFY__{"name":"@weilence/dsh-remote","version":"0.1.0"}\n',
            stderr: '',
          }
        }
        if (command.includes('systemctl --user stop')) timeline.push('stop')
        return undefined
      },
      gateway: (method) => {
        if (method === 'pluginManager/installBundle') timeline.push('gateway-install')
        return { ok: true, value: { application: 'applied', changed: true, stage: 'enable', target: '' } }
      },
    })
    // 用户先勾 mcp 后勾自身，执行仍以自身置首：ssh add 与 stop 都发生在其余
    // 插件的网关安装之前
    expect(timeline.slice(0, 2)).toEqual(['self-add', 'stop'])
    expect(timeline[2]).toBe('gateway-install')
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-remote', '@weilence/dsh-mcp'],
    })
  })

  it('sync plugins：旧无 scope 名 dsh-remote 不可经同步安装（npm 已被第三方占用）', async () => {
    await syncPlugins(['dsh-remote'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': 'link:D:/Code/dsh-plugins/plugins/dsh-mcp' },
    })
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({ installed: [] })
    expect(fake.calls.some((call) => call.command.includes(' add '))).toBe(false)
    expect(fake.gatewayCalls).toEqual([])
  })

  it('sync plugins：本地传输按版本比对——版本不同 → 打包推送', async () => {
    const localPkg = await mkdtemp(join(tmpdir(), 'dsh-remote-plugin-'))
    await writeFile(
      join(localPkg, 'package.json'),
      JSON.stringify({ name: '@weilence/dsh-mcp', version: '0.6.0' }),
      'utf8',
    )
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: {
        '@weilence/dsh-mcp': `link:${localPkg.replaceAll('\\', '/')}`,
      },
    })
    expect(fake.packedRoots()).toEqual([localPkg.replaceAll('\\', '/')])
    // 安装走远端官方网关（spec 是推送后的 payload 绝对路径）
    const install = fake.gatewayCalls.find((call) => call.method === 'pluginManager/installBundle')
    expect((install?.args as { spec?: string }).spec).toBe('/home/u/.dsh/dsh-remote/payload/packed-1.0.0.tgz')
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp'],
    })
    await rm(localPkg, { recursive: true, force: true })
  })

  it('sync plugins：registry 插件已一致仍按勾选执行（强制重装）', async () => {
    const layerDir = await mkdtemp(join(tmpdir(), 'dsh-remote-layer-'))
    const entity = join(layerDir, 'node_modules', 'some-registry-plugin')
    await mkdir(entity, { recursive: true })
    await writeFile(
      join(entity, 'package.json'),
      JSON.stringify({ name: 'some-registry-plugin', version: '1.4.2' }),
      'utf8',
    )
    await syncPlugins(['some-registry-plugin'], {
      layerDir,
      profilePatch: ['- insert:', '    - id: some-plugin', "      name: 'some-registry-plugin'"].join('\n'),
      profileDeps: { 'some-registry-plugin': '^1.4.0' },
    })
    // 远端下载安装走官方网关：spec 精确到本机同版本（版本即内容契约）
    const install = fake.gatewayCalls.find((call) => call.method === 'pluginManager/installBundle')
    expect((install?.args as { spec?: string }).spec).toBe('some-registry-plugin@1.4.2')
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['some-registry-plugin'],
    })
    await rm(layerDir, { recursive: true, force: true })
  })

  it('sync plugins：本地插件已一致仍按勾选强制重推（打包推送）', async () => {
    const localPkg = await mkdtemp(join(tmpdir(), 'dsh-remote-plugin-'))
    await writeFile(
      join(localPkg, 'package.json'),
      JSON.stringify({ name: '@weilence/dsh-mcp', version: '0.5.0' }),
      'utf8',
    )
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: { '@weilence/dsh-mcp': `link:${localPkg.replaceAll('\\', '/')}` },
    })
    expect(fake.packedRoots()).toEqual([localPkg.replaceAll('\\', '/')])
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp'],
    })
    await rm(localPkg, { recursive: true, force: true })
  })

  it('sync plugins：版本已装但未激活（不在 bundles）→ 重装后恢复激活', async () => {
    const localPkg = await mkdtemp(join(tmpdir(), 'dsh-remote-plugin-'))
    await writeFile(
      join(localPkg, 'package.json'),
      JSON.stringify({ name: '@weilence/dsh-mcp', version: '0.5.0' }),
      'utf8',
    )
    await syncPlugins(['@weilence/dsh-mcp'], {
      profilePatch: PLUGIN_PATCH,
      profileDeps: {
        '@weilence/dsh-mcp': `link:${localPkg.replaceAll('\\', '/')}`,
      },
      respond: (command) => {
        // 远端 bundles 不含 dsh-mcp（node_modules 里装着也不算激活）
        if (command.startsWith('cat ~/.dsh/profiles/web/package.json')) {
          return {
            code: 0,
            stdout: '{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base"]}}}\n',
            stderr: '',
          }
        }
        return undefined
      },
    })
    expect(fake.packedRoots()).toEqual([localPkg.replaceAll('\\', '/')])
    // installBundle（缺省 enabled）装完即由官方选择该 bundle——恢复激活是服务的语义
    const install = fake.gatewayCalls.find((call) => call.method === 'pluginManager/installBundle')
    expect(install).toBeDefined()
    expect((install?.args as { spec?: string }).spec).toBe('/home/u/.dsh/dsh-remote/payload/packed-1.0.0.tgz')
    expect(engine.stateOf('dev-box').lastSync.plugins).toMatchObject({
      installed: ['@weilence/dsh-mcp'],
    })
    await rm(localPkg, { recursive: true, force: true })
  })

  it('sync skills：勾选技能经远端 half 路由按技能整体重写（含已一致强制重推）；未勾选零接触', async () => {
    await syncConnected('skills', ['kept', 'other'], {
      skills: [
        {
          key: 'user-dsh',
          path: 'C:/skills',
          rows: [
            { name: 'kept', digest: foldSkillDigest([{ path: 'kept/SKILL.md', hash: hex('a') }]) },
            { name: 'other', digest: foldSkillDigest([{ path: 'other/SKILL.md', hash: hex('z') }]) },
          ],
        },
      ],
    })
    // 勾选技能逐个分组经 sync-skills 路由下发（kept 内容一致也强制重推）
    expect(fake.instanceCalls).toHaveLength(1)
    const call = fake.instanceCalls[0]!
    expect(call.path).toBe('/dsh-remote/sync-skills')
    const payload = call.payload.json as SkillSyncPayload
    expect(payload.root).toBe('user-dsh')
    expect(payload.entries.map((entry) => entry.name)).toEqual(['kept', 'other'])
    expect(payload.entries[0]?.files[0]?.path).toBe('kept/SKILL.md')
    expect(engine.stateOf('dev-box').lastSync.skills).toMatchObject({ pushed: 2 })
  })

  it('sync skills：实例未运行 → gateway-failed 指引先连接', async () => {
    makeEngine({
      skills: [{ key: 'user-dsh', path: 'C:/skills', rows: [{ name: 'kept', digest: 'd' }] }],
    })
    await engine.save(saveRequest())
    engine.startSync('dev-box', 'skills', ['kept'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').phase).toBe('error')
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('远端实例未运行')
  })

  it('sync skills：远端插件旧版（路由 404）→ 显式报错指引重连升级', async () => {
    await syncConnected('skills', ['kept'], {
      skills: [{ key: 'user-dsh', path: 'C:/skills', rows: [{ name: 'kept', digest: 'd' }] }],
      instance: () => ({ status: 404, json: null, text: 'not found' }),
    })
    // 同步失败不等于连接中断：运行态保留，错误进摘要行
    expect(engine.stateOf('dev-box').phase).toBe('running')
    expect(engine.stateOf('dev-box').error?.kind).toBe('gateway-failed')
    expect(engine.stateOf('dev-box').error?.message).toContain('旧版本')
    expect(engine.stateOf('dev-box').error?.message).toContain('重连')
  })

  it('sync prompts：经远端 half 路由写入（勾选即推、已一致强制重推、未勾选零动作）', async () => {
    const content = '# 全局指令\n- 要点\n'
    makeEngine({
      prompt: content,
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    fake.instanceCalls.length = 0

    // 推送（远端路由原子写）
    engine.startSync('dev-box', 'prompts', ['AGENTS.md'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(fake.instanceCalls).toEqual([{ path: '/dsh-remote/sync-prompt', payload: { json: { content } } }])
    expect(engine.stateOf('dev-box').lastSync.prompts).toMatchObject({ pushed: true })
    expect((await readStore(home)).manifest['dev-box'].prompts).toBe(true)

    // 已一致但勾选提交 = 强制重推：仍调用写入
    engine.startSync('dev-box', 'prompts', ['AGENTS.md'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(fake.instanceCalls).toHaveLength(2)
    expect(engine.stateOf('dev-box').lastSync.prompts).toMatchObject({ pushed: true })

    // 未勾选 = 不动：远端零接触
    engine.startSync('dev-box', 'prompts', [])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(fake.instanceCalls).toHaveLength(2)
    expect(engine.stateOf('dev-box').lastSync.prompts).toMatchObject({ pushed: false })
  })

  it('sync prompts：写入前启动 token 失效（/version 401）→ 先重连读新 token，再用新地址调用路由', async () => {
    const content = '# 全局指令\n'
    let token = 'tok43'
    const urls: string[] = []
    makeEngine({
      prompt: content,
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'"))
          return {
            code: 0,
            stdout: `dsh web: http://127.0.0.1:4321/?token=${token}\n__PID__4242\n`,
            stderr: '',
          }
        return undefined
      },
      instanceVersion: (attempt) => {
        if (attempt === 2) {
          token = 'tok44'
          return {
            ok: false,
            http: 401,
            error: '远端启动 token 换取 Cookie 失败（HTTP 401）',
          }
        }
        return { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }
      },
      instance: (_path, _payload, accessUrl) => {
        urls.push(accessUrl)
        return { status: 200, json: {}, text: '' }
      },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running?.accessUrl).toContain('token=tok43')
    engine.startSync('dev-box', 'prompts', ['AGENTS.md'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.error).toBeNull()
    expect(state.running?.accessUrl).toContain('token=tok44')
    expect(state.running?.health).toBeNull()
    expect(urls).toEqual(['http://192.168.1.5:4321/?token=tok44'])
  })

  it('sync prompts：实例未运行 → gateway-failed 指引先连接；本机没有 AGENTS.md → 显式失败', async () => {
    makeEngine({ prompt: null })
    await engine.save(saveRequest())
    engine.startSync('dev-box', 'prompts', ['AGENTS.md'])
    await waitFor(() => engine.stateOf('dev-box').op === null)
    expect(engine.stateOf('dev-box').error?.message).toContain('远端实例未运行')

    // 连接后（远端路由可用）才轮到本机缺失的显式失败
    await syncConnected('prompts', ['AGENTS.md'], { prompt: null })
    expect(engine.stateOf('dev-box').phase).toBe('running')
    expect(engine.stateOf('dev-box').error?.kind).toBe('unknown')
    expect(engine.stateOf('dev-box').error?.message).toContain('本机没有全局指令')
  })

  it('remoteInventory：四类远端事实（skills / Connectors 行 / 官方 bundles / 提示词，全部走实例接口）', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      gateway: (method) => {
        if (method === 'pluginManager/listBundles') {
          return {
            ok: true as const,
            value: [
              { name: '@deepseek-ai/dsh-base', enabled: true },
              { name: '@weilence/dsh-remote', enabled: true, version: '0.1.0' },
              { name: '@weilence/dsh-mcp', enabled: false, version: '2.0.0' },
            ],
          }
        }
        return { ok: true as const, value: { application: 'applied' } }
      },
      instance: () => ({
        status: 200,
        json: {
          skills: {
            'user-dsh': [
              { name: 'alpha', digest: hex('a') },
              { name: 'beta', digest: hex('b') },
            ],
            'user-agents': [{ name: 'gamma', digest: hex('c') }],
          },
          prompts: { exists: true, digest: hex('d') },
        },
        text: '',
      }),
      stream: streamOf([
        {
          id: 'mcp-server-demo',
          name: 'demo',
          raw: { serverName: 'demo', transport: 'stdio', command: 'npx' },
          state: 'on',
          inherited: false,
        },
        {
          id: 'mcp-server-broken',
          name: 'broken',
          state: 'failed',
          error: 'spawn ENOENT',
          inherited: false,
        },
        {
          id: 'mcp-server-remote-only',
          name: 'remote-only',
          raw: { serverName: 'remote-only', transport: 'stdio', command: 'keep-cmd' },
          state: 'on',
          inherited: true,
        },
      ]),
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(await engine.remoteInventory('dev-box')).toEqual({
      skills: {
        'user-dsh': [
          { name: 'alpha', digest: hex('a') },
          { name: 'beta', digest: hex('b') },
        ],
        'user-agents': [{ name: 'gamma', digest: hex('c') }],
      },
      mcp: [
        {
          id: 'mcp-server-demo',
          name: 'demo',
          signature: mcpSignature({ serverName: 'demo', transport: 'stdio', command: 'npx' }),
          summary: 'npx',
          state: 'on',
          inherited: false,
        },
        {
          id: 'mcp-server-broken',
          name: 'broken',
          signature: null,
          summary: '',
          state: 'failed',
          error: 'spawn ENOENT',
          inherited: false,
        },
        {
          id: 'mcp-server-remote-only',
          name: 'remote-only',
          signature: mcpSignature({ serverName: 'remote-only', transport: 'stdio', command: 'keep-cmd' }),
          summary: 'keep-cmd',
          state: 'on',
          inherited: true,
        },
      ],
      // 只列激活中的 bundle（enabled）：未激活按 absent；版本读不到为 null
      plugins: [
        { name: '@deepseek-ai/dsh-base', version: null },
        { name: '@weilence/dsh-remote', version: '0.1.0' },
      ],
      prompts: { exists: true, digest: hex('d') },
    })
    // 同步域事实不走 ssh
    expect(fake.calls.filter((call) => call.command.includes('sha256sum'))).toEqual([])
  })

  it('remoteInventory：同步事实路由 404（远端插件旧版）→ skills/prompts null；MCP 通道失败 → mcp null', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      // 缺省 instance = 404（旧版）、缺省 stream = 失败
      instance: () => ({ status: 404, json: null, text: 'not found' }),
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    const inventory = await engine.remoteInventory('dev-box')
    expect(inventory.skills['user-dsh']).toBeNull()
    expect(inventory.skills['user-agents']).toBeNull()
    expect(inventory.prompts).toBeNull()
    expect(inventory.mcp).toBeNull()
  })

  it('remoteInventory：实例未运行 → 四类事实全部 null（同步域全部挂在实例上，不走 ssh）', async () => {
    makeEngine()
    await engine.save(saveRequest())
    const inventory = await engine.remoteInventory('dev-box')
    expect(inventory.skills['user-dsh']).toBeNull()
    expect(inventory.mcp).toBeNull()
    expect(inventory.plugins).toBeNull()
    expect(inventory.prompts).toBeNull()
    expect(fake.calls).toEqual([])
  })

  it('remoteInventory：启动 token 失效（/version 401）→ 空闲时自动重连，再用新地址读取事实', async () => {
    let token = 'tok43'
    const urls: string[] = []
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'"))
          return {
            code: 0,
            stdout: `dsh web: http://127.0.0.1:4321/?token=${token}\n__PID__4242\n`,
            stderr: '',
          }
        return undefined
      },
      instanceVersion: (attempt) => {
        if (attempt === 2) {
          token = 'tok44'
          return {
            ok: false,
            http: 401,
            error: '远端启动 token 换取 Cookie 失败（HTTP 401）',
          }
        }
        return { ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }
      },
      instance: (_path, _payload, accessUrl) => {
        urls.push(accessUrl)
        return {
          status: 200,
          json: {
            skills: { 'user-dsh': [], 'user-agents': [] },
            prompts: { exists: false, digest: null },
          },
          text: '',
        }
      },
      gateway: (method) =>
        method === 'pluginManager/listBundles'
          ? {
              ok: true as const,
              value: [{ name: '@weilence/dsh-remote', enabled: true, version: '0.1.0' }],
            }
          : { ok: true as const, value: null },
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    expect(engine.stateOf('dev-box').running?.accessUrl).toContain('token=tok43')
    const inventory = await engine.remoteInventory('dev-box')
    expect(inventory.skills).toEqual({ 'user-dsh': [], 'user-agents': [] })
    expect(inventory.prompts).toEqual({ exists: false, digest: null })
    expect(inventory.plugins).toEqual([{ name: '@weilence/dsh-remote', version: '0.1.0' }])
    const state = engine.stateOf('dev-box')
    expect(state.phase).toBe('running')
    expect(state.op).toBeNull()
    expect(state.progress?.kind).toBe('recover')
    expect(state.running?.accessUrl).toContain('token=tok44')
    expect(urls).toEqual(['http://192.168.1.5:4321/?token=tok44'])
  })

  it('remoteInventory：插件网关 / MCP 流抛错按该类 null 降级，不升级成全局失败', async () => {
    makeEngine({
      respond: (command) => {
        const ready = deployReady(command)
        if (ready !== undefined) return ready
        if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
        return undefined
      },
      gateway: () => {
        throw new Error('gateway down')
      },
      stream: () => {
        throw new Error('stream down')
      },
      instance: () => ({ status: 404, json: null, text: 'not found' }),
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(
      () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
    )
    await expect(engine.remoteInventory('dev-box')).resolves.toEqual({
      skills: { 'user-dsh': null, 'user-agents': null },
      mcp: null,
      plugins: null,
      prompts: null,
    })
  })

  it('互斥：操作在途时第二个操作被拒（409 语义）', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    makeEngine({
      respond: () =>
        new Promise<SshResult>((resolve) => {
          void gate.then(() => resolve(OK))
        }),
    })
    await engine.save(saveRequest())
    engine.startConnect('dev-box')
    await waitFor(() => engine.stateOf('dev-box').op !== null)
    expect(() => engine.startSync('dev-box', 'skills', [])).toThrow(BusyError)
    release?.()
    await waitFor(() => engine.stateOf('dev-box').op === null)
  })

  describe('版本漂移与手动升级（远端低→升级，本机低→提示不强制）', () => {
    /** 连接并等到 running（部署直通 + 版本一致的缺省编排）。 */
    async function connectToRunning(respond: (command: string) => SshResult | undefined): Promise<void> {
      makeEngine({
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return respond(command)
        },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
    }

    it('connect 部署段：远端 dsh 新于本机 → 不降级（无 npm install），machine 记远端实际版本', async () => {
      makeEngine({
        localDshVersion: '0.1.7-rc.2',
        respond: (command) => {
          if (command.includes('__NODE__')) {
            return { code: 0, stdout: probeOutput({ dsh: '0.3.0' }), stderr: '' }
          }
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
        // 实例自报与远端磁盘一致（新于本机）：直接接受，drift = local-behind
        instanceVersion: { ok: true, dsh: '0.3.0', plugin: '0.1.0' },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      expect(fake.calls.some((call) => call.command.includes('npm install -g'))).toBe(false)
      expect(engine.stateOf('dev-box').running).toMatchObject({
        machine: { dsh: '0.3.0' },
        drift: 'local-behind',
        localDsh: '0.1.7-rc.2',
      })
      const steps = engine.stateOf('dev-box').progress?.steps.map((step) => step.step) ?? []
      expect(steps).toContain('dsh-newer')
      // 接受了较新的运行实例：没有任何 systemctl stop
      expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
    })

    it('connect 部署段：远端 dsh 旧于本机（含 prerelease 序）→ npm 装目标版本', async () => {
      makeEngine({
        localDshVersion: '0.1.7-rc.2',
        respond: (command) => {
          if (command.includes('__NODE__')) {
            // 0.1.7-rc.1 旧于 0.1.7-rc.2（同线 prerelease 逐标识比较）
            return { code: 0, stdout: probeOutput({ dsh: '0.1.7-rc.1' }), stderr: '' }
          }
          if (command.startsWith('npm install -g')) {
            return { code: 0, stdout: '__DSHBIN__/usr/local/bin/dsh\n__DSHV__0.1.7-rc.2\n', stderr: '' }
          }
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      const install = fake.calls.find((call) => call.command.includes('npm install -g'))
      expect(install?.command).toContain('@deepseek-ai/dsh@0.1.7-rc.2')
    })

    it('connect：实例自报新于本机 + 插件一致 → 不经 stop 收敛直接接受并种下 local-behind', async () => {
      // 部署段远端与本机一致（跳过安装），但活实例是新版本（用户在远端单独升过）
      makeEngine({
        localDshVersion: '0.1.7-rc.2',
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
        instanceVersion: { ok: true, dsh: '0.2.0', plugin: '0.1.0' },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
      expect(engine.stateOf('dev-box').running).toMatchObject({ drift: 'local-behind' })
    })

    it('heartbeat：实例自报落后 → drift remote-behind，追平即清空', async () => {
      const clock = fakeClock()
      let reported = '0.1.7-rc.2'
      makeEngine({
        now: clock.now,
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
        instanceVersion: () => ({ ok: true, dsh: reported, plugin: '0.1.0' }),
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      expect(engine.stateOf('dev-box').running?.drift).toBeNull()
      // 远端被单独改回旧版本并重启（实例自报落后本机）→ 下一拍显形「远端可升级」
      reported = '0.1.7-rc.1'
      clock.advance(10_000)
      await engine.heartbeat()
      expect(engine.stateOf('dev-box').running?.drift).toBe('remote-behind')
      // 追平后清空：漂移是实时结论，不是粘性状态
      reported = '0.1.7-rc.2'
      clock.advance(10_000)
      await engine.heartbeat()
      expect(engine.stateOf('dev-box').running?.drift).toBeNull()
    })

    it('heartbeat：本机现读升级（宿主未重启）→ 下拍显形 remote-behind', async () => {
      const clock = fakeClock()
      makeEngine({
        now: clock.now,
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      expect(engine.stateOf('dev-box').running?.localDsh).toBe('0.1.7-rc.2')
      // 本机升级 dsh（现读口径立即变新），实例还是旧进程 → 漂移显形
      fake.setCurrentDsh('0.2.0')
      clock.advance(10_000)
      await engine.heartbeat()
      expect(engine.stateOf('dev-box').running?.drift).toBe('remote-behind')
      expect(engine.stateOf('dev-box').running?.localDsh).toBe('0.2.0')
    })

    it('startUpgradeRemote：完整升级流——装新版本、旧实例 stop 收敛、回 running（op=upgrade）', async () => {
      const clock = fakeClock()
      let startCount = 0
      makeEngine({
        now: clock.now,
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.startsWith('npm install -g')) {
            return { code: 0, stdout: '__DSHBIN__/usr/local/bin/dsh\n__DSHV__0.2.0\n', stderr: '' }
          }
          if (command.includes('is-active')) {
            startCount += 1
            // 前两次 launch（连接 / 升级首查）单元 active 未变 → 复用候选；
            // stop 之后第三次 launch 走全新启动
            return startCount <= 2
              ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
              : { code: 0, stdout: '', stderr: '' }
          }
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
        // 判定次序：连接时自报旧版（一致）→ 升级首查仍是旧进程（不匹配 → stop）
        // → 重启后的新进程自报新版（接受）
        instanceVersion: (attempt) => ({
          ok: true,
          dsh: attempt >= 4 ? '0.2.0' : '0.1.7-rc.2',
          plugin: '0.1.0',
        }),
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      // 本机升级 → 心跳显形「远端可升级」
      fake.setCurrentDsh('0.2.0')
      clock.advance(10_000)
      await engine.heartbeat()
      expect(engine.stateOf('dev-box').running?.drift).toBe('remote-behind')
      engine.startUpgradeRemote('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      const install = fake.calls.find((call) => call.command.includes('npm install -g'))
      expect(install?.command).toContain('@deepseek-ai/dsh@0.2.0')
      expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(true)
      expect(engine.stateOf('dev-box').running).toMatchObject({
        drift: null,
        localDsh: '0.2.0',
        instance: { dsh: '0.2.0' },
      })
      expect(engine.stateOf('dev-box').progress?.kind).toBe('upgrade')
      expect(engine.stateOf('dev-box').progress?.steps.map((step) => step.step)).toContain('upgrade')
    })

    it('startUpgradeRemote：安装失败 → error（progress.kind = upgrade），不无限回环', async () => {
      await connectToRunning((command) =>
        command.includes('npm install -g') ? { code: 1, stdout: 'npm err', stderr: '' } : undefined,
      )
      fake.setCurrentDsh('0.2.0')
      engine.startUpgradeRemote('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'error' && engine.stateOf('dev-box').op === null,
      )
      expect(engine.stateOf('dev-box').error?.message).toContain('远端安装 @deepseek-ai/dsh 失败')
      expect(engine.stateOf('dev-box').progress?.kind).toBe('upgrade')
    })

    it('startUpgradeRemote：互斥（op 在途拒绝第二个操作）与缺口令（SecretRequiredError）', async () => {
      makeEngine()
      await engine.save(
        saveRequest({
          target: {
            kind: 'direct',
            host: '10.0.0.5',
            port: null,
            user: null,
            auth: 'password',
            identityFile: null,
          },
          secret: 'pw',
          rememberSecret: false,
        }),
      )
      // 模拟宿主重启：同一 home 新引擎，内存口令丢失——升级同连接一样先要口令
      makeEngine()
      await engine.load()
      expect(() => engine.startUpgradeRemote('10-0-0-5')).toThrow(SecretRequiredError)
      // 互斥：op 在途时第二个升级被拒
      await connectToRunning(() => undefined)
      engine.startUpgradeRemote('dev-box')
      expect(() => engine.startUpgradeRemote('dev-box')).toThrow(BusyError)
      await waitFor(() => engine.stateOf('dev-box').op === null)
    })

    it('startRestartRemote：无版本漂移也显式重启（远端路由触发 + 完整连接回 running，op=restart）', async () => {
      const clock = fakeClock()
      let activeChecks = 0
      makeEngine({
        now: clock.now,
        respond: (command) => {
          const ready = deployReady(command)
          if (ready !== undefined) return ready
          if (command.includes('is-active')) {
            activeChecks += 1
            // 连接时单元复用；重启分支重启后走全新启动
            return activeChecks === 1
              ? { code: 0, stdout: 'reuse:4242\n', stderr: '' }
              : { code: 0, stdout: '', stderr: '' }
          }
          if (command.includes("grep -m1 '^dsh web: http'")) return launchResult()
          return undefined
        },
      })
      await engine.save(saveRequest())
      engine.startConnect('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      fake.calls.length = 0
      fake.instanceCalls.length = 0
      engine.startRestartRemote('dev-box')
      await waitFor(
        () => engine.stateOf('dev-box').phase === 'running' && engine.stateOf('dev-box').op === null,
      )
      // 版本相等不会触发版本判定的收敛——经远端 half 重启路由的显式触发是重启的
      // 唯一保证（远端本地 systemctl restart，不走 ssh）
      expect(fake.instanceCalls.some((call) => call.path.includes('/dsh-remote/restart-instance'))).toBe(true)
      expect(fake.calls.some((call) => call.command.includes('systemctl --user stop'))).toBe(false)
      const state = engine.stateOf('dev-box')
      expect(state.phase).toBe('running')
      expect(state.running).not.toBeNull()
      expect(state.progress?.kind).toBe('restart')
      expect(state.progress?.steps.map((step) => step.step)).toContain('restart-instance')
    })

    it('startRestartRemote：互斥（op 在途拒绝）与缺口令（SecretRequiredError）', async () => {
      makeEngine()
      await engine.save(
        saveRequest({
          target: {
            kind: 'direct',
            host: '10.0.0.5',
            port: null,
            user: null,
            auth: 'password',
            identityFile: null,
          },
          secret: 'pw',
          rememberSecret: false,
        }),
      )
      // 模拟宿主重启：同一 home 新引擎，内存口令丢失——重启同连接一样先要口令
      makeEngine()
      await engine.load()
      expect(() => engine.startRestartRemote('10-0-0-5')).toThrow(SecretRequiredError)
      // 互斥：op 在途时第二个重启被拒
      await connectToRunning(() => undefined)
      engine.startRestartRemote('dev-box')
      expect(() => engine.startRestartRemote('dev-box')).toThrow(BusyError)
      await waitFor(() => engine.stateOf('dev-box').op === null)
    })
  })
})
