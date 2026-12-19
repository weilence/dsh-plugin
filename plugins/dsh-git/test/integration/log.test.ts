import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCommitFiles, readGitLog, readSyncChanges } from '../../src/log'

const exec = promisify(execFile)
let root: string

async function git(dir: string, ...args: string[]): Promise<void> {
  await exec('git', ['-C', dir, ...args], { env: gitEnv() })
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Li Lei',
    GIT_AUTHOR_EMAIL: 'lilei@example.com',
    GIT_COMMITTER_NAME: 'Li Lei',
    GIT_COMMITTER_EMAIL: 'lilei@example.com',
  }
}

async function commit(dir: string, date: string, subject: string, author = 'Li Lei'): Promise<void> {
  await exec('git', ['-C', dir, 'commit', '--allow-empty', '-m', subject], {
    env: {
      ...gitEnv(),
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_NAME: author,
      GIT_COMMITTER_NAME: author,
    },
  })
}

/** 建一个带分叉与合并的仓库：main 上 init → main work，feature 上 add feature，合并为 merge feature，并打标签、建远端跟踪分支。 */
async function buildForkedRepo(): Promise<string> {
  const repo = join(root, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-b', 'main')
  await commit(repo, '2023-11-14T12:00:00+00:00', 'init')
  await git(repo, 'checkout', '-b', 'feature')
  await commit(repo, '2023-11-14T12:01:00+00:00', 'add feature', 'Han Meimei')
  await git(repo, 'checkout', 'main')
  await commit(repo, '2023-11-14T12:02:00+00:00', 'main work')
  await git(repo, 'merge', '--no-ff', 'feature', '-m', 'merge feature')
  await git(repo, 'tag', 'v1.0.0')
  await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  return repo
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-git-log-'))
})

