import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { createGatedTools } from '@dsh-plugins/shared/tools'
import { runGlab } from './glab'
import { buildTools } from './tools'
import { createSitesManager, validateSiteDraft, type SitesManager, type SitesManagerOptions } from './sites'
import {
  API_HEADER,
  CWD_PATH,
  DELETE_PATH,
  hostOf,
  SAVE_PATH,
  SITES_PATH,
  TEST_PATH,
  type CwdRequest,
  type DeleteRequest,
  type GlabStatusView,
  type SaveRequest,
  type SiteDraft,
  type TestRequest,
  type TestResponse,
} from './shared'

export interface ApplyOptions {
  /** 测试注入：替身 glab 执行（工具与「测试连接」共用 spawn 语义）。 */
  runGlab?: typeof runGlab
  /** 测试注入：跳过真实 glab 二进制探测。 */
  glab?: GlabStatusView
}

export const inject: string[] = ['tools', 'agents', 'webServer', 'configEditor']

/**
 * GitLab 集成的 host half：多站点配置（本插件行 config）+ glab 二进制探测，
 * 注册一个 glab 透传模型工具，另挂五条设置面板路由（sites / cwd 桥 / save /
 * delete / test）。认证不由插件代管：glab 使用用户自己的登录态，插件只注入
 * GITLAB_HOST 选站；「测试连接」探测认证是否有效，让用户自行处理。
 */
export async function apply(ctx: Context, options: ApplyOptions = {}): Promise<void> {
  const run = options.runGlab ?? runGlab
  const managerOptions: SitesManagerOptions = { run }
  if (options.glab !== undefined) managerOptions.glab = options.glab
  const sites = createSitesManager(ctx, managerOptions)
  await sites.refresh()

  // 0.3.0 移除 register(tool, { when })：glab 不可用或没有任何站点的 Agent 看
  // 不到 glab 工具；站点集合变化（保存 / 删除）与视图刷新（view 内部 refresh
  // 携带最新 glab 探测）后由路由调 syncAll 重算，Agent 创建与预设切换由
  // provider 自行重算。
  const { syncAll: syncAllAgents } = createGatedTools(
    ctx,
    buildTools({
      requireSite: (name) => sites.requireSite(name),
      glabPath: () => {
        const path = sites.glabStatus().path
        if (path === null) throw new Error('glab 可执行文件不可用：请在插件详情页查看 glab 状态')
        return path
      },
    }),
    () => sites.usable(),
    'dsh-gitlab: glab tool',
  )

  registerBridgeRoute(ctx, {
    path: SITES_PATH,
    method: 'GET',
    header: API_HEADER,
    handle: async ({ url }) => {
      // list 请求携带 cwd 兜底（dsh-mcp 同模式）：client 订阅推送缺席时也有工作区。
      const cwd = cwdOf(url.searchParams.get('cwd'))
      if (cwd !== undefined) sites.setWorkspaceCwd(cwd)
      const view = await sites.view()
      // view 的 refresh 重探测 glab 并更新 usable 快照，随即重算可见性；
      // 不补这次 sync 的话，刚装好 glab 的用户要等下一次写路由才看得到工具。
      syncAllAgents()
      return view
    },
  })

  registerBridgeRoute(ctx, {
    path: CWD_PATH,
    method: 'POST',
    header: API_HEADER,
    handle: async ({ body }) => {
      sites.setWorkspaceCwd(cwdOf((body as unknown as CwdRequest).cwd))
      return { ok: true }
    },
  })

  registerBridgeRoute(ctx, {
    path: SAVE_PATH,
    method: 'POST',
    header: API_HEADER,
    handle: async ({ body }) => {
      const request = body as unknown as SaveRequest
      const site = validateSiteDraft(request.site)
      if (request.previousName !== undefined && typeof request.previousName !== 'string') {
        throw new HttpError(400, 'previousName 必须是字符串')
      }
      await sites.save({ site, previousName: request.previousName })
      syncAllAgents()
      return await sites.view()
    },
  })

  registerBridgeRoute(ctx, {
    path: DELETE_PATH,
    method: 'POST',
    header: API_HEADER,
    handle: async ({ body }) => {
      const request = body as unknown as DeleteRequest
      if (typeof request.name !== 'string' || request.name === '') throw new HttpError(400, '缺少站点名')
      await sites.remove(request.name)
      syncAllAgents()
      return await sites.view()
    },
  })

  registerBridgeRoute(ctx, {
    path: TEST_PATH,
    method: 'POST',
    header: API_HEADER,
    handle: async ({ body }) => {
      const request = body as unknown as TestRequest
      const site = validateSiteDraft(request.site)
      // 探测失败是结论而不是异常：200 + ok/reason 交给面板。
      // 先 refresh 再取 glabStatus：连接测试回答的是当前状态，不沿用上次快照（多一次 --version spawn 成本可忽略）。
      await sites.refresh()
      const result = await testSite(sites, site, run)
      syncAllAgents()
      return result
    },
  })
}

/** 请求里的 cwd：空白或缺失 = 工作区未定。 */
function cwdOf(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' ? trimmed : undefined
}

const TEST_TIMEOUT_MS = 15_000
const TEST_REASON_CHARS = 400

/** 连接测试：`glab api user --hostname <host>` 探测用户自己的 glab 登录态是否有效。 */
export async function testSite(
  sites: Pick<SitesManager, 'glabStatus'>,
  site: SiteDraft,
  run: typeof runGlab,
): Promise<TestResponse> {
  const status = sites.glabStatus()
  if (status.path === null) return { ok: false, reason: status.error ?? '未找到 glab 可执行文件' }
  let host: string
  try {
    host = hostOf(site.url)
  } catch (error) {
    return { ok: false, reason: errMsg(error) }
  }
  const result = await run({
    glabPath: status.path,
    args: ['api', 'user', '--hostname', host],
    timeoutMs: TEST_TIMEOUT_MS,
    env: { ...process.env },
  })
  if (result.exitCode !== 0) {
    const detail = (result.stderr !== '' ? result.stderr : result.stdout).trim()
    const clipped = detail.length > TEST_REASON_CHARS ? `${detail.slice(0, TEST_REASON_CHARS)}…` : detail
    return { ok: false, reason: clipped === '' ? `glab 退出码 ${result.exitCode}` : clipped }
  }
  try {
    const parsed = JSON.parse(result.stdout) as { username?: string; name?: string }
    const user = parsed.username ?? parsed.name
    return { ok: true, user: user ?? '（已认证，无法解析用户名）' }
  } catch {
    return { ok: true, user: '（已认证）' }
  }
}
