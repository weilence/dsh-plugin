/** 提交列表的纯函数：类型徽标、搜索与引用筛选、作者色调、文件树。 */

import type { GitCommitInfo } from '../shared'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'

export const COMMIT_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
] as const

export type CommitType = (typeof COMMIT_TYPES)[number]

const TYPE_PATTERN = /^(\w+)(\([^)]*\))?!?:\s/

/** conventional commits 前缀的类型；非规范主题返回 null，不猜。 */
export function commitType(subject: string): CommitType | null {
  const type = TYPE_PATTERN.exec(subject)?.[1]?.toLowerCase()
  return type !== undefined && (COMMIT_TYPES as readonly string[]).includes(type)
    ? (type as CommitType)
    : null
}

/** 类型徽标的官方 Tag tone：新功能蓝、修复绿、性能琥珀、回退红，其余中性。 */
export function commitTone(type: CommitType): TagTone {
  switch (type) {
    case 'feat':
      return 'info'
    case 'fix':
      return 'success'
    case 'perf':
      return 'warning'
    case 'revert':
      return 'danger'
    default:
      return 'neutral'
  }
}

/** 引用筛选键：带命名空间前缀，分支与标签同名时不混淆。 */
export type RefKey = `branch/${string}` | `remote/${string}` | `tag/${string}`

/** 引用键去掉命名空间前缀后的名字。 */
export function refName(key: RefKey): string {
  return key.slice(key.indexOf('/') + 1)
}

export interface RefOption {
  id: RefKey
  label: string
}

/** 从已加载提交推导引用筛选选项：本地分支（HEAD 分支置顶）、远端、标签各按字母序。 */
export function refOptions(commits: readonly GitCommitInfo[], headBranch: string | undefined): RefOption[] {
  const branches = new Set<string>()
  const remotes = new Set<string>()
  const tags = new Set<string>()
  for (const commit of commits) {
    for (const branch of commit.branches) branches.add(branch)
    for (const remote of commit.remotes) remotes.add(remote)
    for (const tag of commit.tags) tags.add(tag)
  }
  const sorted = (values: Set<string>): string[] => [...values].sort((a, b) => a.localeCompare(b))
  const branchList = sorted(branches)
  if (headBranch !== undefined && branchList.includes(headBranch)) {
    branchList.splice(branchList.indexOf(headBranch), 1)
    branchList.unshift(headBranch)
  }
  return [
    ...branchList.map((branch) => ({ id: `branch/${branch}` as RefKey, label: branch })),
    ...sorted(remotes).map((remote) => ({ id: `remote/${remote}` as RefKey, label: remote })),
    ...sorted(tags).map((tag) => ({ id: `tag/${tag}` as RefKey, label: tag })),
  ]
}

export interface CommitFilter {
  query: string
  ref: RefKey | null
}

/** 搜索（主题 / 作者 / 哈希，不区分大小写）与引用筛选的交集。 */
export function filterCommits(commits: readonly GitCommitInfo[], filter: CommitFilter): GitCommitInfo[] {
  const query = filter.query.trim().toLowerCase()
  return commits.filter((commit) => {
    if (filter.ref !== null) {
      const kind = filter.ref.slice(0, filter.ref.indexOf('/'))
      const refs = kind === 'branch' ? commit.branches : kind === 'remote' ? commit.remotes : commit.tags
      if (!refs.includes(refName(filter.ref))) return false
    }
    if (query.length === 0) return true
    return (
      commit.subject.toLowerCase().includes(query) ||
      commit.authorName.toLowerCase().includes(query) ||
      commit.hash.toLowerCase().includes(query)
    )
  })
}

export const AUTHOR_TONE_COUNT = 5

/** 作者头像的色调序号：按邮箱哈希稳定取模，同一作者在列表与卡片里同色。 */
export function authorTone(email: string): number {
  let hash = 5381
  for (let index = 0; index < email.length; index += 1) {
    hash = ((hash << 5) + hash + email.charCodeAt(index)) | 0
  }
  return Math.abs(hash) % AUTHOR_TONE_COUNT
}

/** 作者名首字母（最多两个字形）：取首词与最后一个非空词的首字，中文名取前两个字。 */
export function authorInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
  if (words.length === 0) return '?'
  const first = [...words[0]!][0]!
  if (words.length === 1) return [...words[0]!].slice(0, 2).join('').toUpperCase()
  return `${first}${[...words.at(-1)!][0]!}`.toUpperCase()
}

/** 文件清单的排序比较器：按宿主默认区域设置，大小写不敏感、数字感知（`file2` 在 `file10` 之前）。 */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * VS Code 资源管理器同款的路径排序：逐段比较，每一级先目录（还有下一段）后文件，再按比较器；
 * 平铺清单与树状的同级节点共用，两种模式切换时顺序一致。
 */
export function compareFilePaths(one: string, other: string): number {
  const a = one.split('/')
  const b = other.split('/')
  const count = Math.min(a.length, b.length)
  for (let index = 0; index < count; index += 1) {
    const lastA = index === a.length - 1
    const lastB = index === b.length - 1
    if (lastA !== lastB) return lastA ? 1 : -1
    const order = collator.compare(a[index]!, b[index]!)
    if (order !== 0) return order
  }
  return a.length - b.length
}

/** 文件树的目录节点：path 是目录的完整路径（`/` 分隔），children 已按 compareFilePaths 排序。 */
export interface FileDir<T> {
  kind: 'dir'
  name: string
  path: string
  children: FileTreeNode<T>[]
}

export interface FileLeaf<T> {
  kind: 'file'
  file: T
}

export type FileTreeNode<T> = FileDir<T> | FileLeaf<T>

/** 树状同级节点的排序：目录在前，其余按名字走同一个比较器。 */
function compareNodes<T extends { path: string }>(one: FileTreeNode<T>, other: FileTreeNode<T>): number {
  if (one.kind !== other.kind) return one.kind === 'dir' ? -1 : 1
  return collator.compare(
    one.kind === 'dir' ? one.name : one.file.path.slice(one.file.path.lastIndexOf('/') + 1),
    other.kind === 'dir' ? other.name : other.file.path.slice(other.file.path.lastIndexOf('/') + 1),
  )
}

/**
 * 按路径建目录树：同级节点按 compareFilePaths 排序（目录在前、自然序），重命名按新路径归位。
 */
export function buildFileTree<T extends { path: string }>(files: readonly T[]): FileTreeNode<T>[] {
  const roots: FileTreeNode<T>[] = []
  const dirs = new Map<string, FileDir<T>>()
  const dirAt = (path: string): FileDir<T> => {
    let node = dirs.get(path)
    if (node === undefined) {
      node = { kind: 'dir', name: path.slice(path.lastIndexOf('/') + 1), path, children: [] }
      dirs.set(path, node)
      const slash = path.lastIndexOf('/')
      const siblings = slash === -1 ? roots : dirAt(path.slice(0, slash)).children
      siblings.push(node)
    }
    return node
  }
  for (const file of files) {
    const slash = file.path.lastIndexOf('/')
    const siblings = slash === -1 ? roots : dirAt(file.path.slice(0, slash)).children
    siblings.push({ kind: 'file', file })
  }
  const sortNodes = (nodes: FileTreeNode<T>[]): void => {
    nodes.sort(compareNodes)
    for (const node of nodes) if (node.kind === 'dir') sortNodes(node.children)
  }
  sortNodes(roots)
  return roots
}