afterEach(async () => {
  // Windows 上刚退出的 git 子进程的 cwd 句柄释放有滞后（杀软扫描也会短暂持有），
  // rm 会偶发 EBUSY；maxRetries 内建重试恰好覆盖，POSIX 无错误时不触发——同一写法两平台一致
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('git log 读取', () => {
  it('拓扑序返回提交与父链接，合并 HEAD 分支、远端与标签；head 与 refs 随页返回', async () => {
    const repo = await buildForkedRepo()
    const log = await readGitLog(repo, { limit: 500 })
    expect(log.hasMore).toBe(false)
    expect(log.commits).toHaveLength(4)
    expect(log.commits.map((entry) => entry.subject)).toEqual([
      'merge feature',
      'add feature',
      'main work',
      'init',
    ])

    const merge = log.commits[0]!
    expect(merge.parents).toHaveLength(2)
    expect(merge.headBranch).toBe('main')
    expect(merge.branches).toEqual(['main'])
    expect(merge.remotes).toEqual(['origin/main'])
    expect(merge.tags).toEqual(['v1.0.0'])
    expect(merge.authorName).toBe('Li Lei')
    expect(merge.authorEmail).toBe('lilei@example.com')
    // merge 未固定日期，作者时间为执行时刻，晚于最后一个固定日期提交
    expect(merge.timestamp).toBeGreaterThan(Math.round(Date.parse('2023-11-14T12:02:00Z') / 1000))

    const feature = log.commits.find((entry) => entry.subject === 'add feature')!
    expect(feature.branches).toEqual(['feature'])
    expect(feature.authorName).toBe('Han Meimei')

    const init = log.commits.at(-1)!
    expect(init.parents).toEqual([])
    expect(init.timestamp).toBe(Math.round(Date.parse('2023-11-14T12:00:00Z') / 1000))

    const head = (await exec('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim()
    expect(log.head).toBe(head)
    expect(log.refs).toEqual({ branches: ['feature', 'main'], remotes: ['origin/main'], tags: ['v1.0.0'] })
  })

  it('分页：limit 截断置 hasMore，skip 跳过已加载的提交；空仓库返回空列表且 head 为 null', async () => {
    const repo = join(root, 'repo')
    await mkdir(repo)
    await git(repo, 'init', '-b', 'main')
    await expect(readGitLog(repo, { limit: 500 })).resolves.toEqual({
      commits: [],
      hasMore: false,
      head: null,
      refs: { branches: [], remotes: [], tags: [] },
    })

    await commit(repo, '2023-11-14T12:00:00+00:00', 'one')
    await commit(repo, '2023-11-14T12:01:00+00:00', 'two')
    await commit(repo, '2023-11-14T12:02:00+00:00', 'three')
    const first = await readGitLog(repo, { limit: 2 })
    expect(first.commits.map((entry) => entry.subject)).toEqual(['three', 'two'])
    expect(first.hasMore).toBe(true)
    const second = await readGitLog(repo, { skip: 2, limit: 2 })
    expect(second.commits.map((entry) => entry.subject)).toEqual(['one'])
    expect(second.hasMore).toBe(false)
    const all = await readGitLog(repo, { skip: 1, limit: 500 })
    expect(all.commits.map((entry) => entry.subject)).toEqual(['two', 'one'])
    expect(all.hasMore).toBe(false)
  })

  it('搜索：固定字符串匹配提交信息或作者，不区分大小写；引用筛选只看该引用的祖先链', async () => {
    const repo = await buildForkedRepo()
    const bySubject = await readGitLog(repo, { query: 'FEATURE', limit: 500 })
    expect(bySubject.commits.map((entry) => entry.subject).sort()).toEqual(['add feature', 'merge feature'])
    const byAuthor = await readGitLog(repo, { query: 'han mei', limit: 500 })
    expect(byAuthor.commits.map((entry) => entry.subject)).toEqual(['add feature'])
    // 正则元字符按字面匹配，不当正则解释
    expect((await readGitLog(repo, { query: 'feat.re', limit: 500 })).commits).toHaveLength(0)
    expect((await readGitLog(repo, { query: '   ', limit: 500 })).commits).toHaveLength(4)

    const onFeature = await readGitLog(repo, { ref: 'branch/feature', limit: 500 })
    expect(onFeature.commits.map((entry) => entry.subject)).toEqual(['add feature', 'init'])
    const onTag = await readGitLog(repo, { ref: 'tag/v1.0.0', limit: 500 })
    expect(onTag.commits).toHaveLength(4)
    // 引用筛选与搜索叠加
    const both = await readGitLog(repo, { ref: 'branch/feature', query: 'init', limit: 500 })
    expect(both.commits.map((entry) => entry.subject)).toEqual(['init'])
  })

  it('非 git 目录报错保留 git 的原因', async () => {
    const dir = join(root, 'plain')
    await mkdir(dir)
    await expect(readGitLog(dir, { limit: 500 })).rejects.toThrow(/not a git repository/i)
  })

  it('读取单个提交的文件变更：状态、行数、重命名与二进制', async () => {
    const repo = join(root, 'files-repo')
    await mkdir(repo)
    await git(repo, 'init', '-b', 'main')
    await writeFile(join(repo, 'OLDFILE.md'), 'one\ntwo\nthree\n')
    await writeFile(join(repo, 'BINFILE.bin'), '\x00\x01\x02')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:00:00+00:00', 'root')

    const rootFiles = await readCommitFiles(repo, 'HEAD')
    expect(rootFiles).toEqual({ hash: 'HEAD', files: expect.any(Array) })
    expect(rootFiles.files).toHaveLength(2)
    expect(rootFiles.files).toContainEqual({ path: 'OLDFILE.md', status: 'added', added: 3, deleted: 0 })
    expect(rootFiles.files).toContainEqual({ path: 'BINFILE.bin', status: 'added' })

    await git(repo, 'mv', 'OLDFILE.md', 'NEWFILE.md')
    await writeFile(join(repo, 'NEWFILE.md'), 'one\ntwo\nthree\nfour\n')
    await writeFile(join(repo, 'CFILE.txt'), 'new\n')
    await rm(join(repo, 'BINFILE.bin'))
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:01:00+00:00', 'changes')

    const changeFiles = await readCommitFiles(repo, 'HEAD')
    expect(changeFiles.files).toHaveLength(3)
    expect(changeFiles.files).toContainEqual({
      path: 'NEWFILE.md',
      oldPath: 'OLDFILE.md',
      status: 'renamed',
      added: 1,
      deleted: 0,
    })
    expect(changeFiles.files).toContainEqual({ path: 'CFILE.txt', status: 'added', added: 1, deleted: 0 })
    expect(changeFiles.files).toContainEqual({ path: 'BINFILE.bin', status: 'deleted' })
    // 给了基准即两提交之间的 diff，基准随结果返回
    const againstBase = await readCommitFiles(repo, 'HEAD', 'HEAD~1')
    expect(againstBase.base).toBe('HEAD~1')
    expect(againstBase.files).toEqual(changeFiles.files)
  })

  it('合并提交按第一父提交展示合入的文件变更', async () => {
    const repo = join(root, 'merge-repo')
    await mkdir(repo)
    await git(repo, 'init', '-b', 'main')
    await writeFile(join(repo, 'base.txt'), 'base\n')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:00:00+00:00', 'base')
    await git(repo, 'checkout', '-b', 'feature')
    await writeFile(join(repo, 'feature.txt'), 'feature\n')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:01:00+00:00', 'feature work')
    await git(repo, 'checkout', 'main')
    await writeFile(join(repo, 'mainside.txt'), 'main\n')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:02:00+00:00', 'main side')
    await git(repo, 'merge', '--no-ff', 'feature', '-m', 'merge feature')

    const merged = await readCommitFiles(repo, 'HEAD')
    expect(merged.files).toEqual([{ path: 'feature.txt', status: 'added', added: 1, deleted: 0 }])
  })

  it('传入 / 传出差异：以本地 HEAD 与上游的合并基为基准，各自相对合并基的变更', async () => {
    const repo = join(root, 'sync-repo')
    await mkdir(repo)
    await git(repo, 'init', '-b', 'main')
    await writeFile(join(repo, 'base.txt'), 'base\n')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:00:00+00:00', 'base')
    // 上游停在 base；本地再提交一个文件 → 传出 1 个文件，传入 0 个
    await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await writeFile(join(repo, 'local.txt'), 'local\n')
    await git(repo, 'add', '.')
    await commit(repo, '2023-11-14T12:01:00+00:00', 'local work')

    const head = (await exec('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim()
    const base = (await exec('git', ['-C', repo, 'rev-parse', 'HEAD~1'])).stdout.trim()
    const outgoing = await readSyncChanges(repo, { direction: 'outgoing', upstream: 'origin/main' })
    expect(outgoing).toEqual({
      hash: head,
      base,
      files: [{ path: 'local.txt', status: 'added', added: 1, deleted: 0 }],
    })
    const incoming = await readSyncChanges(repo, { direction: 'incoming', upstream: 'origin/main' })
    expect(incoming).toEqual({ hash: base, base, files: [] })
    // 上游分支不存在：报错保留 git 的原因
    await expect(readSyncChanges(repo, { direction: 'incoming', upstream: 'origin/nope' })).rejects.toThrow(
      /single revision/i,
    )
  })
})
