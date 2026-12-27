import { createBridgeClient } from '@dsh-plugins/shared/api'
import {
  ACTION_PATH,
  DIFF_PATH,
  FILES_PATH,
  GIT_HEADER,
  LOG_PATH,
  REPOS_PATH,
  STATUS_PATH,
  SYNC_PATH,
  type GitAction,
  type GitCommitFiles,
  type GitDiffRequest,
  type GitFileDiff,
  type GitLog,
  type GitLogRequest,
  type GitRepoScan,
  type GitSyncRequest,
  type GitWorkingTree,
} from '../shared'

const bridge = createBridgeClient(GIT_HEADER)

export function scanRepos(
  cwd: string,
  signal: AbortSignal,
  extraRoots: readonly string[] = [],
): Promise<GitRepoScan> {
  return bridge.request(REPOS_PATH, {
    method: 'POST',
    body: JSON.stringify({ cwd, ...(extraRoots.length > 0 ? { roots: extraRoots } : {}) }),
    signal,
  })
}

export function readWorkingTree(repo: string, signal: AbortSignal): Promise<GitWorkingTree> {
  return bridge.request(STATUS_PATH, { method: 'POST', body: JSON.stringify({ repo }), signal })
}

/** 提交图一页：skip 已加载的条数，limit 每页条数，query / ref 服务端筛选。 */
export function readLog(
  repo: string,
  query: Omit<GitLogRequest, 'repo'>,
  signal: AbortSignal,
): Promise<GitLog> {
  return bridge.request(LOG_PATH, { method: 'POST', body: JSON.stringify({ ...query, repo }), signal })
}

/** 文件变更清单：基准缺省相对第一父提交；传入 / 传出的差异带 base。 */
export function readCommitFiles(
  repo: string,
  hash: string,
  signal: AbortSignal,
  base?: string,
): Promise<GitCommitFiles> {
  return bridge.request(FILES_PATH, {
    method: 'POST',
    body: JSON.stringify({ repo, hash, ...(base === undefined ? {} : { base }) }),
    signal,
  })
}

export function readSyncChanges(
  repo: string,
  request: Omit<GitSyncRequest, 'repo'>,
  signal: AbortSignal,
): Promise<GitCommitFiles> {
  return bridge.request(SYNC_PATH, { method: 'POST', body: JSON.stringify({ ...request, repo }), signal })
}

/** 单个文件的差异内容：文本给两侧全文，二进制 / 过大只给说明类型。 */
export function readFileDiff(request: GitDiffRequest, signal: AbortSignal): Promise<GitFileDiff> {
  return bridge.request(DIFF_PATH, {
    method: 'POST',
    body: JSON.stringify(request),
    signal,
  })
}

/** 写操作：失败抛出带服务端原因（git stderr 首行）的错误。 */
export async function runAction(repo: string, action: GitAction): Promise<void> {
  await bridge.request(ACTION_PATH, { method: 'POST', body: JSON.stringify({ repo, action }) })
}
