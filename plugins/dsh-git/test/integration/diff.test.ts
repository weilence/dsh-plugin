import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileDiff } from '../../src/diff'

const exec = promisify(execFile)
let root: string

async function git(dir: string, ...args: string[]): Promise<void> {
  await exec('git', ['-C', dir, ...args], { env: gitEnv() })
}

async function rev(dir: string, spec = 'HEAD'): Promise<string> {
  return (await exec('git', ['-C', dir, 'rev-parse', spec])).stdout.trim()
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

async function init(): Promise<string> {
  const repo = join(root, 'repo')
  await mkdir(repo, { recursive: true })
  await git(repo, 'init', '-b', 'main')
  return repo
}

async function commit(repo: string, subject: string): Promise<string> {
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-m', subject)
  return rev(repo)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-git-diff-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('文件差异读取（真实 git）', () => {
  it('提交相对第一父或显式基准；工作区相对 HEAD；新增空侧为 null、删除新侧为 null', async () => {
    const repo = await init()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    const first = await commit(repo, 'first')
    await writeFile(join(repo, 'a.txt'), 'one\ntwo\n')
    const second = await commit(repo, 'second')
    await writeFile(join(repo, 'b.txt'), 'gone\n')
    await commit(repo, 'third')

    await expect(
      readFileDiff(repo, { path: 'a.txt', source: { kind: 'commit', hash: first } }),
    ).resolves.toEqual({ kind: 'text', oldText: null, newText: 'one\n' })
    await expect(
      readFileDiff(repo, { path: 'a.txt', source: { kind: 'commit', hash: second } }),
    ).resolves.toEqual({ kind: 'text', oldText: 'one\n', newText: 'one\ntwo\n' })
    await expect(
      readFileDiff(repo, {
        path: 'a.txt',
        source: { kind: 'commit', hash: second, base: first },
      }),
    ).resolves.toEqual({ kind: 'text', oldText: 'one\n', newText: 'one\ntwo\n' })

    await writeFile(join(repo, 'a.txt'), 'one\nthree\n')
    await writeFile(join(repo, 'new.txt'), 'new\n')
    await rm(join(repo, 'b.txt'))
    await expect(readFileDiff(repo, { path: 'a.txt', source: { kind: 'working' } })).resolves.toEqual({
      kind: 'text',
      oldText: 'one\ntwo\n',
      newText: 'one\nthree\n',
    })
    await expect(readFileDiff(repo, { path: 'new.txt', source: { kind: 'working' } })).resolves.toEqual({
      kind: 'text',
      oldText: null,
      newText: 'new\n',
    })
    await expect(readFileDiff(repo, { path: 'b.txt', source: { kind: 'working' } })).resolves.toEqual({
      kind: 'text',
      oldText: 'gone\n',
      newText: null,
    })
  })

  it('重命名两侧按旧路径 / 新路径读取，显式基准同样生效', async () => {
    const repo = await init()
    await writeFile(join(repo, 'old.txt'), 'hello\n')
    const before = await commit(repo, 'before')
    await git(repo, 'mv', 'old.txt', 'new.txt')
    await writeFile(join(repo, 'new.txt'), 'hello world\n')
    const after = await commit(repo, 'after')

    const expected = { kind: 'text', oldText: 'hello\n', newText: 'hello world\n' }
    await expect(
      readFileDiff(repo, {
        path: 'new.txt',
        oldPath: 'old.txt',
        source: { kind: 'commit', hash: after },
      }),
    ).resolves.toEqual(expected)
    await expect(
      readFileDiff(repo, {
        path: 'new.txt',
        oldPath: 'old.txt',
        source: { kind: 'commit', hash: after, base: before },
      }),
    ).resolves.toEqual(expected)
  })

  it('二进制与超过单侧上限的文件只返回说明类型', async () => {
    const repo = await init()
    await writeFile(join(repo, 'binary.dat'), Buffer.from([0, 1, 2, 3]))
    await writeFile(join(repo, 'big.txt'), 'x'.repeat(512 * 1024 + 1))
    const hash = await commit(repo, 'binary and big')

    await expect(
      readFileDiff(repo, { path: 'binary.dat', source: { kind: 'commit', hash } }),
    ).resolves.toEqual({ kind: 'binary' })
    await expect(readFileDiff(repo, { path: 'big.txt', source: { kind: 'commit', hash } })).resolves.toEqual({
      kind: 'too-large',
    })
  })

  it('空仓库的工作区未跟踪文件没有 HEAD 旧侧', async () => {
    const repo = await init()
    await writeFile(join(repo, 'new.txt'), 'new\n')
    await expect(readFileDiff(repo, { path: 'new.txt', source: { kind: 'working' } })).resolves.toEqual({
      kind: 'text',
      oldText: null,
      newText: 'new\n',
    })
  })
})
