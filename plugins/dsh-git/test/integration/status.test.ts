import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readWorkingTree } from '../../src/log'

const exec = promisify(execFile)
let root: string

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

async function git(dir: string, ...args: string[]): Promise<void> {
  await exec('git', ['-C', dir, ...args], { env: gitEnv() })
}

async function commit(dir: string, subject: string): Promise<void> {
  await git(dir, 'commit', '--allow-empty', '-m', subject)
}

/** 带一个提交与一个上游（裸仓库 origin）的仓库，用于领先 / 落后与各类变更。 */
async function repoWithUpstream(name: string): Promise<string> {
  const origin = join(root, `${name}-origin.git`)
  const seed = join(root, `${name}-seed`)
  const repo = join(root, name)
  await mkdir(seed)
  await git(seed, 'init', '-b', 'main')
  await writeFile(join(seed, 'tracked.txt'), 'one\n')
  await git(seed, 'add', '.')
  await commit(seed, 'init')
  await git(seed, 'clone', '--bare', seed, origin)
  await git(seed, 'clone', origin, repo)
  return repo
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-git-status-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('git status 工作区读取', () => {
  it('干净的工作区：上游与 0 / 0 领先落后，无文件', async () => {
    const repo = await repoWithUpstream('clean')
    expect(await readWorkingTree(repo)).toEqual({ upstream: 'origin/main', ahead: 0, behind: 0, files: [] })
  })

  it('各类变更的两列状态字母：未暂存 / 已暂存 / 两者皆有 / 删除 / 重命名 / 未跟踪', async () => {
    const repo = await repoWithUpstream('changes')
    for (const name of ['wip.txt', 'mod.txt', 'gone.txt', 'moved.txt']) {
      await writeFile(join(repo, name), `${name} one\ntwo\nthree\n`)
    }
    await git(repo, 'add', '.')
    await commit(repo, 'baseline')

    await writeFile(join(repo, 'wip.txt'), 'changed\n')
    await writeFile(join(repo, 'new.txt'), 'new\n')
    await git(repo, 'add', 'new.txt')
    await writeFile(join(repo, 'staged.txt'), 'staged\n')
    await git(repo, 'add', 'staged.txt')
    await writeFile(join(repo, 'staged.txt'), 'staged\nmore\n')
    await writeFile(join(repo, 'mod.txt'), 'staged change\n')
    await git(repo, 'add', 'mod.txt')
    await writeFile(join(repo, 'mod.txt'), 'staged change\nand more\n')
    await rm(join(repo, 'gone.txt'))
    await git(repo, 'mv', 'moved.txt', 'moved-new.txt')
    await mkdir(join(repo, 'newdir'))
    await writeFile(join(repo, 'newdir', 'note.md'), 'x\n')
    await writeFile(join(repo, 'space name.txt'), 'x\n')

    const { files } = await readWorkingTree(repo)
    expect(files).toEqual([
      { path: 'gone.txt', staged: null, unstaged: 'D', untracked: false },
      { path: 'mod.txt', staged: 'M', unstaged: 'M', untracked: false },
      { path: 'moved-new.txt', oldPath: 'moved.txt', staged: 'R', unstaged: null, untracked: false },
      { path: 'new.txt', staged: 'A', unstaged: null, untracked: false },
      { path: 'staged.txt', staged: 'A', unstaged: 'M', untracked: false },
      { path: 'wip.txt', staged: null, unstaged: 'M', untracked: false },
      { path: 'newdir/note.md', staged: null, unstaged: null, untracked: true },
      { path: 'space name.txt', staged: null, unstaged: null, untracked: true },
    ])
  })

  it('相对上游的领先与落后计数', async () => {
    const repo = await repoWithUpstream('ab')
    await commit(repo, 'local one')
    expect(await readWorkingTree(repo)).toMatchObject({ upstream: 'origin/main', ahead: 1, behind: 0 })

    const other = join(root, 'ab-other')
    await git(repo, 'clone', join(root, 'ab-origin.git'), other)
    await commit(other, 'remote one')
    await git(other, 'push', 'origin', 'main')
    await git(repo, 'fetch', 'origin')
    expect(await readWorkingTree(repo)).toMatchObject({ ahead: 1, behind: 1 })
  })

  it('无上游的分支不报上游；合并冲突的文件标 U', async () => {
    const repo = join(root, 'conflict')
    await mkdir(repo)
    await git(repo, 'init', '-b', 'main')
    await writeFile(join(repo, 'file.txt'), 'base\n')
    await git(repo, 'add', '.')
    await commit(repo, 'init')
    await git(repo, 'checkout', '-b', 'side')
    await writeFile(join(repo, 'file.txt'), 'side\n')
    await git(repo, 'commit', '-am', 'side edit')
    await git(repo, 'checkout', 'main')
    await writeFile(join(repo, 'file.txt'), 'main\n')
    await git(repo, 'commit', '-am', 'main edit')
    await exec('git', ['-C', repo, 'merge', 'side'], { env: gitEnv() }).catch(() => {})

    const status = await readWorkingTree(repo)
    expect(status.upstream).toBeUndefined()
    expect(status.files).toEqual([{ path: 'file.txt', staged: 'U', unstaged: 'U', untracked: false }])
  })

  it('非 git 目录报错保留 git 的原因', async () => {
    const dir = join(root, 'plain')
    await mkdir(dir)
    await writeFile(join(dir, 'a.txt'), 'x')
    await expect(readWorkingTree(dir)).rejects.toThrow(/not a git repository/i)
  })
})
