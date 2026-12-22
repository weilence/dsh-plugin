import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const GIT_TIMEOUT_MS = 10_000
/** 写操作（checkout / cherry-pick）可能改写工作区文件，给更长的超时。 */
const GIT_WRITE_TIMEOUT_MS = 60_000
const MAX_BUFFER = 8 * 1024 * 1024

/** 空仓库：git log 在没有任何提交时以非零退出，语义上是空结果而非错误。 */
export class NoCommitsError extends Error {}

/** 只读查询不加索引锁，避免无谓的 .git/index 写入；写操作需要锁，沿用进程环境。 */
function gitEnv(readonly: boolean): NodeJS.ProcessEnv {
  return readonly ? { ...process.env, GIT_OPTIONAL_LOCKS: '0' } : process.env
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? text.trim()
}

/**
 * 在仓库目录 spawn git（execFile 无 shell、args 数组直传），返回 stdout。
 * 失败抛出带 git 首行 stderr 的 Error；git 缺失给明确的中文原因。
 */
async function execGit(
  repo: string,
  args: readonly string[],
  options: { write?: boolean } = {},
): Promise<
  { stdout: string } | { failure: { code: string | number | undefined; stderr: string; message: string } }
> {
  try {
    const { stdout } = await exec('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      timeout: options.write ? GIT_WRITE_TIMEOUT_MS : GIT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      env: gitEnv(!options.write),
    })
    return { stdout }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    const stderr = (error as { stderr?: string } | null)?.stderr ?? ''
    return {
      failure: {
        code,
        stderr,
        message:
          code === 'ENOENT'
            ? 'git 不可用：PATH 中未找到 git 可执行文件'
            : firstLine(stderr) || (error instanceof Error ? error.message : String(error)),
      },
    }
  }
}

export async function runGit(
  repo: string,
  args: readonly string[],
  options: { write?: boolean } = {},
): Promise<string> {
  const result = await execGit(repo, args, options)
  if ('stdout' in result) return result.stdout
  if (result.failure.stderr.includes('does not have any commits yet')) throw new NoCommitsError()
  throw new Error(result.failure.message)
}

/** 只读存在性探测：git 以非零退出表达「没有这个对象 / 引用」时返回 null；git 不可用仍抛出。 */
export async function probeGit(repo: string, args: readonly string[]): Promise<string | null> {
  const result = await execGit(repo, args)
  if ('stdout' in result) return result.stdout
  if (result.failure.code === 'ENOENT') throw new Error(result.failure.message)
  if (typeof result.failure.code === 'number') return null
  throw new Error(result.failure.message)
}
