export const REPOS_PATH = '/plugins/dsh-git/repos'
export const LOG_PATH = '/plugins/dsh-git/log'
export const FILES_PATH = '/plugins/dsh-git/files'
export const SYNC_PATH = '/plugins/dsh-git/sync'
export const STATUS_PATH = '/plugins/dsh-git/status'
export const ACTION_PATH = '/plugins/dsh-git/action'
export const DIFF_PATH = '/plugins/dsh-git/diff'
export const GIT_HEADER = 'x-dsh-git'

/** 提交图分页：每页条数默认 50（VS Code 同款），单次请求上限 1000。 */
export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 1000

/** 仓库形态：.git 目录（standard）、.git 文件指向外部 git 目录（linked，worktree / 子模块）、裸仓库（bare）。 */
export type GitRepoKind = 'standard' | 'linked' | 'bare'

export interface GitRepoInfo {
  /** 仓库根目录绝对路径；裸仓库即仓库目录本身。 */
  root: string
  /** 根目录名。 */
  name: string
  /** 发现该仓库的扫描根目录；relPath 相对它解析。 */
  scanRoot: string
  /** 相对扫描根的路径；扫描根本身是仓库时为 '.'。 */
  relPath: string
  kind: GitRepoKind
  /** HEAD 解析出的分支名；detached HEAD 时缺省。 */
  branch?: string
  /** detached HEAD 的短提交号。 */
  head?: string
  /** origin 远端 URL。 */
  remote?: string
}

export interface GitRepoScan {
  /** 扫描根绝对路径。 */
  root: string
  /** 本次扫描覆盖的全部根目录：会话主目录在前，其后为并入的环境目录（去重，跳过嵌套与不可用目录）。 */
  roots: string[]
  repos: GitRepoInfo[]
  /** 目录或仓库数量超过扫描上限时为 true；深度之外未访问的目录不算截断。 */
  truncated: boolean
}

export interface GitRepoScanRequest {
  cwd: string
  /** 会话所在工作区环境的全部目录；主目录可一并传入，宿主统一去重并跳过嵌套与不可用目录。 */
  roots?: string[]
}

export interface GitCommitInfo {
  hash: string
  /** 父提交，拓扑序在前；多父即合并提交。 */
  parents: string[]
  authorName: string
  authorEmail: string
  /** 作者时间，Unix 秒。 */
  timestamp: number
  subject: string
  /** 提交正文（subject 之外的消息体）；无正文为空字符串。 */
  body: string
  /** 当前检出的本地分支短名；HEAD 指向的提交上给出。 */
  headBranch?: string
  /** 指向该提交的本地分支短名。 */
  branches: string[]
  /** 指向该提交的远端分支（含 remote 名，如 origin/main）。 */
  remotes: string[]
  /** 指向该提交的标签短名。 */
  tags: string[]
}

/** 仓库的全部引用（for-each-ref，按 refname 排序）：引用筛选的选项来源，与分页无关。 */
export interface GitRefs {
  branches: string[]
  remotes: string[]
  tags: string[]
}

/** 引用键：带命名空间前缀，分支与标签同名时不混淆；host 侧映射为完整 refname。 */
export type RefKey = `branch/${string}` | `remote/${string}` | `tag/${string}`

/** 引用键对应的完整 refname（git 修订名）。 */
export function refToRevision(key: RefKey): string {
  const kind = key.slice(0, key.indexOf('/'))
  const name = key.slice(key.indexOf('/') + 1)
  return kind === 'branch'
    ? `refs/heads/${name}`
    : kind === 'remote'
      ? `refs/remotes/${name}`
      : `refs/tags/${name}`
}

export interface GitLog {
  commits: GitCommitInfo[]
  /** 本次窗口之外还有提交（分页未到底）。 */
  hasMore: boolean
  /** HEAD 指向的提交（完整哈希）；空仓库为 null。 */
  head: string | null
  refs: GitRefs
}

export interface GitLogRequest {
  repo: string
  /** 跳过的提交数（已加载的条数）。 */
  skip?: number
  /** 最多返回的提交数。 */
  limit?: number
  /** 搜索词：匹配提交信息（主题 / 正文）或作者，不区分大小写；空白等同无搜索。 */
  query?: string
  /** 引用筛选：只看该引用的祖先链；缺省看全部引用。 */
  ref?: RefKey
}

