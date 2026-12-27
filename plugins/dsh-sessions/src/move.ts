import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError } from '@dsh-plugins/shared/http'
import { assertIdle, assertNotLoaded, acquireWriteLock, releaseLock, targetCwd } from './guards'
import {
  assertSessionDirectory,
  assertSessionId,
  encodeArtifactBytes,
  encodeIdSegment,
  encodeProjectKey,
  locateSessionArtifact,
  readSessionArtifactFile,
  writeTempFile,
} from './surgery'

/**
 * 原地跨工作区迁移：改写日志头 cwd 并把工件发布到目标项目目录，历史事件逐字节保留。
 * 冷会话限定——活会话需要重绑宿主内部写入路径，官方契约不暴露，已加载一律拒绝。
 */

export interface MigrateResult {
  ok: true
  moved: boolean
  attached: boolean
  membershipPending?: string
}

export interface MigrateInput {
  sessionId: string
  workspaceId: string
  /** 目标工作区已保存环境里的目标目录；缺省取主目录，指定时必须是环境现有目录之一。 */
  targetDirectory?: string
}

/**
 * 冷会话的工作目录投影从事件日志折叠，不从日志头 cwd 重新初始化：日志里已有
 * `working-directory/change` 历史时必须补记一条新事件，否则恢复后回到旧目录。
 * 0.4 起属于工作区的会话还会记下跟随环境的 `environment/change`，迁移到目标工作区
 * 时同样追加一条指向目标默认环境的事件；只有全部行可解析且 seq 连续才允许追加。
 */
function rehomeColdSession(bodyText: string, targetPath: string, targetEnvironmentId: string): string {
  if (bodyText === '') return bodyText
  const lines = bodyText.slice(0, -1).split('\n')
  let lastWorkingDirectory: string | undefined
  let lastEnvironment: string | undefined
  let sequential = true
  for (const [index, line] of lines.entries()) {
    let event: { seq?: unknown; type?: unknown; data?: { cwd?: unknown; id?: unknown } }
    try {
      event = JSON.parse(line) as typeof event
    } catch {
      sequential = false
      continue
    }
    if (event.seq !== index) sequential = false
    if (event.type === 'working-directory/change' && typeof event.data?.cwd === 'string') {
      lastWorkingDirectory = event.data.cwd
    } else if (event.type === 'environment/change' && typeof event.data?.id === 'string') {
      lastEnvironment = event.data.id
    }
  }
  const appended: Array<{ type: string; data: Record<string, string> }> = []
  if (lastWorkingDirectory !== undefined && lastWorkingDirectory !== targetPath) {
    appended.push({ type: 'working-directory/change', data: { cwd: targetPath } })
  }
  if (lastEnvironment !== undefined && lastEnvironment !== targetEnvironmentId) {
    appended.push({ type: 'environment/change', data: { id: targetEnvironmentId } })
  }
  if (appended.length === 0) return bodyText
  if (!sequential) {
    throw new HttpError(
      409,
      '会话日志存在非连续 seq 或不可解析行，无法安全追加迁移事件，已取消迁移；原始会话保持原状',
    )
  }
  const time = Date.now()
  const events = appended.map((event, offset) =>
    JSON.stringify({ ...event, seq: lines.length + offset, time }),
  )
  return `${bodyText}${events.join('\n')}\n`
}

/**
 * 0.4 的 `attachSession` 在会话已归其他工作区所有时拒绝；先把旧账本摘除再挂到
 * 目标，挂载失败则把已摘除的原归属恢复回去。
 */
async function transferWorkspaceMembership(
  ctx: Context,
  target: Workspace,
  id: SessionId,
): Promise<{ attached: boolean; membershipPending?: string }> {
  const detached: Workspace[] = []
  const detachErrors: string[] = []
  const alreadyAttached = target.sessionIds.includes(id)
  for (const owner of ctx.workspaceRegistry.list()) {
    if (owner.id === target.id || !owner.sessionIds.includes(id)) continue
    try {
      await owner.detachSession(id)
      detached.push(owner)
    } catch (error) {
      detachErrors.push(errMsg(error))
    }
  }
  const detachNote = detachErrors.length === 0 ? '' : `从旧工作区移除失败：${detachErrors.join('；')}`
  if (alreadyAttached) {
    return detachNote === ''
      ? { attached: true }
      : { attached: true, membershipPending: `文件无需移动，但${detachNote}` }
  }
  try {
    await target.attachSession(id)
    return detachNote === ''
      ? { attached: true }
      : { attached: true, membershipPending: `已归入目标工作区，但${detachNote}` }
  } catch (error) {
    const rollbackErrors: string[] = []
    for (const owner of detached) {
      try {
        await owner.attachSession(id)
      } catch (rollbackError) {
        rollbackErrors.push(errMsg(rollbackError))
      }
    }
    let pending = `归入目标工作区失败：${errMsg(error)}`
    if (detachNote !== '') pending += `；${detachNote}`
    if (rollbackErrors.length > 0) pending += `；恢复原工作区归属失败：${rollbackErrors.join('；')}`
    else if (detached.length > 0) pending += '；已恢复原工作区归属'
    return { attached: false, membershipPending: pending }
  }
}

