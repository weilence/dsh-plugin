// host 路由：假 ctx/webServer 上的路由集成往返——守卫（Host / sec-fetch /
// method）、state / local-rows 读取（临时目录两层 patch）、save 校验、
// 操作触发的 404/409/400 语义。

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyWithEngine } from '../../src/index'
import { RemoteEngine } from '../../src/engine'
import { foldSkillDigest } from '../../src/localenv'
import { mcpSignature } from '../../src/shared'

function postReq(
  body: unknown,
  headers: Record<string, string | string[] | undefined>,
  url = '/',
): IncomingMessage {
  const payload = Buffer.from(JSON.stringify(body))
  return {
    headers,
    method: 'POST',
    url,
    async *[Symbol.asyncIterator]() {
      yield payload
    },
  } as unknown as IncomingMessage
}

interface CapturedResponse {
  status: number
  body: Record<string, unknown>
}

function fakeRes(): { res: ServerResponse; done: Promise<CapturedResponse> } {
  const captured: CapturedResponse = { status: 0, body: {} }
  const res = {
    writeHead(status: number) {
      captured.status = status
    },
    end(payload?: Buffer) {
      try {
        captured.body = JSON.parse((payload ?? Buffer.alloc(0)).toString('utf8')) as Record<string, unknown>
      } catch {
        captured.body = {}
      }
    },
  } as unknown as ServerResponse
  return { res, done: Promise.resolve(captured) }
}