export interface GitFileChange {
  /** 变更后路径；重命名即新路径。 */
  path: string
  /** 重命名的旧路径；非重命名缺省。 */
  oldPath?: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  /** 新增行数；二进制文件缺省。 */
  added?: number
  /** 删除行数；二进制文件缺省。 */
  deleted?: number
}

export interface GitCommitFiles {
  hash: string
  /** 对比基准（传入 / 传出节点的合并基）；普通提交缺省（相对第一父提交）。 */
  base?: string
  files: GitFileChange[]
}

export interface GitCommitFilesRequest {
  repo: string
  hash: string
  /** 对比基准提交；缺省按第一父提交（合并提交即合入内容）。 */
  base?: string
}

/** 传入 / 传出：本地 HEAD 与上游分支之间的差异文件清单（相对合并基）。 */
export interface GitSyncRequest {
  repo: string
  /** incoming = 上游有而本地没有的变更；outgoing = 本地有而上游没有的变更。 */
  direction: 'incoming' | 'outgoing'
  /** 上游分支（含 remote 名，如 origin/main）。 */
  upstream: string
}

/** 写操作（右键菜单）：全部 spawn git，名称经 check-ref-format 校验。 */
export type GitAction =
  /** 分离 HEAD 检出到某提交。 */
  | { type: 'checkoutDetached'; hash: string }
  /** 检出引用：本地分支切换过去，远端 / 标签分离检出。 */
  | { type: 'checkoutRef'; ref: RefKey }
  /** 在某提交上创建分支并切换过去（VS Code 同款）。 */
  | { type: 'createBranch'; name: string; hash: string }
  /** 在某提交上创建标签。 */
  | { type: 'createTag'; name: string; hash: string }
  /** 把某提交摘取到当前分支。 */
  | { type: 'cherryPick'; hash: string }
  /** 删除引用：本地分支 / 远端跟踪分支 / 标签；force 对未合并分支也删。 */
  | { type: 'deleteRef'; ref: RefKey; force: boolean }

export interface GitActionRequest {
  repo: string
  action: GitAction
}

/** 状态字母（git 惯用记号，跨语言不翻译）；U 为未合并（冲突）。 */
export type GitStatusLetter = 'A' | 'M' | 'D' | 'R' | 'C' | 'U'

export interface GitWorkingTreeFile {
  path: string
  /** 重命名 / 复制的旧路径。 */
  oldPath?: string
  /** 暂存区（index）列的状态；该列无变更为 null。 */
  staged: GitStatusLetter | null
  /** 工作树列的状态；该列无变更为 null。 */
  unstaged: GitStatusLetter | null
  /** 未跟踪文件（`??`），此时两列均为 null。 */
  untracked: boolean
}

export interface GitWorkingTree {
  /** 上游分支（含 remote 名）；无上游或缺省。 */
  upstream?: string
  /** 领先上游的提交数；无上游时缺省。 */
  ahead?: number
  /** 落后上游的提交数；无上游时缺省。 */
  behind?: number
  files: GitWorkingTreeFile[]
}

export interface GitWorkingTreeRequest {
  repo: string
}

/** 文件差异的比较来源：提交（可显式给基准）或 HEAD 对当前工作区。 */
export type GitDiffSource = { kind: 'commit'; hash: string; base?: string } | { kind: 'working' }

/** 打开单个文件差异所需的全部坐标；同时编码在右侧栏 `git-diff` 资源地址里。 */
export interface GitDiffRequest {
  repo: string
  /** 变更后的仓库相对路径（`/` 分隔）。 */
  path: string
  /** 重命名的旧路径；非重命名缺省。 */
  oldPath?: string
  source: GitDiffSource
}

/** 单个文件的文本比较结果；二进制 / 过大只返回说明类型，不携带内容。 */
export type GitFileDiff =
  | { kind: 'text'; oldText: string | null; newText: string | null }
  | { kind: 'binary' }
  | { kind: 'too-large' }
