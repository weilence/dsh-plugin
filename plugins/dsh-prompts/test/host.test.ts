import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index'
import { FILE_PATH, SAVE_PATH, type AgentsFile } from '../src/shared'

interface Response {
  status: number
  body: Record<string, unknown>
}

const headers = { host: '127.0.0.1:19387', 'x-dsh-prompts': '1' }
const FILE_NAME = 'AGENTS.md'

describe('AGENTS.md 路由（全局档）', () => {
  let home: string
  let previousHome: string | undefined
  let handlers: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>
  let context: Parameters<typeof apply>[0]

  async function request(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    data?: unknown,
    extra = {},
  ): Promise<Response> {
    const handler = handlers.get(new URL(path, 'http://localhost').pathname)
    if (handler === undefined) throw new Error(`未注册路由：${path}`)
    const response: Response = { status: 0, body: {} }
    const req = {
      url: path,
      method,
      headers: { ...headers, ...extra },
      async *[Symbol.asyncIterator]() {
        if (data !== undefined) yield Buffer.from(JSON.stringify(data))
      },
    } as unknown as IncomingMessage
    const res = {
      writeHead(status: number) {
        response.status = status
      },
      end(payload: Buffer) {
        response.body = JSON.parse(payload.toString()) as Record<string, unknown>
      },
    } as unknown as ServerResponse
    await handler(req, res)
    return response
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-prompts-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    handlers = new Map()
    // context 不提供 systemPrompt 服务：插件若仍注册提示词段，这里会直接失败
    context = {
      effect(fn: () => unknown) {
        fn()
      },
      webServer: {
        host: '127.0.0.1',
        register(route: {
          path: string
          handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
        }) {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      },
    } as never
    apply(context)
  })

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  it('读取不存在的文件，新建与编辑形成完整往返', async () => {
    const empty = await request(`${FILE_PATH}?scope=global`)
    expect(empty.status).toBe(200)
    expect(empty.body).toMatchObject({
      scope: 'global',
      path: join(home, FILE_NAME),
      exists: false,
      content: '',
      revision: null,
    })

    const created = await request(SAVE_PATH, 'POST', {
      scope: 'global',
      content: '# 全局约定\n',
      revision: null,
    })
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ scope: 'global', exists: true, content: '# 全局约定\n' })
    expect(await readFile(join(home, FILE_NAME), 'utf8')).toBe('# 全局约定\n')

    const saved = await request(SAVE_PATH, 'POST', {
      scope: 'global',
      content: '第二版',
      revision: created.body.revision,
    })
    expect(saved.status).toBe(200)
    expect(saved.body.revision).not.toBe(created.body.revision)
    expect(await readFile(join(home, FILE_NAME), 'utf8')).toBe('第二版')
  })

  it('禁止用旧版本覆盖外部更新及重复创建', async () => {
    const created = (
      await request(SAVE_PATH, 'POST', {
        scope: 'global',
        content: '初始内容',
        revision: null,
      })
    ).body as unknown as AgentsFile
    await writeFile(join(home, FILE_NAME), '外部更新', 'utf8')
    expect(
      (await request(SAVE_PATH, 'POST', { scope: 'global', content: '覆盖', revision: created.revision }))
        .status,
    ).toBe(409)
    expect(
      (await request(SAVE_PATH, 'POST', { scope: 'global', content: '覆盖', revision: null })).status,
    ).toBe(409)
    expect(await readFile(join(home, FILE_NAME), 'utf8')).toBe('外部更新')
  })

  it('拒绝符号链接及读取失败时的误覆盖', async () => {
    const outside = join(home, 'other.md')
    await writeFile(outside, '外部内容', 'utf8')
    await symlink(outside, join(home, FILE_NAME))
    expect((await request(`${FILE_PATH}?scope=global`)).status).toBe(400)
    expect(
      (await request(SAVE_PATH, 'POST', { scope: 'global', content: '意外覆盖', revision: null })).status,
    ).toBe(400)
    expect(await readFile(outside, 'utf8')).toBe('外部内容')
  })

  it('拒绝跨站请求、无自定义头的写请求和畸形请求体', async () => {
    expect(
      (await request(`${FILE_PATH}?scope=global`, 'GET', undefined, { host: 'evil.example' })).status,
    ).toBe(403)
    expect(
      (
        await request(
          SAVE_PATH,
          'POST',
          { scope: 'global', content: 'x', revision: null },
          { 'sec-fetch-site': 'cross-site' },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await request(
          SAVE_PATH,
          'POST',
          { scope: 'global', content: 'x', revision: null },
          { 'x-dsh-prompts': undefined },
        )
      ).status,
    ).toBe(403)
    expect((await request(SAVE_PATH, 'POST', { scope: 'global', content: 'x' })).status).toBe(400)
    expect((await request(SAVE_PATH, 'POST', { scope: 'global', content: 123, revision: null })).status).toBe(
      400,
    )
    expect((await request(SAVE_PATH, 'POST', { content: 'x', revision: null })).status).toBe(400)
    expect((await request(SAVE_PATH, 'POST', { scope: 'other', content: 'x', revision: null })).status).toBe(
      400,
    )
    expect((await request(`${FILE_PATH}?scope=other`)).status).toBe(400)
  })
})