export async function migrateSession(
  ctx: Context,
  sessionsRoot: string,
  input: MigrateInput,
): Promise<MigrateResult> {
  const id = assertSessionId(input.sessionId)
  const workspace = ctx.workspaceRegistry.get(input.workspaceId as WorkspaceId)
  if (workspace === undefined) throw new HttpError(400, '目标工作区不存在，请重新选择')
  const targetEnvironmentId = workspace.defaultEnvironmentId
  const environment = ctx.workspaceRegistry.environments.require(targetEnvironmentId)
  const targetPath = await targetCwd(
    input.targetDirectory ?? ctx.workspaceRegistry.environments.mainDirectory(targetEnvironmentId),
  )
  if (!environment.resources.some((resource) => resource.path === targetPath)) {
    throw new HttpError(400, '目标目录不在该工作区的已保存环境目录中，请重新选择')
  }
  const snapshot = await ctx.sessionPersistence.stat(id)
  if (snapshot === undefined) throw new HttpError(409, '会话没有已存储的日志，无法迁移')
  if (snapshot.header.origin === 'subagent') throw new HttpError(409, '子会话不提供迁移，请迁移其主会话')
  if (snapshot.formatStatus === 'migration-required') {
    throw new HttpError(409, '会话日志是旧代格式，请先在宿主中打开该会话完成格式升级后重试')
  }
  if (snapshot.header.cwd !== undefined) {
    let current: string | undefined
    try {
      current = await realpath(snapshot.header.cwd)
    } catch {
      // 原目录已不存在或不可解析时匹配不到任何工作区，继续迁移。
    }
    if (current === targetPath) {
      // 快路径：规范 cwd 已等于目标主目录，文件无需移动，只转移账本成员资格。
      return { ok: true, moved: false, ...(await transferWorkspaceMembership(ctx, workspace, id)) }
    }
  }
  assertNotLoaded(ctx, id)
  await assertIdle(ctx, id)

  const handle = await acquireWriteLock(ctx, id)
  try {
    const artifact = await locateSessionArtifact(sessionsRoot, id)
    await assertSessionDirectory(sessionsRoot, artifact.dir, id)
    const content = await readSessionArtifactFile(join(artifact.dir, artifact.filename), artifact.zstd)
    if (content.header.id !== id) throw new HttpError(409, '会话工件头行 id 与请求不符，拒绝迁移')

    const bodyText = rehomeColdSession(content.bodyText, targetPath, targetEnvironmentId)
    const headerText = JSON.stringify({ ...content.header, cwd: targetPath })
    const bytes = await encodeArtifactBytes(headerText, bodyText, artifact.zstd)

    const toDir = join(sessionsRoot, encodeProjectKey(targetPath), encodeIdSegment(id))
    await mkdir(toDir, { recursive: true })
    await assertSessionDirectory(sessionsRoot, toDir, id)
    const newPath = join(toDir, artifact.filename)
    const occupied = await stat(newPath).then(
      () => true,
      (error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      },
    )
    if (artifact.dir !== toDir && occupied) {
      throw new HttpError(409, `目标位置已有会话工件，拒绝覆盖：${newPath}`)
    }
    const hidden = `${join(artifact.dir, artifact.filename)}.${randomBytes(6).toString('hex')}.bak`
    // 先隐藏旧工件（非规范文件名对官方后端不可见），再发布新工件；崩溃时宁可短暂缺失也不出现重复 id。
    await rename(join(artifact.dir, artifact.filename), hidden)
    try {
      const temp = await writeTempFile(newPath, bytes)
      await rename(temp, newPath)
    } catch (error) {
      try {
        await rename(hidden, join(artifact.dir, artifact.filename))
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `迁移发布失败且回滚失败；原始会话保留在 ${hidden}，新文件留在 ${toDir}`,
        )
      }
      throw new HttpError(500, `迁移发布失败，原始会话已恢复: ${errMsg(error)}`)
    }
    await rm(artifact.dir, { recursive: true, force: true })
  } finally {
    await releaseLock(handle)
  }

  // 文件已在新位置；账本转移失败会回滚归属并保留待补挂提示，重试走快路径。
  return { ok: true, moved: true, ...(await transferWorkspaceMembership(ctx, workspace, id)) }
}
