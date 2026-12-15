import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { readCommitFiles, readGitLog } from './log'
import { locateGitRepository, scanGitRepositories } from './scan'
import {
  DEFAULT_LOG_LIMIT,
  FILES_PATH,
  GIT_HEADER,
  LOCATE_PATH,
  LOG_PATH,
  MAX_LOG_LIMIT,
  REPOS_PATH,
} from './shared'

export const inject = ['webServer', 'connection', 'connection.authentication']

/** 桥接路由的统一认证文案（与迁移前的 guard 文案一字不差）。 */
const GUARD = {
  unauthorized: 'Git 插件请求未通过宿主认证',
  sourceForbidden: '请求来源不允许',
  forbidden: '请求来源、方法或协议标记不允许',
} as const

async function existingDirectory(value: unknown, field: string): Promise<string> {
  if (typeof value !== 'string' || value.trim().length === 0) throw new HttpError(400, `缺少有效的 ${field}`)
  const dir = resolve(value)
  try {
    const info = await stat(dir)
    if (!info.isDirectory()) throw new HttpError(400, `${field} 必须是目录`)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, `目录不可访问：${errMsg(error)}`)
  }
  return dir
}

function logLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LOG_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LOG_LIMIT)
    throw new HttpError(400, `limit 必须是 1 到 ${MAX_LOG_LIMIT} 的整数`)
  return value
}

export function apply(ctx: Context): void {
  registerBridgeRoute(ctx, {
    path: REPOS_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => scanGitRepositories(await existingDirectory(body.cwd, 'cwd')),
  })

  registerBridgeRoute(ctx, {
    path: LOG_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => readGitLog(await existingDirectory(body.repo, 'repo'), logLimit(body.limit)),
  })

  registerBridgeRoute(ctx, {
    path: FILES_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const repo = await existingDirectory(body.repo, 'repo')
      if (typeof body.hash !== 'string' || !/^[0-9a-f]{4,40}$/i.test(body.hash))
        throw new HttpError(400, '缺少有效的 hash')
      return readCommitFiles(repo, body.hash)
    },
  })

  registerBridgeRoute(ctx, {
    path: LOCATE_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => ({
      repoRoot: await locateGitRepository(
        await existingDirectory(body.cwd, 'cwd'),
        await existingDirectory(body.dir, 'dir'),
      ),
    }),
  })
}
