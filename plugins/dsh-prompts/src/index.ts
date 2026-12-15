import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, statSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { FILE_PATH, SAVE_PATH, type AgentsFile, type FileScope } from './shared'

export const inject: string[] = ['webServer']

const MAX_FILE_BYTES = 1024 * 1024

/** AGENTS.md 文件名：全局档与工作区档同名的固定候选——宿主 dsh-agent-instructions
 *  原生加载这两个位置（全局链第一候选 + 项目链 cwd 级候选），插件只做编辑器，
 *  不再自建文件或注册提示词段。 */
const FILE_NAME = 'AGENTS.md'

/** 桥接路由的插件子协议头（client half 的 createBridgeClient 随 POST 发送）。 */
const HEADER = 'x-dsh-prompts'

function revision(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

async function readFileState(path: string): Promise<Pick<AgentsFile, 'exists' | 'content' | 'revision'>> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, content: '', revision: null }
    }
    throw error
  }
  if (!info.isFile()) throw new HttpError(400, `${path} 不是普通文件，不能通过此面板编辑`)
  if (info.size > MAX_FILE_BYTES) throw new HttpError(413, `${path} 超过 1 MiB，不能通过此面板编辑`)
  const content = await readFile(path, 'utf8')
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) {
    throw new HttpError(413, `${path} 超过 1 MiB，不能通过此面板编辑`)
  }
  return { exists: true, content, revision: revision(content) }
}

function requireRevision(value: unknown): string | null {
  if (value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) return value
  throw new HttpError(400, '缺少有效的文件版本，请重新打开设置页')
}

function checkRevision(actual: AgentsFile, expected: string | null): void {
  if (actual.revision !== expected) {
    throw new HttpError(409, '文件已在其他位置修改，请重新打开设置页后再编辑')
  }
}

function scopeOf(value: unknown): FileScope {
  if (value === 'global' || value === 'workspace') return value
  throw new HttpError(400, 'scope 必须是 global 或 workspace')
}

export function apply(ctx: Context): void {
  // 全局档在挂载时定位一次：与宿主 dsh-agent-instructions 同源（resolveDshHome
  // 读同一 DSH_HOME 环境），保证面板编辑的就是原生加载链读到的文件。
  const globalPath = join(resolveDshHome(), FILE_NAME)
  let writing = Promise.resolve()
  const serialize = async (operation: () => Promise<void>): Promise<void> => {
    const next = writing.then(operation)
    writing = next.catch(() => {})
    await next
  }

  /** 工作区档定位：cwd 由 client 上报（主视图会话的工作目录）。只接受绝对路径
   *  且必须指向已存在的目录——写侧不再递归建目录，浏览器给不出可落盘的任意路径。 */
  const workspacePathOf = async (value: unknown): Promise<string> => {
    const cwd = typeof value === 'string' ? value.trim() : ''
    if (!isAbsolute(cwd)) throw new HttpError(400, '工作区目录必须是绝对路径')
    let info
    try {
      info = await statSync(cwd)
    } catch (error) {
      throw new HttpError(409, `工作区目录不可访问（${errMsg(error)}），请重新打开设置页`)
    }
    if (!info.isDirectory()) throw new HttpError(400, `${cwd} 不是目录`)
    return join(cwd, FILE_NAME)
  }

  const locatePath = async (
    rawScope: unknown,
    rawCwd: unknown,
  ): Promise<{ scope: FileScope; path: string }> => {
    const scope = scopeOf(rawScope)
    return { scope, path: scope === 'global' ? globalPath : await workspacePathOf(rawCwd) }
  }

  registerBridgeRoute(ctx, {
    path: FILE_PATH,
    method: 'GET',
    header: HEADER,
    forbidden: '请求来源或方法不允许',
    handle: async ({ url }) => {
      const { scope, path } = await locatePath(url.searchParams.get('scope'), url.searchParams.get('cwd'))
      return { scope, path, ...(await readFileState(path)) }
    },
  })

  registerBridgeRoute(ctx, {
    path: SAVE_PATH,
    method: 'POST',
    header: HEADER,
    forbidden: '请求来源或方法不允许',
    handle: async ({ body }) => {
      const expected = requireRevision(body.revision)
      if (typeof body.content !== 'string') throw new HttpError(400, '文件内容必须是文本')
      const content = body.content
      if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new HttpError(413, '内容超过 1 MiB')
      const { scope, path } = await locatePath(body.scope, body.cwd)
      await serialize(async () => {
        const current = await readFileState(path)
        checkRevision({ scope, path, ...current }, expected)
        await mkdir(dirname(path), { recursive: true })
        if (!current.exists) {
          try {
            await writeFile(path, content, { encoding: 'utf8', flag: 'wx' })
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
              throw new HttpError(409, '文件已在其他位置创建，请重新打开设置页后再编辑')
            }
            throw error
          }
        } else {
          // 同目录临时文件 + rename（对齐目标文件名），避免读者看到半截文件。
          const temp = join(dirname(path), `.${FILE_NAME}.${randomUUID()}.tmp`)
          try {
            const mode = (await lstat(path)).mode & 0o777
            await writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode })
            await rename(temp, path)
          } finally {
            try {
              await unlink(temp)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            }
          }
        }
      })
      return { scope, path, ...(await readFileState(path)) }
    },
  })
}