describe('AGENTS.md 路由（工作区档）', () => {
  let home: string
  let workspace: string
  let previousHome: string | undefined
  let handlers: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>

  async function request(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    data?: unknown,
    extra = {},
  ): Promise<Response> {
    const handler = handlers.get(new URL(path, 'http://localhost').pathname)
    if (handler === undefined) throw new Error(`未注册路由：${path}`)
    const response: Response = { status: 0, body: {} }
    const req = {
      url: path,
      method,
      headers: { ...headers, ...extra },
      async *[Symbol.asyncIterator]() {
        if (data !== undefined) yield Buffer.from(JSON.stringify(data))
      },
    } as unknown as IncomingMessage
    const res = {
      writeHead(status: number) {
        response.status = status
      },
      end(payload: Buffer) {
        response.body = JSON.parse(payload.toString()) as Record<string, unknown>
      },
    } as unknown as ServerResponse
    await handler(req, res)
    return response
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-prompts-workspace-'))
    workspace = join(home, 'project')
    await mkdir(workspace)
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(home, 'dsh-home')
    handlers = new Map()
    apply({
      effect(fn: () => unknown) {
        fn()
      },
      webServer: {
        host: '127.0.0.1',
        register(route: {
          path: string
          handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
        }) {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      },
    } as never)
  })

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  const workspaceQuery = (): string => `?scope=workspace&cwd=${encodeURIComponent(workspace)}`

  it('按 cwd 定位文件，新建与编辑形成完整往返且受冲突保护', async () => {
    const empty = await request(FILE_PATH + workspaceQuery())
    expect(empty.status).toBe(200)
    expect(empty.body).toMatchObject({
      scope: 'workspace',
      path: join(workspace, FILE_NAME),
      exists: false,
      revision: null,
    })

    const created = await request(SAVE_PATH, 'POST', {
      scope: 'workspace',
      cwd: workspace,
      content: '# 项目约定\n',
      revision: null,
    })
    expect(created.status).toBe(200)
    expect(await readFile(join(workspace, FILE_NAME), 'utf8')).toBe('# 项目约定\n')

    // 全局档未被动过：工作区档的读写互不影响
    expect(await pathExists(join(process.env.DSH_HOME ?? ''), FILE_NAME)).toBe(false)

    await writeFile(join(workspace, FILE_NAME), '外部更新', 'utf8')
    const stale = (created.body as unknown as AgentsFile).revision
    expect(
      (
        await request(SAVE_PATH, 'POST', {
          scope: 'workspace',
          cwd: workspace,
          content: '覆盖',
          revision: stale,
        })
      ).status,
    ).toBe(409)
    expect(await readFile(join(workspace, FILE_NAME), 'utf8')).toBe('外部更新')
  })

  it('拒绝非绝对路径、不存在的目录与文件路径形态的 cwd', async () => {
    const plainFile = join(home, 'plain.md')
    await writeFile(plainFile, 'x', 'utf8')
    expect((await request(`${FILE_PATH}?scope=workspace`)).status).toBe(400)
    expect((await request(`${FILE_PATH}?scope=workspace&cwd=relative/path`)).status).toBe(400)
    expect(
      (await request(`${FILE_PATH}?scope=workspace&cwd=${encodeURIComponent(join(home, 'missing'))}`)).status,
    ).toBe(409)
    expect((await request(`${FILE_PATH}?scope=workspace&cwd=${encodeURIComponent(plainFile)}`)).status).toBe(
      400,
    )
    // 写侧同样拒绝：不落任何盘
    expect(
      (
        await request(SAVE_PATH, 'POST', {
          scope: 'workspace',
          cwd: join(home, 'missing'),
          content: 'x',
          revision: null,
        })
      ).status,
    ).toBe(409)
    expect(await pathExists(home, 'missing')).toBe(false)
  })

  async function pathExists(dir: string, name: string): Promise<boolean> {
    try {
      await stat(join(dir, name))
      return true
    } catch {
      return false
    }
  }
})
