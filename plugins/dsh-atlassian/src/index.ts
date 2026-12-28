import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, registerBridgeRoute } from '@dsh-plugins/shared/http'
import { createGatedTools } from '@dsh-plugins/shared/tools'
import { createConfluenceClient } from './confluence'
import { createJiraClient } from './jira'
import { registerCommands } from './commands'
import { buildTools } from './tools'
import { createSitesManager, validateSiteDraft, type SitesManager } from './sites'
import { needsHostApproval } from './write-safety'
import {
  API_HEADER,
  confluenceProductOf,
  jiraProductOf,
  CLEAR_TOKEN_PATH,
  CWD_PATH,
  DELETE_PATH,
  SAVE_PATH,
  SITES_PATH,
  TEST_PATH,
  type ClearTokenRequest,
  type CwdRequest,
  type DeleteRequest,
  type ProductCheck,
  type SaveRequest,
  type TestRequest,
  type TestResponse,
} from './shared'

export const inject: string[] = ['credentials', 'tools', 'agents', 'commands', 'webServer', 'configEditor']

/**
 * Atlassian 集成的 host half：多站点配置（本插件行 config）+ 凭据（宿主凭据库，
 * 引用名可回落环境变量），注册读取与受控写工具以及 /jira、/conf 两个斜杠命令，
 * 另挂六条设置面板路由（sites / cwd 桥 / save / delete / clear-token / test）。
 * 所有读写均为现读现解析，不在进程里长期持有 token。
 */
export async function apply(ctx: Context): Promise<void> {
  const sites = createSitesManager(ctx)
  await sites.refresh()

  // 0.3.0 移除 register(tool, { when })：没有任何站点配好凭据的 Agent 看不到这
  // 组工具；站点集合变化（保存 / 删除 / 清凭据，内部均已 refresh）后由路由
  // 调 syncAll 重算，Agent 创建与预设切换由 provider 自行重算。
  const { syncAll: syncAllAgents } = createGatedTools(
    ctx,
    buildTools(sites),
    () => sites.usableCount() > 0,
    'dsh-atlassian: read tools',
  )

  // 真实写调用按会话审批策略决定是否走宿主人审：ask 弹审批，never（完全权限预设）直接放行。
  ctx.effect(() => {
    return ctx.on('tools/pre-execute', async (exec, next) => {
      const approval = ctx.get('approval')
      const policy =
        exec.agent === undefined || approval === undefined
          ? 'ask'
          : (approval.overrideOf(exec.agent.session) ?? approval.config.policy ?? 'ask')
      if (!needsHostApproval(exec.name, exec.arguments, policy)) return next()
      return {
        kind: 'ask',
        reason: `Atlassian write operation: ${exec.name}`,
        displayReason: {
          en: `Allow this Atlassian write operation? (${exec.name})`,
          zh: `允许执行这次 Atlassian 写操作吗？(${exec.name})`,
        },
      }
    })
  }, 'dsh-atlassian: write approval')

  ctx.effect(() => {
    registerCommands(ctx, sites)
    return () => {}
  }, 'dsh-atlassian: commands')

  registerBridgeRoute(ctx, {
    path: SITES_PATH,
    method: 'GET',
    header: API_HEADER,
    handle: async ({ url }) => {
      // list 请求携带 cwd 兜底（dsh-mcp 同模式）：client 订阅推送缺席时也有工作区。
      const cwd = cwdOf(url.searchParams.get('cwd'))
      if (cwd !== undefined) sites.setWorkspaceCwd(cwd)
      return await sites.view()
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
      if (request.token !== undefined && typeof request.token !== 'string') {
        throw new HttpError(400, 'token 必须是字符串')
      }
      if (request.confluenceToken !== undefined && typeof request.confluenceToken !== 'string') {
        throw new HttpError(400, 'confluenceToken 必须是字符串')
      }
      if (request.confluenceToken !== undefined && site.kind !== 'server') {
        throw new HttpError(400, 'cloud 站点两产品共用一份 Atlassian token，不接受 confluenceToken')
      }
      if (request.previousName !== undefined && typeof request.previousName !== 'string') {
        throw new HttpError(400, 'previousName 必须是字符串')
      }
      await sites.save({
        site,
        token: request.token,
        confluenceToken: request.confluenceToken,
        previousName: request.previousName,
      })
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
    path: CLEAR_TOKEN_PATH,
    method: 'POST',
    header: API_HEADER,
    handle: async ({ body }) => {
      const request = body as unknown as ClearTokenRequest
      if (typeof request.name !== 'string' || request.name === '') throw new HttpError(400, '缺少站点名')
      const product = request.product ?? 'jira'
      if (product !== 'jira' && product !== 'confluence') {
        throw new HttpError(400, 'product 必须是 jira 或 confluence')
      }
      await sites.clearToken(request.name, product)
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
      if (request.token !== undefined && typeof request.token !== 'string') {
        throw new HttpError(400, 'token 必须是字符串')
      }
      if (request.confluenceToken !== undefined && typeof request.confluenceToken !== 'string') {
        throw new HttpError(400, 'confluenceToken 必须是字符串')
      }
      // 探测失败是结论而不是异常：200 + 每个 product 的 ok/reason 交给面板。
      return await testSite(sites, site, request.token, request.confluenceToken)
    },
  })
}

/** 请求里的 cwd：空白或缺失 = 工作区未定。 */
function cwdOf(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' ? trimmed : undefined
}

/** 连接测试：Jira / Confluence 各探测一次轻量端点，凭据按产品独立解析，结果逐产品呈现。 */
async function testSite(
  sites: SitesManager,
  site: ReturnType<typeof validateSiteDraft>,
  jiraTokenOverride?: string,
  confluenceTokenOverride?: string,
): Promise<TestResponse> {
  const jiraToken = jiraTokenOverride ?? (await sites.jiraTokenOf(site))
  const confluenceToken = confluenceTokenOverride ?? (await sites.confluenceTokenOf(site))
  const jira = createJiraClient(jiraProductOf(site), jiraToken)
  const confluence = createConfluenceClient(confluenceProductOf(site), confluenceToken)
  const signal = AbortSignal.timeout(15_000)
  const check = async (probe: (signal: AbortSignal) => Promise<void>): Promise<ProductCheck> => {
    try {
      await probe(signal)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: errMsg(error) }
    }
  }
  return {
    jira: await check((probeSignal) => jira.myself(probeSignal)),
    confluence: await check((probeSignal) => confluence.spacesProbe(probeSignal)),
  }
}
