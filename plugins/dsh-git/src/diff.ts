import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { probeGit, runGit } from './git'
import type { GitDiffRequest, GitFileDiff } from './shared'

/** 单侧文本上限：超过后不读取、不计算差异，避免把超大文件送进浏览器。 */
const MAX_DIFF_SIDE_BYTES = 512 * 1024
/** git 判定二进制的嗅探窗口（前 8000 字节含 NUL）。 */
const BINARY_SNIFF_BYTES = 8000

class BinaryContentError extends Error {}
class OversizedContentError extends Error {}

function hasNul(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, BINARY_SNIFF_BYTES)
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

async function resolveCommit(repo: string, rev: string): Promise<string> {
  return (await runGit(repo, ['rev-parse', '--verify', `${rev}^{commit}`])).trim()
}

async function headCommit(repo: string): Promise<string | null> {
  const output = await probeGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  return output === null ? null : output.trim()
}

async function firstParent(repo: string, hash: string): Promise<string | null> {
  const fields = (await runGit(repo, ['rev-list', '--parents', '-n', '1', hash])).trim().split(' ')
  return fields[1] ?? null
}

async function readGitBlob(repo: string, rev: string, path: string): Promise<string | null> {
  const spec = `${rev}:${path}`
  const sizeText = await probeGit(repo, ['cat-file', '-s', spec])
  if (sizeText === null) return null
  const size = Number(sizeText.trim())
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`无法读取 Git 对象大小：${spec}`)
  if (size > MAX_DIFF_SIDE_BYTES) throw new OversizedContentError()
  const text = await runGit(repo, ['cat-file', '-p', spec])
  if (text.slice(0, BINARY_SNIFF_BYTES).includes('\0')) throw new BinaryContentError()
  return text
}

async function readWorkingBlob(repo: string, path: string): Promise<string | null> {
  const absolute = resolve(repo, ...path.split('/'))
  const root = resolve(repo)
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
    throw new Error('文件路径超出仓库范围')
  }
  let info
  try {
    info = await stat(absolute)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!info.isFile()) return null
  if (info.size > MAX_DIFF_SIDE_BYTES) throw new OversizedContentError()
  const bytes = await readFile(absolute)
  if (hasNul(bytes)) throw new BinaryContentError()
  return bytes.toString('utf8')
}

/** 读取一个文件在指定来源两侧的文本；二进制与超大文件返回说明类型而非内容。 */
export async function readFileDiff(
  repo: string,
  request: Omit<GitDiffRequest, 'repo'>,
): Promise<GitFileDiff> {
  const oldPath = request.oldPath ?? request.path
  try {
    let oldText: string | null
    let newText: string | null
    if (request.source.kind === 'working') {
      const head = await headCommit(repo)
      oldText = head === null ? null : await readGitBlob(repo, head, oldPath)
      newText = await readWorkingBlob(repo, request.path)
    } else {
      const newRev = await resolveCommit(repo, request.source.hash)
      const oldRev =
        request.source.base === undefined
          ? await firstParent(repo, newRev)
          : await resolveCommit(repo, request.source.base)
      oldText = oldRev === null ? null : await readGitBlob(repo, oldRev, oldPath)
      newText = await readGitBlob(repo, newRev, request.path)
    }
    return { kind: 'text', oldText, newText }
  } catch (error) {
    if (error instanceof BinaryContentError) return { kind: 'binary' }
    if (error instanceof OversizedContentError) return { kind: 'too-large' }
    throw error
  }
}