interface Harness {
  home: string
  profileDir: string
  homeDir: string
  engine: RemoteEngine
  request(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<CapturedResponse>
  requestRaw(path: string, bytes: Buffer): Promise<CapturedResponse>
}

async function makeHarness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-remote-test-'))
  const profileDir = join(root, 'profiles', 'web')
  const homeDir = join(root, 'home')
  await mkdir(profileDir, { recursive: true })
  await mkdir(homeDir, { recursive: true })
  await writeFile(
    join(profileDir, 'cordis.patch.yml'),
    [
      '# 本机 profile 层',
      '- insert:',
      '    - id: dsh-mcp',
      "      name: '@weilence/dsh-mcp'",
      '- insert:',
      '    - id: registry-plugin',
      "      name: 'some-registry-plugin'",
      '',
    ].join('\n'),
    'utf8',
  )
  // MCP 行：官方行插件的 mcp-server-* insert 行（home 层；条目名 = serverName）
  await writeFile(
    join(homeDir, 'cordis.patch.yml'),
    [
      '- insert:',
      '    - id: mcp-server-demo',
      "      name: '@deepseek-ai/dsh-mcp-manager/server'",
      '      config:',
      '        serverName: demo',
      '        transport: stdio',
      '        command: npx',
      '        args: [-y, pkg]',
      '',
    ].join('\n'),
    'utf8',
  )
  // 层 package.json：link spec（本地）与 semver spec（registry）各一；registry 实体
  // 造在层内 node_modules 下（pnpm 的 symlink 场景在真仓验证，这里用真目录）
  const linkedRoot = join(root, 'linked-plugin')
  await mkdir(join(linkedRoot), { recursive: true })
  await writeFile(
    join(linkedRoot, 'package.json'),
    JSON.stringify({ name: '@weilence/dsh-mcp', version: '2.0.0' }),
    'utf8',
  )
  const registryRoot = join(profileDir, 'node_modules', 'some-registry-plugin')
  await mkdir(registryRoot, { recursive: true })
  await writeFile(
    join(registryRoot, 'package.json'),
    JSON.stringify({ name: 'some-registry-plugin', version: '1.4.2' }),
    'utf8',
  )
  // 自身插件（scoped）：进同步清单（本地 link 形态，可强制重推 + 装毕重启生效）
  const selfRoot = join(root, 'dsh-remote-self')
  await mkdir(selfRoot, { recursive: true })
  await writeFile(
    join(selfRoot, 'package.json'),
    JSON.stringify({ name: '@weilence/dsh-remote', version: '0.1.0' }),
    'utf8',
  )
  await writeFile(
    join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      dependencies: {
        '@weilence/dsh-mcp': `link:${linkedRoot.replaceAll('\\', '/')}`,
        '@weilence/dsh-remote': `link:${selfRoot.replaceAll('\\', '/')}`,
        'some-registry-plugin': '^1.4.0',
      },
      // bundles 激活清单是本机插件的主要登记处（@deepseek-ai/* 平台包应被过滤；
      // 与 patch 行同名的按 patch 行去重；scoped 自身不再被剔除）
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@weilence/dsh-mcp',
            '@weilence/dsh-remote',
            'extra-bundle-plugin',
          ],
        },
      },
    }),
    'utf8',
  )
  const registrations = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>()
  const ctx = {
    effect: (register: () => unknown) => register(),
    webServer: {
      host: '127.0.0.1',
      register(options: {
        path: string
        handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
      }) {
        registrations.set(options.path, options.handler)
        return () => registrations.delete(options.path)
      },
    },
    get: (name: string): unknown => {
      if (name === 'profileContext') {
        return { name: 'web', patchPath: join(profileDir, 'cordis.patch.yml'), home: homeDir }
      }
      return undefined
    },
  }
  const engine = new RemoteEngine({
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    instanceReachable: async () => true,
    healthCheck: async () => true,
    instanceVersion: async () => ({ ok: true, dsh: '0.1.7-rc.2', plugin: '0.1.0' }),
    callGateway: async () => ({ ok: true as const, value: { application: 'applied' } }),
    gatewayStreamFirst: async () => ({ ok: false as const, code: 'gateway-stream', message: '测试未提供' }),
    instanceRoute: async () => ({ status: 404, json: null, text: 'not found' }),
    collectSkillFiles: async () => [],
    readFileBytes: async () => new Uint8Array(),
    pushFile: async () => {},
    readLocalLayers: async () => [],
    scanSkills: async () => [],
    currentDshVersion: async () => '0.1.7-rc.2',
    localPluginVersion: '0.1.0',
    packPlugin: async () => ({ path: 'C:/tmp/x.tgz', fileName: 'weilence-dsh-remote-0.1.0.tgz' }),
    packPackage: async () => ({ path: 'C:/tmp/y.tgz', fileName: 'packed-1.0.0.tgz' }),
    readPrompt: async () => null,
    homeDir: root,
    now: () => '2027-01-01T00:00:00.000Z',
    delay: async () => {},
  })
  applyWithEngine(ctx as never, engine)
  const request = async (
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) => {
    const handler = registrations.get(path)
    if (handler === undefined) throw new Error(`no handler for ${path}`)
    const headers = { host: '127.0.0.1:19387', ...extraHeaders }
    const { res, done } = fakeRes()
    const req =
      method === 'GET'
        ? ({ headers, method, url: path } as unknown as IncomingMessage)
        : postReq(body, headers, path)
    await handler(req, res)
    return done
  }
  const requestRaw = async (path: string, bytes: Buffer): Promise<CapturedResponse> => {
    const handler = registrations.get(path.split('?')[0]!)
    if (handler === undefined) throw new Error(`no handler for ${path}`)
    const headers = { host: '127.0.0.1:19387' }
    const { res, done } = fakeRes()
    const req = {
      headers,
      method: 'POST',
      url: path,
      async *[Symbol.asyncIterator]() {
        yield bytes
      },
    } as unknown as IncomingMessage
    await handler(req, res)
    return done
  }
  return {
    home: root,
    profileDir,
    homeDir,
    engine,
    request,
    requestRaw,
  }
}

