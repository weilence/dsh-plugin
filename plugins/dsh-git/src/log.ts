import {
  refToRevision,
  type GitCommitFiles,
  type GitCommitInfo,
  type GitFileChange,
  type GitLog,
  type GitRefs,
  type GitStatusLetter,
  type GitSyncRequest,
  type GitWorkingTree,
  type GitWorkingTreeFile,
  type RefKey,
} from './shared'
import { NoCommitsError, runGit } from './git'

// 字段/记录分隔符用 C0 控制字符，subject 与正文里的可见字符（含换行）不会与之冲突
const LOG_FORMAT = '--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e'
const REF_FORMAT = '--format=%(HEAD)%00%(refname)%00%(objectname)'

interface RefLine {
  short: string
  kind: keyof typeof REF_NAMESPACES
  hash: string
  head: boolean
}

// ref 分类 → git 命名空间前缀；短名 = 去掉前缀
const REF_NAMESPACES = {
  branch: 'refs/heads/',
  remote: 'refs/remotes/',
  tag: 'refs/tags/',
} as const

function parseLog(output: string) {
  const commits: {
    hash: string
    parents: string[]
    authorName: string
    authorEmail: string
    timestamp: number
    subject: string
    body: string
  }[] = []
  for (const record of output.split('\x1e')) {
    const trimmed = record.trim()
    if (trimmed.length === 0) continue
    const [hash, parents, authorName, authorEmail, timestamp, subject, body = ''] = trimmed.split('\x1f')
    commits.push({
      hash,
      parents: parents.length === 0 ? [] : parents.split(' '),
      authorName,
      authorEmail,
      timestamp: Number(timestamp),
      subject,
      body,
    })
  }
  return commits
}

function parseRefs(output: string): { byHash: Map<string, RefLine[]>; refs: GitRefs } {
  const byHash = new Map<string, RefLine[]>()
  const refs: GitRefs = { branches: [], remotes: [], tags: [] }
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0) continue
    const [headMark, refname, hash] = line.split('\0')
    const kind: keyof typeof REF_NAMESPACES | undefined = refname.startsWith(REF_NAMESPACES.branch)
      ? 'branch'
      : refname.startsWith(REF_NAMESPACES.remote)
        ? 'remote'
        : refname.startsWith(REF_NAMESPACES.tag)
          ? 'tag'
          : undefined
    if (kind === undefined) continue
    const short = refname.slice(REF_NAMESPACES[kind].length)
    const ref = { short, kind, hash, head: headMark === '*' }
    const bucket = byHash.get(hash)
    if (bucket === undefined) byHash.set(hash, [ref])
    else bucket.push(ref)
    if (kind === 'branch') refs.branches.push(short)
    else if (kind === 'remote') refs.remotes.push(short)
    else refs.tags.push(short)
  }
  return { byHash, refs }
}

/** HEAD 指向的提交：空仓库（ unborn 分支）没有 HEAD 提交，返回 null；git 缺失原样抛出。 */
async function resolveHead(repo: string): Promise<string | null> {
  try {
    const output = await runGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    return output.trim() || null
  } catch (error) {
    if (error instanceof Error && error.message.includes('git 不可用')) throw error
    return null
  }
}

/** 提交图的读取窗口：skip / limit 分页，query 匹配信息或作者，ref 限定为该引用的祖先链。 */
export interface GitLogQuery {
  skip?: number
  limit?: number
  query?: string
  ref?: RefKey | null
}

/**
 * 读取仓库的提交图一页：git log 给拓扑序的提交与父链接，for-each-ref 给精确分类的
 * 分支 / 远端 / 标签及 HEAD 标记，两者在提交哈希上合并；refs 与 head 随每页返回，与分页无关。
 * 搜索词以固定字符串匹配提交信息（主题 / 正文）或作者、不区分大小写——git 把 `--grep` 与
 * `--author` 限定为「同时满足」（实证），「信息或作者」要两路各查一次按哈希去重合并
 * （VS Code 同款）：两路各自分页，作者匹配在前。
 */
