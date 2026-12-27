import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { InvalidRefNameError, isHash, isRefKey, runGitAction } from './actions'
import { readFileDiff } from './diff'
import { readCommitFiles, readGitLog, readSyncChanges, readWorkingTree } from './log'
import { scanGitRepositories } from './scan'
import {
  ACTION_PATH,
  DIFF_PATH,
  FILES_PATH,
  GIT_HEADER,
  LOG_PATH,
  MAX_PAGE_SIZE,
  REPOS_PATH,
  STATUS_PATH,
  SYNC_PATH,
  type GitAction,
  type GitDiffRequest,
  type GitDiffSource,
} from './shared'

export const inject = ['webServer']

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

/**
 * 额外的扫描根（会话所在工作区环境的其余目录）：每项必须是绝对路径；已删除、
 * 不是目录或不可访问的条目按不可用跳过，不让一个陈旧的环境目录拖垮整次扫描。
 */
async function scanExtraRoots(value: unknown): Promise<string[]> {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new HttpError(400, 'roots 必须是目录列表')
  const roots: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0 || !isAbsolute(item))
      throw new HttpError(400, 'roots 的每一项必须是绝对目录路径')
    try {
      roots.push(await existingDirectory(item, 'roots'))
    } catch {
      // 环境里已不可用的目录不参与扫描。
    }
  }
  return roots
}

function optionalCount(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new HttpError(400, `${field} 必须是 ${min} 到 ${max} 的整数`)
  return value
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max)
    throw new HttpError(400, `${field} 必须是不超过 ${max} 字符的文本`)
  return value
}

function optionalRef(value: unknown, field: string) {
  if (value === undefined) return undefined
  if (!isRefKey(value)) throw new HttpError(400, `缺少有效的 ${field}`)
  return value
}

function hashField(value: unknown, field: string): string {
  if (!isHash(value)) throw new HttpError(400, `缺少有效的 ${field}`)
  return value
}

function nameField(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || value.startsWith('-'))
    throw new HttpError(400, '缺少有效的 name')
  return value
}

function relativePathField(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4096 ||
    value.includes('\0') ||
    value.startsWith('/') ||
    value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  )
    throw new HttpError(400, `缺少有效的 ${field}`)
  return value
}

function diffSourceField(value: unknown): GitDiffSource {
  if (typeof value !== 'object' || value === null) throw new HttpError(400, '缺少有效的 source')
  const source = value as Record<string, unknown>
  if (source.kind === 'working') return { kind: 'working' }
  if (source.kind !== 'commit') throw new HttpError(400, '缺少有效的 source.kind')
  const hash = hashField(source.hash, 'hash')
  if (source.base === undefined) return { kind: 'commit', hash }
  return { kind: 'commit', hash, base: hashField(source.base, 'base') }
}

/** 写操作的参数按类型逐一校验；名称的引用规则交给 git check-ref-format（见 actions.ts）。 */
function parseAction(value: unknown): GitAction {
  if (typeof value !== 'object' || value === null) throw new HttpError(400, '缺少有效的 action')
  const action = value as Record<string, unknown>
  switch (action.type) {
    case 'checkoutDetached':
    case 'cherryPick':
      return { type: action.type, hash: hashField(action.hash, 'hash') }
    case 'checkoutRef':
      return { type: action.type, ref: optionalRef(action.ref, 'ref')! }
    case 'createBranch':
    case 'createTag':
      return { type: action.type, name: nameField(action.name), hash: hashField(action.hash, 'hash') }
    case 'deleteRef': {
      if (typeof action.force !== 'boolean') throw new HttpError(400, '缺少有效的 force')
      return { type: action.type, ref: optionalRef(action.ref, 'ref')!, force: action.force }
    }
    default:
      throw new HttpError(400, '未知的 action 类型')
  }
}

export function apply(ctx: Context): void {
  registerBridgeRoute(ctx, {
    path: REPOS_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) =>
      scanGitRepositories(await existingDirectory(body.cwd, 'cwd'), {
        extraRoots: await scanExtraRoots(body.roots),
      }),
  })

  registerBridgeRoute(ctx, {
    path: LOG_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) =>
      readGitLog(await existingDirectory(body.repo, 'repo'), {
        skip: optionalCount(body.skip, 'skip', 0, 1_000_000),
        limit: optionalCount(body.limit, 'limit', 1, MAX_PAGE_SIZE),
        query: optionalText(body.query, 'query', 200),
        ref: optionalRef(body.ref, 'ref'),
      }),
  })

  registerBridgeRoute(ctx, {
    path: FILES_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const repo = await existingDirectory(body.repo, 'repo')
      const hash = hashField(body.hash, 'hash')
      if (body.base === undefined) return readCommitFiles(repo, hash)
      return readCommitFiles(repo, hash, hashField(body.base, 'base'))
    },
  })

  registerBridgeRoute(ctx, {
    path: SYNC_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const repo = await existingDirectory(body.repo, 'repo')
      const direction = body.direction
      if (direction !== 'incoming' && direction !== 'outgoing')
        throw new HttpError(400, '缺少有效的 direction')
      if (typeof body.upstream !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(body.upstream))
        throw new HttpError(400, '缺少有效的 upstream')
      return readSyncChanges(repo, { direction, upstream: body.upstream })
    },
  })

  registerBridgeRoute(ctx, {
    path: STATUS_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => readWorkingTree(await existingDirectory(body.repo, 'repo')),
  })

  registerBridgeRoute(ctx, {
    path: DIFF_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const repo = await existingDirectory(body.repo, 'repo')
      const request: Omit<GitDiffRequest, 'repo'> = {
        path: relativePathField(body.path, 'path'),
        source: diffSourceField(body.source),
      }
      if (body.oldPath !== undefined) request.oldPath = relativePathField(body.oldPath, 'oldPath')
      return readFileDiff(repo, request)
    },
  })

  registerBridgeRoute(ctx, {
    path: ACTION_PATH,
    method: 'POST',
    header: GIT_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const repo = await existingDirectory(body.repo, 'repo')
      const action = parseAction(body.action)
      try {
        await runGitAction(repo, action)
      } catch (error) {
        // 名称不合引用规则是客户端可修正的输入错误，其余 git 失败原样 500 带 stderr 首行
        if (error instanceof InvalidRefNameError) throw new HttpError(400, error.message)
        throw error
      }
      return { ok: true }
    },
  })
}