describe('dsh-remote 路由', () => {
  let harness: Harness
  let savedHomeEnv: string | undefined
  let savedAgentsEnv: string | undefined

  beforeEach(async () => {
    harness = await makeHarness()
    // 远端 half 的同步路由按 dshHomePath() 定位写入目标——测试重定向到临时根
    savedHomeEnv = process.env.DSH_HOME
    savedAgentsEnv = process.env.DSH_AGENTS_HOME
    process.env.DSH_HOME = harness.home
    process.env.DSH_AGENTS_HOME = join(harness.home, 'agents')
  })

  afterEach(async () => {
    // Windows 上句柄延迟释放会让目录删除报 ENOTEMPTY——以重试补偿
    await rm(harness.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    if (savedHomeEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHomeEnv
    if (savedAgentsEnv === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = savedAgentsEnv
    vi.restoreAllMocks()
  })

  it('GET /dsh-remote/state：空连接库 + 本机环境', async () => {
    const response = await harness.request('GET', '/dsh-remote/state')
    expect(response.status).toBe(200)
    expect(response.body.env).toMatchObject({ profileName: 'web', ssh: true })
    expect(response.body.connections).toEqual([])
  })

  it('GET /dsh-remote/local-rows：MCP 行与插件行分层标注 + 安装形态定位 + 全局指令行', async () => {
    const promptText = '# 全局指令\n'
    await writeFile(join(harness.homeDir, 'AGENTS.md'), promptText, 'utf8')
    const response = await harness.request('GET', '/dsh-remote/local-rows')
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ available: true })
    const rows = response.body as unknown as {
      mcpRows: { name: string; summary: string; signature: string }[]
      pluginRows: {
        id: string
        name: string
        install: string
        version: string | null
      }[]
    }
    // 签名 = 行配置的规范化 JSON（键序无关），弹窗与引擎的同一判等输入
    expect(rows.mcpRows[0]).toMatchObject({ name: 'demo', summary: 'npx -y pkg' })
    expect(rows.mcpRows[0]?.signature).toBe(
      mcpSignature({ serverName: 'demo', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'] }),
    )
    expect(rows.pluginRows.map((row) => row.name)).toEqual([
      '@weilence/dsh-mcp',
      '@weilence/dsh-remote',
      'extra-bundle-plugin',
      'some-registry-plugin',
    ])
    // link spec → 本地（root 为 spec 目标）；semver spec → registry（root 为层内 node_modules）
    expect(rows.pluginRows[0]).toMatchObject({ install: 'local', version: '2.0.0' })
    // 自身（scoped）进清单：link 形态，可强制重推（装毕重启实例生效）
    expect(rows.pluginRows[1]).toMatchObject({ install: 'local', version: '0.1.0' })
    // bundles 补充行：无实体 → registry 形态、version null
    expect(rows.pluginRows[2]).toMatchObject({ install: 'registry', version: null })
    expect(rows.pluginRows[3]).toMatchObject({ install: 'registry', version: '1.4.2' })
    // 全局指令文件行：profileContext.home 下的 AGENTS.md，摘要为内容 sha256
    expect(response.body).toMatchObject({
      promptRow: {
        path: join(harness.homeDir, 'AGENTS.md'),
        digest: createHash('sha256').update(promptText).digest('hex'),
      },
    })
  })

  it('POST /dsh-remote/save：新建 + 校验失败 400', async () => {
    const created = await harness.request('POST', '/dsh-remote/save', {
      label: '开发机',
      target: { kind: 'alias', alias: 'dev-box' },
      rememberSecret: false,
    })
    expect(created.status).toBe(200)
    expect(created.body).toEqual({ id: 'dev-box' })

    const invalid = await harness.request('POST', '/dsh-remote/save', {
      label: '',
      target: { kind: 'alias', alias: 'x' },
      rememberSecret: false,
    })
    expect(invalid.status).toBe(400)
  })

  it('GET /dsh-remote/ssh-hosts：返回 ssh config 路径与主机清单形状', async () => {
    const response = await harness.request('GET', '/dsh-remote/ssh-hosts')
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      path: expect.stringContaining('.ssh'),
      exists: expect.any(Boolean),
      hosts: expect.any(Array),
    })
  })

  it('POST /dsh-remote/test 与 /secret：无状态探针、缺口令 409、现场补录只进内存', async () => {
    const target = {
      kind: 'direct',
      host: '10.0.0.5',
      port: null,
      user: null,
      auth: 'password',
      identityFile: null,
    }
    const created = await harness.request('POST', '/dsh-remote/save', {
      label: '密码机',
      target,
      secret: 'pw',
      rememberSecret: false,
    })
    expect(created.status).toBe(200)
    const id = (created.body as unknown as { id: string }).id

    // 表单没带口令、连接也没有（会话口令属于另一次请求的内存态）→ 409
    expect((await harness.request('POST', '/dsh-remote/test', { target })).status).toBe(409)
    expect((await harness.request('POST', '/dsh-remote/test', { target, secret: 'pw' })).status).toBe(200)

    expect((await harness.request('POST', '/dsh-remote/secret', { id: 'nope', secret: 'pw' })).status).toBe(
      404,
    )
    expect((await harness.request('POST', '/dsh-remote/secret', { id, secret: '' })).status).toBe(400)
    expect((await harness.request('POST', '/dsh-remote/secret', { id, secret: 'pw' })).status).toBe(200)

    const state = await harness.request('GET', '/dsh-remote/state')
    const rows = (state.body as unknown as { connections: { secretState: string }[] }).connections
    expect(rows[0]?.secretState).toBe('session')
    expect((await harness.request('POST', '/dsh-remote/test', { id, target })).status).toBe(200)
    // 口令值绝不出现在任何响应里
    expect(JSON.stringify(state.body)).not.toContain('"pw"')
  })

  it('POST 操作路由：未知 id 404、缺 id 400、坏 kind 400、合法触发 200', async () => {
    await harness.request('POST', '/dsh-remote/save', {
      label: '开发机',
      target: { kind: 'alias', alias: 'dev-box' },
      rememberSecret: false,
    })

    expect((await harness.request('POST', '/dsh-remote/connect', { id: 'nope' })).status).toBe(404)
    expect((await harness.request('POST', '/dsh-remote/connect', {})).status).toBe(400)
    // 手动升级远端：与 connect 同构（未知 id 404、缺 id 400、合法触发 200）
    expect((await harness.request('POST', '/dsh-remote/upgrade', { id: 'nope' })).status).toBe(404)
    expect((await harness.request('POST', '/dsh-remote/upgrade', {})).status).toBe(400)
    expect((await harness.request('POST', '/dsh-remote/upgrade', { id: 'dev-box' })).status).toBe(200)
    // 手动重启实例：与 upgrade 同构（未知 id 404、缺 id 400、合法触发 200）
    expect((await harness.request('POST', '/dsh-remote/restart', { id: 'nope' })).status).toBe(404)
    expect((await harness.request('POST', '/dsh-remote/restart', {})).status).toBe(400)
    expect((await harness.request('POST', '/dsh-remote/restart', { id: 'dev-box' })).status).toBe(200)
    const inventory = await harness.request('POST', '/dsh-remote/remote-inventory', { id: 'dev-box' })
    expect(inventory.status).toBe(200)
    // 同步域事实全挂在运行中的实例上：实例未运行 → 四类全部 null（无法比对
    // 降级，不阻断同步），且不经 ssh（假 exec 未被触及）
    expect(inventory.body).toEqual({
      skills: { 'user-dsh': null, 'user-agents': null },
      mcp: null,
      plugins: null,
      prompts: null,
    })
    expect((await harness.request('POST', '/dsh-remote/sync', { id: 'dev-box', kind: 'other' })).status).toBe(
      400,
    )
    // 勾选清单随请求直传：缺 names / 非字符串数组拒绝
    expect(
      (await harness.request('POST', '/dsh-remote/sync', { id: 'dev-box', kind: 'skills' })).status,
    ).toBe(400)
    expect(
      (await harness.request('POST', '/dsh-remote/sync', { id: 'dev-box', kind: 'skills', names: [1] }))
        .status,
    ).toBe(400)
    const fired = await harness.request('POST', '/dsh-remote/sync', {
      id: 'dev-box',
      kind: 'skills',
      names: [],
    })
    expect(fired.status).toBe(200)
    expect(fired.body).toMatchObject({ started: true })
  })

  it('跨站 sec-fetch 与错误 Host 头拒绝 403', async () => {
    expect(
      (
        await harness.request(
          'POST',
          '/dsh-remote/save',
          { label: 'x', target: { kind: 'alias', alias: 'x' }, rememberSecret: false },
          { 'sec-fetch-site': 'cross-site' },
        )
      ).status,
    ).toBe(403)
    expect(
      (await harness.request('GET', '/dsh-remote/state', undefined, { host: 'evil.example:1' })).status,
    ).toBe(403)
    expect((await harness.request('POST', '/dsh-remote/state', {})).status).toBe(403)
  })

  // ===== 远端 half 的同步路由（引擎经实例栅栏调用；写入目标重定向到临时 DSH_HOME） =====

  it('远端 half 路由：sync-facts 返回 skills 两根摘要与全局指令摘要', async () => {
    const skills = join(harness.home, 'skills')
    await mkdir(join(skills, 'demo-dir'), { recursive: true })
    await writeFile(join(skills, 'demo-dir', 'SKILL.md'), '# demo', 'utf8')
    const agents = join(harness.home, 'agents', 'skills')
    await mkdir(agents, { recursive: true })
    await writeFile(join(agents, 'single.md'), '# single', 'utf8')
    await writeFile(join(harness.homeDir, 'AGENTS.md'), '# 全局指令\n', 'utf8')

    const response = await harness.request('POST', '/dsh-remote/sync-facts', {})
    expect(response.status).toBe(200)
    const demoHash = createHash('sha256').update('# demo').digest('hex')
    const singleHash = createHash('sha256').update('# single').digest('hex')
    expect(response.body).toEqual({
      skills: {
        'user-dsh': [
          { name: 'demo-dir', digest: foldSkillDigest([{ path: 'demo-dir/SKILL.md', hash: demoHash }]) },
        ],
        'user-agents': [
          { name: 'single', digest: foldSkillDigest([{ path: 'single.md', hash: singleHash }]) },
        ],
      },
      prompts: { exists: true, digest: createHash('sha256').update('# 全局指令\n').digest('hex') },
    })
  })

  it('远端 half 路由：sync-skills 按技能清目录后整体重写（同名单文件一并清）', async () => {
    const skills = join(harness.home, 'skills')
    await mkdir(join(skills, 'demo', 'sub'), { recursive: true })
    await writeFile(join(skills, 'demo', 'OLD.md'), 'old', 'utf8')
    await writeFile(join(skills, 'demo', 'sub', 'junk.txt'), 'junk', 'utf8')
    await writeFile(`${join(skills, 'demo.md')}`, 'old single', 'utf8')

    const response = await harness.request('POST', '/dsh-remote/sync-skills', {
      root: 'user-dsh',
      entries: [
        {
          name: 'demo',
          files: [{ path: 'demo/SKILL.md', contentBase64: Buffer.from('new body').toString('base64') }],
        },
      ],
    })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ written: 1 })
    expect(await readFile(join(skills, 'demo', 'SKILL.md'), 'utf8')).toBe('new body')
    // 覆盖 = 该技能整体替换：旧文件、子目录与同名单文件都清掉
    await expect(readFile(join(skills, 'demo', 'OLD.md'), 'utf8')).rejects.toThrow()
    await expect(readFile(join(skills, 'demo', 'sub', 'junk.txt'), 'utf8')).rejects.toThrow()
    await expect(readFile(`${join(skills, 'demo.md')}`, 'utf8')).rejects.toThrow()
  })

  it('远端 half 路由：sync-skills 拒绝越根路径与坏技能名', async () => {
    const traversal = await harness.request('POST', '/dsh-remote/sync-skills', {
      root: 'user-dsh',
      entries: [{ name: 'demo', files: [{ path: '../escape.md', contentBase64: '' }] }],
    })
    expect(traversal.status).toBe(400)
    const badName = await harness.request('POST', '/dsh-remote/sync-skills', {
      root: 'user-dsh',
      entries: [{ name: '../escape', files: [{ path: 'demo/SKILL.md', contentBase64: '' }] }],
    })
    expect(badName.status).toBe(400)
  })

  it('远端 half 路由：sync-prompt 原子写远端 AGENTS.md', async () => {
    const response = await harness.request('POST', '/dsh-remote/sync-prompt', { content: '# 新全局指令\n' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ written: true })
    expect(await readFile(join(harness.homeDir, 'AGENTS.md'), 'utf8')).toBe('# 新全局指令\n')
  })

  it('远端 half 路由：payload 上传落盘并清同包其他版本（相似名包不误删）', async () => {
    const payloadDir = join(harness.home, 'dsh-remote', 'payload')
    await mkdir(payloadDir, { recursive: true })
    await writeFile(join(payloadDir, 'weilence-x-0.9.0.tgz'), 'old', 'utf8')
    // 前缀相似但版本段不是数字：不误删（镜像旧 ssh find 的 `-name '<pkg>-[0-9]*.tgz'` 口径）
    await writeFile(join(payloadDir, 'weilence-x-extra-2.0.0.tgz'), 'similar', 'utf8')

    const response = await harness.requestRaw(
      '/dsh-remote/payload?name=weilence-x-1.0.0.tgz&pkg=weilence-x',
      Buffer.from('new tgz bytes'),
    )
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ written: true, removed: 1 })
    expect(await readFile(join(payloadDir, 'weilence-x-1.0.0.tgz'), 'utf8')).toBe('new tgz bytes')
    await expect(readFile(join(payloadDir, 'weilence-x-0.9.0.tgz'), 'utf8')).rejects.toThrow()
    expect(await readFile(join(payloadDir, 'weilence-x-extra-2.0.0.tgz'), 'utf8')).toBe('similar')
  })

  it('远端 half 路由：restart-instance 先应答（重启由远端本地触发，不经 ssh）', async () => {
    const response = await harness.request('POST', '/dsh-remote/restart-instance', {})
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ restarting: true })
  })
})