export async function readGitLog(repo: string, query: GitLogQuery = {}): Promise<GitLog> {
  const skip = query.skip ?? 0
  const limit = query.limit ?? 50
  const search = query.query?.trim() ?? ''
  const paging = [`--skip=${skip}`, '-n', String(limit + 1)]
  const scope = query.ref ? [refToRevision(query.ref)] : ['--all']
  const matches = search.length === 0 ? [undefined] : [`--author=${search}`, `--grep=${search}`]
  let pages: string[]
  let refOutput: string
  let head: string | null
  try {
    ;[pages, refOutput, head] = await Promise.all([
      Promise.all(
        matches.map((match) =>
          runGit(repo, [
            'log',
            '--topo-order',
            ...scope,
            ...paging,
            LOG_FORMAT,
            ...(match === undefined ? [] : ['--fixed-strings', '--regexp-ignore-case', match]),
          ]),
        ),
      ),
      runGit(repo, ['for-each-ref', REF_FORMAT, 'refs/heads', 'refs/remotes', 'refs/tags']),
      resolveHead(repo),
    ])
  } catch (error) {
    if (error instanceof NoCommitsError)
      return { commits: [], hasMore: false, head: null, refs: { branches: [], remotes: [], tags: [] } }
    throw error
  }
  // 多路合并：按哈希去重（先出现者保留顺序）
  const seen = new Set<string>()
  const parsed = pages.flatMap(parseLog).filter((commit) => {
    if (seen.has(commit.hash)) return false
    seen.add(commit.hash)
    return true
  })
  const { byHash, refs } = parseRefs(refOutput)
  const commits: GitCommitInfo[] = parsed.slice(0, limit).map((commit) => {
    const decorated: GitCommitInfo = { ...commit, branches: [], remotes: [], tags: [] }
    for (const ref of byHash.get(commit.hash) ?? []) {
      if (ref.kind === 'branch') decorated.branches.push(ref.short)
      else if (ref.kind === 'remote') decorated.remotes.push(ref.short)
      else decorated.tags.push(ref.short)
      if (ref.head && ref.kind === 'branch') decorated.headBranch = ref.short
    }
    return decorated
  })
  return { commits, hasMore: parsed.length > limit, head, refs }
}

const NUMSTAT = /^(\d+|-)\t(\d+|-)\t(.*)$/

/** 解析 `git show --numstat -z` / `git diff --numstat -z`：每条记录一个 NUL 字段（`增\t删\t路径`），
 *  重命名记录路径为空、后跟旧路径与新路径两个 NUL 字段（实证顺序：old 在前）。 */
function parseNumstat(output: string): Map<string, { added?: number; deleted?: number; oldPath?: string }> {
  const byPath = new Map<string, { added?: number; deleted?: number; oldPath?: string }>()
  const fields = output.split('\0')
  for (let index = 0; index < fields.length; index += 1) {
    const match = NUMSTAT.exec(fields[index]!)
    if (match === null) continue
    const added = match[1] === '-' ? undefined : Number(match[1])
    const deleted = match[2] === '-' ? undefined : Number(match[2])
    if (match[3].length > 0) {
      byPath.set(match[3], { added, deleted })
      continue
    }
    const oldPath = fields[index + 1]
    const newPath = fields[index + 2]
    if (oldPath !== undefined && newPath !== undefined) byPath.set(newPath, { added, deleted, oldPath })
    index += 2
  }
  return byPath
}

/** 解析 `git show --raw -z` / `git diff --raw -z`：`:<mode> <mode> <sha> <sha> <状态>` 头 + 路径字段；
 *  R/C 状态后跟旧路径与新路径（old 在前）。状态字母折并：T 并入 modified，C 并入 renamed。 */
function parseRawStatus(output: string): Map<string, GitFileChange['status']> {
  const byPath = new Map<string, GitFileChange['status']>()
  const fields = output.split('\0')
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!
    if (!field.startsWith(':')) continue
    const letter = field.split(' ')[4]?.[0]
    if (letter === undefined) continue
    const status: GitFileChange['status'] =
      letter === 'A'
        ? 'added'
        : letter === 'D'
          ? 'deleted'
          : letter === 'R' || letter === 'C'
            ? 'renamed'
            : 'modified'
    if (letter === 'R' || letter === 'C') {
      const oldPath = fields[index + 1]
      const newPath = fields[index + 2]
      if (oldPath !== undefined && newPath !== undefined) byPath.set(newPath, status)
      index += 2
    } else {
      const path = fields[index + 1]
      if (path !== undefined && path.length > 0) byPath.set(path, status)
    }
  }
  return byPath
}

/** numstat + raw 两路输出按新路径合并成文件变更清单。 */
function mergeFiles(numstatOutput: string, rawOutput: string): GitFileChange[] {
  const counts = parseNumstat(numstatOutput)
  const statuses = parseRawStatus(rawOutput)
  return [...counts.entries()].map(([path, count]) => {
    const file: GitFileChange = { path, status: statuses.get(path) ?? 'modified' }
    if (count.added !== undefined) file.added = count.added
    if (count.deleted !== undefined) file.deleted = count.deleted
    if (count.oldPath !== undefined) file.oldPath = count.oldPath
    return file
  })
}

/**
 * 读取一个提交相对基准的文件变更：numstat 给行数（二进制为 `-`），raw 给状态字母。
 * 基准缺省时相对第一父提交（`--first-parent`，合并提交即合入内容；根提交相对空树）。
 */
