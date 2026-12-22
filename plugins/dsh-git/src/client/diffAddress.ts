import type { GitDiffRequest, GitDiffSource } from '../shared'

export const GIT_DIFF_ADDRESS_PREFIX = 'dsh-resource://git-diff/'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSource(value: unknown): value is GitDiffSource {
  if (!isRecord(value)) return false
  if (value.kind === 'working') return true
  if (value.kind !== 'commit') return false
  return (
    typeof value.hash === 'string' &&
    value.hash.length > 0 &&
    (value.base === undefined || (typeof value.base === 'string' && value.base.length > 0))
  )
}

function isRequest(value: unknown): value is GitDiffRequest {
  return (
    isRecord(value) &&
    typeof value.repo === 'string' &&
    value.repo.length > 0 &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    (value.oldPath === undefined || (typeof value.oldPath === 'string' && value.oldPath.length > 0)) &&
    isSource(value.source)
  )
}

/** 一个文件差异标签的资源地址；相同请求得到同一个地址，重新打开只定位已有标签。 */
export function gitDiffAddress(request: GitDiffRequest): string {
  return `${GIT_DIFF_ADDRESS_PREFIX}${encodeURIComponent(JSON.stringify(request))}`
}

export function parseGitDiffAddress(address: string): GitDiffRequest | undefined {
  if (!address.startsWith(GIT_DIFF_ADDRESS_PREFIX)) return undefined
  try {
    const value: unknown = JSON.parse(decodeURIComponent(address.slice(GIT_DIFF_ADDRESS_PREFIX.length)))
    return isRequest(value) ? value : undefined
  } catch {
    return undefined
  }
}

export function diffFileName(request: GitDiffRequest): string {
  const slash = request.path.lastIndexOf('/')
  return slash === -1 ? request.path : request.path.slice(slash + 1)
}
