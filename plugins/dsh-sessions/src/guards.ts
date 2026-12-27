import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, parse } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId, SessionStore } from '@deepseek-ai/dsh-session'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError } from '@dsh-plugins/shared/http'

/** 各操作共用的受控闸门：目标目录、加载状态、活动复查与写锁尽力互斥。 */

export function describeActivity(activity: readonly SessionActivity[]): string {
  return activity
    .map((entry) =>
      entry.items?.length
        ? `${entry.kind}：${entry.items.map((item) => item.label ?? item.id).join('、')}`
        : entry.kind,
    )
    .join('、')
}

export async function targetCwd(cwd: string): Promise<string> {
  if (
    typeof cwd !== 'string' ||
    cwd.trim() === '' ||
    !isAbsolute(cwd) ||
    cwd.includes('\0') ||
    (process.platform === 'win32' && ['\\', '/'].includes(parse(cwd).root))
  ) {
    throw new HttpError(400, '目标工作目录必须是本机存在的绝对目录')
  }
  let canonical: string
  try {
    canonical = await realpath(cwd)
  } catch (error) {
    throw new HttpError(400, `目标工作目录不存在或无法访问：${errMsg(error)}`)
  }
  if (!(await stat(canonical)).isDirectory()) throw new HttpError(400, `目标工作目录不是目录：${cwd}`)
  return canonical
}

/** 已加载的会话由宿主持有活内存态与追加路径，绕过它做磁盘手术会制造僵尸写入；一律拒绝。 */
export function assertNotLoaded(ctx: Context, id: SessionId): void {
  // host 进程的 ctx.sessions 就是官方 SessionStore；类型面与客户端 ISessions 经同名声明合并
  // 相遇，实际归属取决于声明进入程序的顺序。这里显式按宿主侧类型取用，不依赖该顺序。
  const store = ctx.sessions as unknown as Pick<SessionStore, 'get'>
  if (store.get(id) !== undefined) {
    // 宿主对打开过的会话长期持有（官方 RPC 面没有卸载入口，归档也只停活动不清内存），
    // 文案只指向唯一可行的出路：重启宿主。
    throw new HttpError(
      409,
      `会话「${id}」仍加载在宿主内存中（宿主在会话被打开后会持续持有，直至重启），请重启宿主后重试`,
    )
  }
}

/** 删除时刻经官方活动 waterfall 复查：仍有回合、子代理、后台任务或定时活动即拒绝。 */
export async function assertIdle(ctx: Context, id: SessionId): Promise<void> {
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () =>
    Promise.resolve([]),
  )
  if (activity.length > 0) {
    throw new HttpError(409, `会话仍有进行中的活动，已拒绝：${describeActivity(activity)}`)
  }
}

/**
 * 写锁尽力闸门：抢到官方写锁则持锁操作（防其他进程并发写）。宿主对已加载会话长期持有
 * 写句柄且不释放，占用错误只可能是宿主自身的空闲句柄——已由加载检查挡住活跃写入，
 * 其余错误显式拒绝。返回 `undefined` 表示锁被宿主空闲句柄占用，按既有边界继续。
 */
export async function acquireWriteLock(ctx: Context, id: SessionId): Promise<SessionHandle | undefined> {
  try {
    return await ctx.sessionPersistence.open(id, 'write')
  } catch (error) {
    if (error instanceof SessionAlreadyOwnedError) return undefined
    throw error
  }
}

export async function releaseLock(handle: SessionHandle | undefined): Promise<void> {
  if (handle === undefined) return
  try {
    await handle.close()
  } catch {
    // 数据操作结果已定，锁释放失败不回滚也不阻断后续清理。
  }
}
