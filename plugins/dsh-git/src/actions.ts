import { refToRevision, type GitAction, type RefKey } from './shared'
import { runGit } from './git'

/** 名称不合 git 引用规则：check-ref-format 的 stderr 原样带出，路由层映射为 400。 */
export class InvalidRefNameError extends Error {}

const HASH_PATTERN = /^[0-9a-f]{4,40}$/i
const REF_KINDS: readonly string[] = ['branch', 'remote', 'tag']

/** 路由层共用的参数校验：哈希是 4–40 位十六进制（短哈希亦可），引用键是三种命名空间之一。 */
export function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_PATTERN.test(value)
}

export function isRefKey(value: unknown): value is RefKey {
  if (typeof value !== 'string') return false
  const slash = value.indexOf('/')
  return slash > 0 && REF_KINDS.includes(value.slice(0, slash)) && value.length > slash + 1
}

/** 名称合法性交给 git 自己的 check-ref-format（权威规则，不另造正则）。 */
async function checkRefName(repo: string, kind: 'branch' | 'tag', name: string): Promise<void> {
  try {
    await runGit(
      repo,
      kind === 'branch' ? ['check-ref-format', '--branch', name] : ['check-ref-format', `refs/tags/${name}`],
    )
  } catch (error) {
    throw new InvalidRefNameError(error instanceof Error ? error.message : String(error))
  }
}

/**
 * 执行写操作（右键菜单）：checkout / 创建分支 / 创建标签 / cherry-pick / 删除引用。
 * git 失败（未合并分支、工作区会被覆盖、摘取冲突等）原样抛出首行 stderr，由客户端常驻反馈。
 */
export async function runGitAction(repo: string, action: GitAction): Promise<void> {
  switch (action.type) {
    case 'checkoutDetached':
      await runGit(repo, ['checkout', '--detach', action.hash], { write: true })
      return
    case 'checkoutRef': {
      const kind = action.ref.slice(0, action.ref.indexOf('/'))
      // 本地分支切换过去；远端 / 标签以分离 HEAD 检出到它指向的提交
      const args =
        kind === 'branch'
          ? ['checkout', action.ref.slice(7)]
          : ['checkout', '--detach', refToRevision(action.ref)]
      await runGit(repo, args, { write: true })
      return
    }
    case 'createBranch':
      await checkRefName(repo, 'branch', action.name)
      await runGit(repo, ['checkout', '-q', '-b', action.name, '--no-track', action.hash], { write: true })
      return
    case 'createTag':
      await checkRefName(repo, 'tag', action.name)
      await runGit(repo, ['tag', action.name, action.hash], { write: true })
      return
    case 'cherryPick':
      await runGit(repo, ['cherry-pick', action.hash], { write: true })
      return
    case 'deleteRef': {
      const kind = action.ref.slice(0, action.ref.indexOf('/'))
      const name = action.ref.slice(action.ref.indexOf('/') + 1)
      if (kind === 'tag') await runGit(repo, ['tag', '-d', name], { write: true })
      else if (kind === 'remote') await runGit(repo, ['branch', '-dr', name], { write: true })
      else await runGit(repo, ['branch', action.force ? '-D' : '-d', name], { write: true })
      return
    }
  }
}
