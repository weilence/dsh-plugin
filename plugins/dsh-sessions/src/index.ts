import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { migrateSession } from './move'
import { listPresets, migratePreset } from './preset'
import { MIGRATE_PATH, PRESET_PATH, PRESETS_PATH } from './shared'

export const inject = [
  'webServer',
  'connection',
  'connection.authentication',
  'sessions',
  'sessionPersistence',
  'workspaceRegistry',
]

export interface Config {
  /** 会话存储根目录；缺省按官方 dsh-home-paths 解析到 `$DSH_HOME/sessions`。 */
  sessionsRoot?: string
}

/** 桥接路由的插件子协议头（client half 的 createBridgeClient 随 POST 发送）。 */
const SESSIONS_HEADER = 'x-dsh-sessions'

/** 桥接路由的统一认证文案（与迁移前的 guard 文案一字不差）。 */
const GUARD = {
  unauthorized: '会话管理请求未通过宿主认证',
  sourceForbidden: '请求来源不允许',
  forbidden: '请求来源、方法或协议标记不允许',
} as const

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new HttpError(400, `缺少有效的 ${field}`)
  return value
}

export function apply(ctx: Context, config: Config = {}): void {
  if (
    config.sessionsRoot !== undefined &&
    (!config.sessionsRoot || typeof config.sessionsRoot !== 'string')
  ) {
    throw new Error('dsh-sessions.sessionsRoot 必须是会话存储根目录路径')
  }
  // 官方持久化服务不暴露磁盘手术入口；存储根只能显式配置或按官方 home 约定解析。
  const sessionsRoot = resolve(config.sessionsRoot ?? dshHomePath('sessions'))
  let busy = false
  const exclusive = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (busy) throw new HttpError(409, '另一个会话存储操作正在进行，请稍后重试')
    busy = true
    try {
      return await operation()
    } finally {
      busy = false
    }
  }

  registerBridgeRoute(ctx, {
    path: MIGRATE_PATH,
    method: 'POST',
    header: SESSIONS_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const sessionId = requiredText(body.sessionId, 'sessionId')
      const workspaceId = requiredText(body.workspaceId, 'workspaceId')
      return exclusive(() => migrateSession(ctx, sessionsRoot, { sessionId, workspaceId }))
    },
  })

  registerBridgeRoute(ctx, {
    path: PRESETS_PATH,
    method: 'POST',
    header: SESSIONS_HEADER,
    ...GUARD,
    handle: async () => ({ presets: await listPresets(ctx) }),
  })

  registerBridgeRoute(ctx, {
    path: PRESET_PATH,
    method: 'POST',
    header: SESSIONS_HEADER,
    ...GUARD,
    handle: async ({ body }) => {
      const sessionId = requiredText(body.sessionId, 'sessionId')
      const toPreset = requiredText(body.toPreset, 'toPreset')
      return exclusive(() => migratePreset(ctx, sessionsRoot, { sessionId, toPreset }))
    },
  })
}