export async function readCommitFiles(repo: string, hash: string, base?: string): Promise<GitCommitFiles> {
  // 基准缺省：show 某提交（相对第一父提交）；给了基准：两提交之间的 diff
  const command = (format: string): string[] =>
    base === undefined
      ? ['show', '--first-parent', format, '-z', '--format=', hash]
      : ['diff', format, '-z', base, hash]
  const [numstatOutput, rawOutput] = await Promise.all([
    runGit(repo, command('--numstat')),
    runGit(repo, command('--raw')),
  ])
  const files = mergeFiles(numstatOutput, rawOutput)
  return base === undefined ? { hash, files } : { hash, base, files }
}

/** 传入 / 传出的差异清单：本地 HEAD 与上游分支的合并基为基准，各自相对合并基的变更。 */
export async function readSyncChanges(
  repo: string,
  request: Omit<GitSyncRequest, 'repo'>,
): Promise<GitCommitFiles> {
  // 不加 --quiet：上游分支不存在时让 git 的 stderr（needed a single revision）原样带出
  const [local, remote] = await Promise.all([
    runGit(repo, ['rev-parse', '--verify', 'HEAD']),
    runGit(repo, ['rev-parse', '--verify', request.upstream]),
  ])
  if (local.trim().length === 0 || remote.trim().length === 0) throw new Error('无法解析本地 HEAD 或上游分支')
  const base = (await runGit(repo, ['merge-base', local.trim(), remote.trim()])).trim()
  const hash = request.direction === 'incoming' ? remote.trim() : local.trim()
  const [numstatOutput, rawOutput] = await Promise.all([
    runGit(repo, ['diff', '--numstat', '-z', base, hash]),
    runGit(repo, ['diff', '--raw', '-z', base, hash]),
  ])
  return { hash, base, files: mergeFiles(numstatOutput, rawOutput) }
}

/** wire 字母集；porcelain v2 的 `T`（类型变更）并入 M，`.`（v2 的未修改）/ 空格为 null。 */
const STATUS_LETTERS: ReadonlySet<string> = new Set(['A', 'M', 'D', 'R', 'C', 'U'])

function statusLetter(char: string | undefined): GitStatusLetter | null {
  if (char === 'T') return 'M'
  return char !== undefined && STATUS_LETTERS.has(char) ? (char as GitStatusLetter) : null
}

/** XY 之后、路径字段之前的 token 数：`1` 6 个（sub、三个 mode、两个哈希）、`2` 7 个（多一个相似度）、`u` 8 个。 */
const ENTRY_PATH_OFFSET = { '1': 6, '2': 7, u: 8 } as const

/**
 * 解析 `git status --porcelain=v2 -z --branch --untracked-files=all`：`# ` 头给上游与
 * 领先 / 落后；`1` 普通变更（X 暂存列、Y 工作树列）、`2` 重命名 / 复制（-z 下路径字段
 * 后跟一个 NUL 分隔的旧路径字段）、`u` 未合并、`?` 未跟踪。XY 固定占第 3–4 字符，
 * 不按空格切整条记录——空格是合法的列字母。
 */
export function parseStatus(output: string): GitWorkingTree {
  const result: GitWorkingTree = { files: [] }
  // 头行以 `# ` 开头且不含 NUL；若实现以换行而非 NUL 终止头行，同一字段里会串多行，按行拆开
  const units = output.split('\0').flatMap((field) => (field.startsWith('# ') ? field.split('\n') : [field]))
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index]!
    if (unit.startsWith('# ')) {
      const [key, ...rest] = unit.slice(2).split(' ')
      if (key === 'branch.upstream') result.upstream = rest.join(' ')
      else if (key === 'branch.ab') {
        const [ahead = '', behind = ''] = rest
        if (ahead.startsWith('+')) result.ahead = Number(ahead.slice(1))
        if (behind.startsWith('-')) result.behind = Number(behind.slice(1))
      }
      continue
    }
    if (unit.startsWith('? ')) {
      result.files.push({ path: unit.slice(2), staged: null, unstaged: null, untracked: true })
      continue
    }
    const kind = unit.slice(0, 1) as keyof typeof ENTRY_PATH_OFFSET
    if (!(kind in ENTRY_PATH_OFFSET)) continue
    const tokens = unit.slice(5).split(' ')
    const file: GitWorkingTreeFile = {
      path: tokens.slice(ENTRY_PATH_OFFSET[kind]).join(' '),
      staged: statusLetter(unit[2]),
      unstaged: statusLetter(unit[3]),
      untracked: false,
    }
    // -z：`2` 记录的路径字段之后紧跟旧路径字段（独立 NUL 单元）
    if (kind === '2') file.oldPath = units[index + 1]
    result.files.push(file)
    if (kind === '2') index += 1
  }
  return result
}

/** 读取工作区状态：未提交变更（暂存 / 未暂存 / 未跟踪 / 冲突）与相对上游的领先 / 落后。 */
export async function readWorkingTree(repo: string): Promise<GitWorkingTree> {
  const output = await runGit(repo, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'])
  return parseStatus(output)
}
