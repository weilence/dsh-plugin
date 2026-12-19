/** 提交列表的纯函数：引用徽标（VS Code 同款）、引用筛选选项、作者头像、文件树。 */
import type { GitCommitInfo, GitRefs, RefKey } from '../shared'

/** 引用键去掉命名空间前缀后的名字。 */
export function refName(key: RefKey): string {
  return key.slice(key.indexOf('/') + 1)
}

export interface RefOption {
  id: RefKey
  label: string
}

/** 引用筛选选项：本地分支（HEAD 分支置顶）→ 远端 → 标签，各按字母序（host 已按 refname 排序）。 */
export function refOptions(refs: GitRefs, headBranch: string | undefined): RefOption[] {
  const branches = [...refs.branches]
  if (headBranch !== undefined && branches.includes(headBranch)) {
    branches.splice(branches.indexOf(headBranch), 1)
    branches.unshift(headBranch)
  }
  return [
    ...branches.map((branch) => ({ id: `branch/${branch}` as RefKey, label: branch })),
    ...refs.remotes.map((remote) => ({ id: `remote/${remote}` as RefKey, label: remote })),
    ...refs.tags.map((tag) => ({ id: `tag/${tag}` as RefKey, label: tag })),
  ]
}

/** 引用徽标的显示模式（VS Code scm.graph.badges 同款）：全部 / 仅着色（默认）/ 关闭。 */
export type BadgeMode = 'all' | 'filter' | 'off'

export type BadgeIcon = 'branch' | 'remote' | 'tag'
/** 徽标色调：HEAD 分支 head、上游分支 remote；其余无色调（只在「全部」模式显示）。 */
export type BadgeTone = 'head' | 'remote'

export interface RefBadge {
  icon: BadgeIcon
  tone: BadgeTone | undefined
  /** 完整徽标显示的引用名；分组计数徽标为 undefined。 */
  name: string | undefined
  /** 同组引用数；完整徽标恒为 1。 */
  count: number
}

/** 提交上的引用按优先级排序：HEAD 分支 → 上游分支 → 其余（本地 / 远端 / 标签）。 */
function commitRefs(commit: GitCommitInfo, upstream: string | undefined) {
  const toneOf = (kind: BadgeIcon, name: string): BadgeTone | undefined =>
    kind === 'branch' && name === commit.headBranch
      ? 'head'
      : kind === 'remote' && name === upstream
        ? 'remote'
        : undefined
  const rank = { head: 0, remote: 1 } as const
  return [
    ...commit.branches.map((name) => ({ kind: 'branch' as const, name, tone: toneOf('branch', name) })),
    ...commit.remotes.map((name) => ({ kind: 'remote' as const, name, tone: toneOf('remote', name) })),
    ...commit.tags.map((name) => ({ kind: 'tag' as const, name, tone: toneOf('tag', name) })),
  ].sort(
    (one, other) =>
      (one.tone === undefined ? 2 : rank[one.tone]) - (other.tone === undefined ? 2 : rank[other.tone]),
  )
}

/**
 * 引用徽标（VS Code 同款）：第一个着色引用出完整徽标（图标 + 名字），其余按色调 + 图标分组为
 * 「计数 + 图标」徽标；无色调的引用只在「全部」模式显示。
 */
export function groupBadges(
  commit: GitCommitInfo,
  upstream: string | undefined,
  mode: BadgeMode,
): RefBadge[] {
  if (mode === 'off') return []
  const refs = commitRefs(commit, upstream)
  const badges: RefBadge[] = []
  let rest = refs
  if (refs[0]?.tone !== undefined) {
    const [first, ...others] = refs
    badges.push({ icon: first!.kind, tone: first!.tone, name: first!.name, count: 1 })
    rest = others
  }
  const groups = new Map<string, RefBadge>()
  for (const ref of rest) {
    if (ref.tone === undefined && mode !== 'all') continue
    const key = `${ref.tone ?? ''}:${ref.kind}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { icon: ref.kind, tone: ref.tone, name: undefined, count: 1 })
    else group.count += 1
  }
  return [...badges, ...groups.values()]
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
