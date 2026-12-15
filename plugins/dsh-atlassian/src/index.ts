import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Agent } from '@deepseek-ai/dsh-agent'
// session/event 事件联合补入 agent-preset/selected。
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError, isExpectedHost, isTrustedFetch, readJsonBody, writeJson } from '@dsh-plugins/shared/http'
import { createConfluenceClient } from './confluence'
import { createJiraClient } from './jira'
import { registerCommands } from './commands'
import { buildTools } from './tools'
import { createSitesManager, validateSiteDraft, type SitesManager } from './sites'
import {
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
 * 引用名可回落环境变量），注册五个只读模型工具与 /jira、/conf 两个斜杠命令，
 * 另挂六条设置面板路由（sites / cwd 桥 / save / delete / clear-token / test）。
 * 所有读写均为现读现解析，不在进程里长期持有 token。
 */
export async function apply(ctx: Context): Promise<void> {
  const sites = createSitesManager(ctx)
  await sites.refresh()

  // 0.3.0 移除 register(tool, { when })：改用 AgentToolRegistry——没有任何站点
  // 配好凭据的 Agent 看不到这五个工具；站点集合变化（保存 / 删除 / 清凭据，内部
  // 均已 refresh）后对所有 Agent 重算；Agent 创建与预设切换时对单个 Agent 重算。
  const tools = buildTools(sites)
  const registry = new AgentToolRegistry()
  for (const tool of tools) registry.register(tool)
  const toolNames = tools.map((tool) => tool.name)
  const syncTools = (agent: Agent): void => {
    registry.set(agent, sites.usableCount() > 0 ? toolNames : [])
  }
  const syncAllAgents = (): void => {
    for (const agent of ctx.agents.list()) syncTools(agent)
  }
  ctx.effect(() => {
    ctx.tools.include(registry)
    // 0.3.0 事件契约：处理器返回 undefined 或 Promise<undefined>。
    ctx.on('agent/created', ({ agent }) => {
      syncTools(agent)
      return undefined
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'agent-preset/selected') return
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) syncTools(agent)
    })
    syncAllAgents()
    return () => {}
  }, 'dsh-atlassian: read tools')

  ctx.effect(() => {
    registerCommands(ctx)
    return () => {}
  }, 'dsh-atlassian: commands')

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SITES_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'GET') {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            // list 请求携带 cwd 兜底（dsh-mcp 同模式）：client 订阅推送缺席时也有工作区。
            const cwd = cwdOf(new URL(req.url ?? '/', 'http://localhost').searchParams.get('cwd'))
            if (cwd !== undefined) sites.setWorkspaceCwd(cwd)
            writeJson(res, 200, (await sites.view()) as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: sites route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: CWD_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'POST') {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            const body = (await readJsonBody(req)) as unknown as CwdRequest
            sites.setWorkspaceCwd(cwdOf(body.cwd))
            writeJson(res, 200, { ok: true })
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: cwd bridge',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SAVE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'POST' || !isTrustedFetch(req)) {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            const body = (await readJsonBody(req)) as unknown as SaveRequest
            const site = validateSiteDraft(body.site)
            if (body.token !== undefined && typeof body.token !== 'string') {
              throw new HttpError(400, 'token 必须是字符串')
            }
            if (body.confluenceToken !== undefined && typeof body.confluenceToken !== 'string') {
              throw new HttpError(400, 'confluenceToken 必须是字符串')
            }
            if (body.confluenceToken !== undefined && site.kind !== 'server') {
              throw new HttpError(400, 'cloud 站点两产品共用一份 Atlassian token，不接受 confluenceToken')
            }
            if (body.previousName !== undefined && typeof body.previousName !== 'string') {
              throw new HttpError(400, 'previousName 必须是字符串')
            }
            await sites.save({
              site,
              token: body.token,
              confluenceToken: body.confluenceToken,
              previousName: body.previousName,
            })
            syncAllAgents()
            writeJson(res, 200, (await sites.view()) as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: save route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: DELETE_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'POST' || !isTrustedFetch(req)) {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            const body = (await readJsonBody(req)) as unknown as DeleteRequest
            if (typeof body.name !== 'string' || body.name === '') throw new HttpError(400, '缺少站点名')
            await sites.remove(body.name)
            syncAllAgents()
            writeJson(res, 200, (await sites.view()) as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: delete route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: CLEAR_TOKEN_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'POST' || !isTrustedFetch(req)) {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            const body = (await readJsonBody(req)) as unknown as ClearTokenRequest
            if (typeof body.name !== 'string' || body.name === '') throw new HttpError(400, '缺少站点名')
            const product = body.product ?? 'jira'
            if (product !== 'jira' && product !== 'confluence') {
              throw new HttpError(400, 'product 必须是 jira 或 confluence')
            }
            await sites.clearToken(body.name, product)
            syncAllAgents()
            writeJson(res, 200, (await sites.view()) as unknown as Record<string, unknown>)
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: clear-token route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: TEST_PATH,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          try {
            if (!isExpectedHost(req, ctx.webServer.host) || req.method !== 'POST' || !isTrustedFetch(req)) {
              writeJson(res, 403, { error: 'forbidden' })
              return
            }
            const body = (await readJsonBody(req)) as unknown as TestRequest
            const site = validateSiteDraft(body.site)
            if (body.token !== undefined && typeof body.token !== 'string') {
              throw new HttpError(400, 'token 必须是字符串')
            }
            if (body.confluenceToken !== undefined && typeof body.confluenceToken !== 'string') {
              throw new HttpError(400, 'confluenceToken 必须是字符串')
            }
            // 探测失败是结论而不是异常：200 + 每个 product 的 ok/reason 交给面板。
            writeJson(
              res,
              200,
              (await testSite(sites, site, body.token, body.confluenceToken)) as unknown as Record<
                string,
                unknown
              >,
            )
          } catch (error) {
            writeJson(res, error instanceof HttpError ? error.status : 500, { error: errMsg(error) })
          }
        },
      }),
    'dsh-atlassian: test route',
  )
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
