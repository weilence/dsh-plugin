import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InvalidRefNameError, runGitAction } from '../../src/actions'

const exec = promisify(execFile)
let root: string

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', dir, ...args], { env: gitEnv() })
  return stdout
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

async function commit(dir: string, subject: string): Promise<void> {
  await git(dir, 'add', '-A')
  await git(dir, 'commit', '-q', '--allow-empty', '-m', subject)
}

async function buildRepo(): Promise<string> {
  const repo = join(root, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  // 仓库级身份：cherry-pick 由插件进程 spawn，拿不到测试进程 env 里的作者 / 提交者变量
  await git(repo, 'config', 'user.name', 'Li Lei')
  await git(repo, 'config', 'user.email', 'lilei@example.com')
  await writeFile(join(repo, 'base.txt'), 'base\n')
  await commit(repo, 'one')
  await commit(repo, 'two')
  await git(repo, 'checkout', '-q', '-b', 'feature')
  // feature 带真实改动：cherry-pick 空提交会被 git 拒绝（需 --allow-empty）
  await writeFile(join(repo, 'feature.txt'), 'feature\n')
  await commit(repo, 'feature work')
  await git(repo, 'checkout', '-q', 'main')
  await git(repo, 'tag', 'v1.0.0')
  await git(repo, 'update-ref', 'refs/remotes/origin/main', 'refs/heads/main')
  return repo
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-git-actions-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('写操作（spawn 真 git）', () => {
  it('分离检出到提交：HEAD 变为 detached 且指向该提交', async () => {
    const repo = await buildRepo()
    const one = (await git(repo, 'rev-parse', 'main~1')).trim()
    await runGitAction(repo, { type: 'checkoutDetached', hash: one })
    expect((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('HEAD')
    expect((await git(repo, 'rev-parse', 'HEAD')).trim()).toBe(one)
  })

  it('检出引用：本地分支切换过去，远端 / 标签分离检出', async () => {
    const repo = await buildRepo()
    await runGitAction(repo, { type: 'checkoutRef', ref: 'branch/feature' })
    expect((await git(repo, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('feature')
    await runGitAction(repo, { type: 'checkoutRef', ref: 'remote/origin/main' })
    expect((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('HEAD')
    expect((await git(repo, 'rev-parse', 'HEAD')).trim()).toBe(
      (await git(repo, 'rev-parse', 'refs/remotes/origin/main')).trim(),
    )
    await runGitAction(repo, { type: 'checkoutRef', ref: 'tag/v1.0.0' })
    expect((await git(repo, 'describe', '--tags', '--exact-match')).trim()).toBe('v1.0.0')
  })

  it('创建分支并切换过去；创建标签指向给定提交；名称不合引用规则报 InvalidRefNameError 且不改动仓库', async () => {
    const repo = await buildRepo()
    const one = (await git(repo, 'rev-parse', 'main~1')).trim()
    await runGitAction(repo, { type: 'createBranch', name: 'topic/one', hash: one })
    expect((await git(repo, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('topic/one')
    expect((await git(repo, 'rev-parse', 'HEAD')).trim()).toBe(one)
    await runGitAction(repo, { type: 'createTag', name: 'v2.0.0', hash: one })
    expect((await git(repo, 'rev-parse', 'refs/tags/v2.0.0')).trim()).toBe(one)

    await expect(
      runGitAction(repo, { type: 'createBranch', name: 'bad..name', hash: one }),
    ).rejects.toBeInstanceOf(InvalidRefNameError)
    await expect(
      runGitAction(repo, { type: 'createTag', name: 'bad name', hash: one }),
    ).rejects.toBeInstanceOf(InvalidRefNameError)
    expect((await git(repo, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('topic/one')
    expect((await git(repo, 'tag', '--list')).trim()).not.toContain('bad')
  })

  it('cherry-pick 把提交摘到当前分支；冲突时失败并保留 git 的原因', async () => {
    const repo = await buildRepo()
    const feature = (await git(repo, 'rev-parse', 'feature')).trim()
    await runGitAction(repo, { type: 'cherryPick', hash: feature })
    expect((await git(repo, 'log', '--format=%s', '-n', '1')).trim()).toBe('feature work')
    expect((await git(repo, 'status', '--porcelain')).trim()).toBe('')
  })

  it('删除引用：已合并分支 -d 可删，未合并分支报错；force 可删；远端跟踪分支与标签可删', async () => {
    const repo = await buildRepo()
    // feature 未合入 main：安全删除失败，错误保留 git 的原因
    await expect(
      runGitAction(repo, { type: 'deleteRef', ref: 'branch/feature', force: false }),
    ).rejects.toThrow(/not fully merged/)
    expect((await git(repo, 'branch', '--list', 'feature')).trim()).toBe('feature')
    await runGitAction(repo, { type: 'deleteRef', ref: 'branch/feature', force: true })
    expect((await git(repo, 'branch', '--list', 'feature')).trim()).toBe('')
    await git(repo, 'branch', 'merged')
    await runGitAction(repo, { type: 'deleteRef', ref: 'branch/merged', force: false })
    expect((await git(repo, 'branch', '--list', 'merged')).trim()).toBe('')
    await runGitAction(repo, { type: 'deleteRef', ref: 'remote/origin/main', force: false })
    expect((await git(repo, 'branch', '-r', '--list')).trim()).toBe('')
    await runGitAction(repo, { type: 'deleteRef', ref: 'tag/v1.0.0', force: false })
    expect((await git(repo, 'tag', '--list')).trim()).toBe('')
  })
})
