import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/index'
import { InvalidRefNameError } from '../../src/actions'
import {
  ACTION_PATH,
  DIFF_PATH,
  FILES_PATH,
  LOG_PATH,
  REPOS_PATH,
  STATUS_PATH,
  SYNC_PATH,
  type GitCommitFiles,
  type GitLog,
  type GitRepoScan,
  type GitWorkingTree,
} from '../../src/shared'

const log = vi.hoisted(() => ({
  readGitLog: vi.fn(),
  readCommitFiles: vi.fn(),
  readSyncChanges: vi.fn(),
  readWorkingTree: vi.fn(),
}))
const actions = vi.hoisted(() => ({ runGitAction: vi.fn() }))
const fileDiff = vi.hoisted(() => ({ readFileDiff: vi.fn() }))
vi.mock('../../src/log', () => log)
vi.mock('../../src/diff', () => fileDiff)
vi.mock('../../src/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/actions')>()),
  ...actions,
}))

describe('Git 插件宿主路由', () => {
  let handlers: Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>
  let root: string

  async function request(
    data: unknown = { cwd: root },
    headers: Record<string, string | undefined> = {},
    method = 'POST',
    path: string = REPOS_PATH,
  ) {
    const result: { status: number; body: Record<string, unknown> } = { status: 0, body: {} }
    const req = {
      method,
      headers: { host: '127.0.0.1:19387', 'x-dsh-git': '1', ...headers },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify(data))
      },
    } as unknown as IncomingMessage
    const res = {
      writeHead(status: number) {
        result.status = status
      },
      end(bytes: Buffer) {
        result.body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
      },
    } as unknown as ServerResponse
    const handler = handlers.get(path)
    if (handler === undefined) throw new Error(`未注册 ${path}`)
    await handler(req, res)
    return result
  }

  beforeEach(async () => {
    vi.resetAllMocks()
    handlers = new Map()
    root = await mkdtemp(join(tmpdir(), 'dsh-git-host-'))
    apply({
      effect(callback: () => unknown) {
        callback()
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
    await rm(root, { recursive: true, force: true })
  })

  it('注册扫描、提交图、文件变更、同步差异、工作区状态、文件差异与写操作七条路由', () => {
    expect([...handlers.keys()]).toEqual([
      REPOS_PATH,
      LOG_PATH,
      FILES_PATH,
      SYNC_PATH,
      STATUS_PATH,
      DIFF_PATH,
      ACTION_PATH,
    ])
  })

  it('扫描路由返回目录下仓库', async () => {
    await mkdir(join(root, 'repo', '.git'), { recursive: true })
    await writeFile(join(root, 'repo', '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const { status, body } = await request()
    expect(status).toBe(200)
    const scan = body as unknown as GitRepoScan
    expect(scan.root).toBe(root)
    expect(scan.roots).toEqual([root])
    expect(scan.repos).toEqual([
      {
        root: join(root, 'repo'),
        name: 'repo',
        scanRoot: root,
        relPath: 'repo',
        kind: 'standard',
        branch: 'main',
      },
    ])
    expect(scan.truncated).toBe(false)
  })

  it('扫描路由并入额外根目录：跳过缺失目录、拒绝非绝对与非法列表', async () => {
    const cwd = join(root, 'cwd')
    const extra = join(root, 'extra')
    await mkdir(join(cwd, 'alpha', '.git'), { recursive: true })
    await writeFile(join(cwd, 'alpha', '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await mkdir(join(extra, 'beta', '.git'), { recursive: true })
    await writeFile(join(extra, 'beta', '.git', 'HEAD'), 'ref: refs/heads/dev\n')

    const { status, body } = await request({
      cwd,
      roots: [cwd, extra, join(root, 'missing')],
    })
    expect(status).toBe(200)
    const scan = body as unknown as GitRepoScan
    expect(scan.root).toBe(cwd)
    expect(scan.roots).toEqual([cwd, extra])
    expect(scan.repos.map((repo) => [repo.root, repo.scanRoot])).toEqual([
      [join(cwd, 'alpha'), cwd],
      [join(extra, 'beta'), extra],
    ])

    expect((await request({ cwd, roots: 'extra' })).status).toBe(400)
    expect((await request({ cwd, roots: [42] })).status).toBe(400)
    expect((await request({ cwd, roots: ['relative/dir'] })).status).toBe(400)
  })

  it('提交图路由校验目录与分页 / 筛选参数后透传读取', async () => {
    const done: GitLog = {
      commits: [],
      hasMore: false,
      head: null,
      refs: { branches: [], remotes: [], tags: [] },
    }
    log.readGitLog.mockResolvedValue(done)
    const { status, body } = await request(
      { repo: root, skip: 50, limit: 30, query: 'fix', ref: 'branch/main' },
      {},
      'POST',
      LOG_PATH,
    )
    expect(status).toBe(200)
    expect(body).toEqual(done)
    expect(log.readGitLog).toHaveBeenCalledWith(root, {
      skip: 50,
      limit: 30,
      query: 'fix',
      ref: 'branch/main',
    })

    expect((await request({ repo: root }, {}, 'POST', LOG_PATH)).status).toBe(200)
    expect(log.readGitLog).toHaveBeenLastCalledWith(root, {
      skip: undefined,
      limit: undefined,
      query: undefined,
      ref: undefined,
    })
    expect((await request({ repo: root, limit: 0 }, {}, 'POST', LOG_PATH)).status).toBe(400)
    expect((await request({ repo: root, limit: 'x' }, {}, 'POST', LOG_PATH)).status).toBe(400)
    expect((await request({ repo: root, skip: -1 }, {}, 'POST', LOG_PATH)).status).toBe(400)
    expect((await request({ repo: root, ref: 'main' }, {}, 'POST', LOG_PATH)).status).toBe(400)
    expect((await request({ repo: root, query: 42 }, {}, 'POST', LOG_PATH)).status).toBe(400)
    expect((await request({ repo: join(root, 'missing') }, {}, 'POST', LOG_PATH)).status).toBe(400)
    log.readGitLog.mockRejectedValue(new Error('git 不可用：PATH 中未找到 git 可执行文件'))
    const failed = await request({ repo: root }, {}, 'POST', LOG_PATH)
    expect(failed.status).toBe(500)
    expect(failed.body).toEqual({ error: 'git 不可用：PATH 中未找到 git 可执行文件' })
  })

  it('文件变更路由校验目录、hash 与可选 base 后透传读取', async () => {
    const done: GitCommitFiles = {
      hash: 'a1b2c3d',
      files: [{ path: 'src/a.ts', status: 'modified', added: 2, deleted: 1 }],
    }
    log.readCommitFiles.mockResolvedValue(done)
    const { status, body } = await request({ repo: root, hash: 'a1b2c3d' }, {}, 'POST', FILES_PATH)
    expect(status).toBe(200)
    expect(body).toEqual(done)
    expect(log.readCommitFiles).toHaveBeenCalledWith(root, 'a1b2c3d')

    expect(
      (await request({ repo: root, hash: 'a1b2c3d', base: '00ff11' }, {}, 'POST', FILES_PATH)).status,
    ).toBe(200)
    expect(log.readCommitFiles).toHaveBeenLastCalledWith(root, 'a1b2c3d', '00ff11')
    expect((await request({ repo: root }, {}, 'POST', FILES_PATH)).status).toBe(400)
    expect((await request({ repo: root, hash: 'zz' }, {}, 'POST', FILES_PATH)).status).toBe(400)
    expect((await request({ repo: root, hash: 42 }, {}, 'POST', FILES_PATH)).status).toBe(400)
    expect((await request({ repo: root, hash: 'a1b2c3d', base: 'x' }, {}, 'POST', FILES_PATH)).status).toBe(
      400,
    )
    expect(
      (await request({ repo: join(root, 'missing'), hash: 'a1b2c3d' }, {}, 'POST', FILES_PATH)).status,
    ).toBe(400)
  })

  it('同步差异路由校验 direction 与 upstream 后透传读取', async () => {
    const done: GitCommitFiles = { hash: 'a1b2c3d', base: '00ff11', files: [] }
    log.readSyncChanges.mockResolvedValue(done)
    const { status, body } = await request(
      { repo: root, direction: 'incoming', upstream: 'origin/main' },
      {},
      'POST',
      SYNC_PATH,
    )
    expect(status).toBe(200)
    expect(body).toEqual(done)
    expect(log.readSyncChanges).toHaveBeenCalledWith(root, { direction: 'incoming', upstream: 'origin/main' })
    expect(
      (await request({ repo: root, direction: 'both', upstream: 'origin/main' }, {}, 'POST', SYNC_PATH))
        .status,
    ).toBe(400)
    expect(
      (await request({ repo: root, direction: 'outgoing', upstream: '--force' }, {}, 'POST', SYNC_PATH))
        .status,
    ).toBe(400)
    expect((await request({ repo: root, direction: 'outgoing' }, {}, 'POST', SYNC_PATH)).status).toBe(400)
  })

  it('工作区状态路由校验目录后透传读取', async () => {
    const done: GitWorkingTree = {
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      files: [{ path: 'a.ts', staged: null, unstaged: 'M', untracked: false }],
    }
    log.readWorkingTree.mockResolvedValue(done)
    const { status, body } = await request({ repo: root }, {}, 'POST', STATUS_PATH)
    expect(status).toBe(200)
    expect(body).toEqual(done)
    expect(log.readWorkingTree).toHaveBeenCalledWith(root)

    expect((await request({ repo: join(root, 'missing') }, {}, 'POST', STATUS_PATH)).status).toBe(400)
  })

  it('文件差异路由校验相对路径与比较来源后读取差异', async () => {
    const done = { kind: 'text', oldText: 'old', newText: 'new' }
    fileDiff.readFileDiff.mockResolvedValue(done)
    const { status, body } = await request(
      {
        repo: root,
        path: 'src/a.ts',
        oldPath: 'src/b.ts',
        source: { kind: 'commit', hash: 'a1b2c3d', base: '00ff11' },
      },
      {},
      'POST',
      DIFF_PATH,
    )
    expect(status).toBe(200)
    expect(body).toEqual(done)
    expect(fileDiff.readFileDiff).toHaveBeenCalledWith(root, {
      path: 'src/a.ts',
      oldPath: 'src/b.ts',
      source: { kind: 'commit', hash: 'a1b2c3d', base: '00ff11' },
    })
    expect(
      (await request({ repo: root, path: 'a.ts', source: { kind: 'working' } }, {}, 'POST', DIFF_PATH))
        .status,
    ).toBe(200)
    expect(fileDiff.readFileDiff).toHaveBeenLastCalledWith(root, {
      path: 'a.ts',
      source: { kind: 'working' },
    })
    for (const path of ['', '../a.ts', '/a.ts', 'a/../b.ts', 'a//b.ts', 'a\0b.ts']) {
      expect(
        (await request({ repo: root, path, source: { kind: 'working' } }, {}, 'POST', DIFF_PATH)).status,
      ).toBe(400)
    }
    expect(
      (
        await request(
          {
            repo: root,
            path: 'a.ts',
            oldPath: '../b.ts',
            source: { kind: 'working' },
          },
          {},
          'POST',
          DIFF_PATH,
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await request(
          { repo: root, path: 'a.ts', source: { kind: 'branch', name: 'main' } },
          {},
          'POST',
          DIFF_PATH,
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await request(
          { repo: root, path: 'a.ts', source: { kind: 'commit', hash: 'zz' } },
          {},
          'POST',
          DIFF_PATH,
        )
      ).status,
    ).toBe(400)
    fileDiff.readFileDiff.mockRejectedValueOnce(new Error('git 读取失败'))
    const failed = await request(
      { repo: root, path: 'a.ts', source: { kind: 'working' } },
      {},
      'POST',
      DIFF_PATH,
    )
    expect(failed.status).toBe(500)
    expect(failed.body).toEqual({ error: 'git 读取失败' })
  })

  it('写操作路由按类型校验参数：合法即执行并返回 ok，输入错误 400，git 失败 500', async () => {
    const post = (action: unknown) => request({ repo: root, action }, {}, 'POST', ACTION_PATH)
    actions.runGitAction.mockResolvedValue(undefined)
    expect((await post({ type: 'checkoutDetached', hash: 'a1b2c3d' })).body).toEqual({ ok: true })
    expect(actions.runGitAction).toHaveBeenLastCalledWith(root, { type: 'checkoutDetached', hash: 'a1b2c3d' })
    expect((await post({ type: 'checkoutRef', ref: 'branch/dev' })).status).toBe(200)
    expect((await post({ type: 'checkoutRef', ref: 'remote/origin/dev' })).status).toBe(200)
    expect((await post({ type: 'checkoutRef', ref: 'tag/v1' })).status).toBe(200)
    expect((await post({ type: 'createBranch', name: 'feature/x', hash: 'a1b2c3d' })).status).toBe(200)
    expect((await post({ type: 'createTag', name: 'v2.0', hash: 'a1b2c3d' })).status).toBe(200)
    expect((await post({ type: 'cherryPick', hash: 'a1b2c3d' })).status).toBe(200)
    expect((await post({ type: 'deleteRef', ref: 'branch/old', force: false })).status).toBe(200)
    expect(actions.runGitAction).toHaveBeenLastCalledWith(root, {
      type: 'deleteRef',
      ref: 'branch/old',
      force: false,
    })
    // 非法输入：类型未知、哈希非十六进制、引用键命名空间不对、名称以 - 开头、缺 force
    expect((await post({ type: 'push' })).status).toBe(400)
    expect((await post({ type: 'checkoutDetached', hash: 'zz' })).status).toBe(400)
    expect((await post({ type: 'checkoutRef', ref: 'heads/main' })).status).toBe(400)
    expect((await post({ type: 'createBranch', name: '-x', hash: 'a1b2c3d' })).status).toBe(400)
    expect((await post({ type: 'deleteRef', ref: 'tag/v1' })).status).toBe(400)
    expect((await post(null)).status).toBe(400)
    // 名称不合引用规则（check-ref-format）是 400；其余 git 失败 500 带 stderr 首行
    actions.runGitAction.mockRejectedValueOnce(
      new InvalidRefNameError("fatal: 'a..b' is not a valid branch name"),
    )
    const invalid = await post({ type: 'createBranch', name: 'a..b', hash: 'a1b2c3d' })
    expect(invalid.status).toBe(400)
    expect(invalid.body).toEqual({ error: "fatal: 'a..b' is not a valid branch name" })
    actions.runGitAction.mockRejectedValueOnce(new Error("error: the branch 'dev' is not fully merged"))
    const failed = await post({ type: 'deleteRef', ref: 'branch/dev', force: false })
    expect(failed.status).toBe(500)
    expect(failed.body).toEqual({ error: "error: the branch 'dev' is not fully merged" })
  })

  it('拒绝跨站、错误协议标记和方法', async () => {
    expect((await request({ cwd: root }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await request({ cwd: root }, { 'x-dsh-git': undefined })).status).toBe(403)
    expect((await request({ cwd: root }, { 'x-dsh-git': '0' })).status).toBe(403)
    expect((await request({ cwd: root }, {}, 'GET')).status).toBe(403)
  })

  it('缺少 cwd、目录不存在或不是目录时返回 400', async () => {
    expect((await request({})).status).toBe(400)
    expect((await request({ cwd: join(root, 'missing') })).status).toBe(400)
    await writeFile(join(root, 'file.txt'), 'x')
    expect((await request({ cwd: join(root, 'file.txt') })).status).toBe(400)
  })

  it('无效 JSON 请求体返回 400', async () => {
    const result: { status: number; body: Record<string, unknown> } = { status: 0, body: {} }
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:19387', 'x-dsh-git': '1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('not json')
      },
    } as unknown as IncomingMessage
    const res = {
      writeHead(status: number) {
        result.status = status
      },
      end(bytes: Buffer) {
        result.body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
      },
    } as unknown as ServerResponse
    await handlers.get(REPOS_PATH)!(req, res)
    expect(result.status).toBe(400)
  })
})
