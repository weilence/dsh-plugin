/** 提交列表的纯函数：类型徽标、日期分组、搜索与引用筛选、作者色调、文件分组。 */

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

export type DateGroup =
  | { kind: 'today' }
  | { kind: 'yesterday' }
  | { kind: 'week' }
  | { kind: 'month'; year: number; month: number }

const DAY_MS = 86_400_000

/** 本地日历日的零点。 */
function startOfDay(ms: number): number {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * 提交所属的日期分组（相对 now）：今天、昨天、本周（周一起算）、更早按月；
 * 月分组给本地年月，标签由调用方按宿主语言格式化。
 */
export function dateGroup(timestampMs: number, nowMs: number): DateGroup {
  const day = startOfDay(timestampMs)
  const today = startOfDay(nowMs)
  if (day >= today) return { kind: 'today' }
  // 先减一天再取零点：夏令时切换日有 23 / 25 小时，直接减整数天会落到错误的日历日
  const yesterday = startOfDay(today - DAY_MS)
  if (day === yesterday) return { kind: 'yesterday' }
  const weekday = new Date(today).getDay()
  const monday = startOfDay(today - ((weekday + 6) % 7) * DAY_MS)
  if (day >= monday) return { kind: 'week' }
  const date = new Date(timestampMs)
  return { kind: 'month', year: date.getFullYear(), month: date.getMonth() }
}

/** 相邻两提交是否同组：分组键不同即需要分隔带；月分组还要求同年月。 */
export function sameGroup(left: DateGroup, right: DateGroup): boolean {
  if (left.kind !== right.kind) return false
  return (
    left.kind !== 'month' ||
    (right.kind === 'month' && left.year === right.year && left.month === right.month)
  )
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

export interface FileGroup<T> {
  /** 目录路径（`/` 分隔）；根目录为空串。 */
  dir: string
  files: T[]
}

/** 按目录分组，保持输入顺序（git 输出已按路径排序，同目录相邻）。 */
export function groupFilesByDir<T extends { path: string }>(files: readonly T[]): FileGroup<T>[] {
  const groups: FileGroup<T>[] = []
  const byDir = new Map<string, FileGroup<T>>()
  for (const file of files) {
    const slash = file.path.lastIndexOf('/')
    const dir = slash === -1 ? '' : file.path.slice(0, slash)
    let group = byDir.get(dir)
    if (group === undefined) {
      group = { dir, files: [] }
      byDir.set(dir, group)
      groups.push(group)
    }
    group.files.push(file)
  }
  return groups
}
