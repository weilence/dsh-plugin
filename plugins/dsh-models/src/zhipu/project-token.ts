export type ZhipuFamily = 'bigmodel' | 'zai'

// 智谱业务接口主域名：登录态、Key 管理与 PAT 签发都打这里，模型请求另走 pi-ai 的 Provider 端点。
export const ZHIPU_BUSINESS_ORIGINS: Record<ZhipuFamily, string> = {
  bigmodel: 'https://bigmodel.cn',
  zai: 'https://api.z.ai',
}

// ZCode 在账号个人项目下固定使用这个名字的 Key，存在即复用、不存在才创建。
const KEY_NAME = 'zcode-api-key'
// Key 创建用途：1 = Coding Plan。
const USAGE_SCENE_CODING_PLAN = 1
// 团队项目的 projectType 为 "2"；个人 Key 只能从非团队项目解析。
const TEAM_PROJECT_TYPE = '2'
const DEFAULT_ORG_NAME = '默认机构'
const DEFAULT_PROJECT_NAME = '默认项目'
// PAT 提前刷新的提前量：ZCode 同值。
export const PAT_REFRESH_LEAD_MS = 120_000
// 签发请求携带的 clientVersion 是协议对齐的 ZCode 版本，不是本插件版本。
const ZCODE_PROTOCOL_VERSION = '4.0.0'

export type ProjectTokenErrorCode = 'http' | 'unauthorized' | 'invalid-response' | 'disabled' | 'no-project'

/** message 不含响应正文与令牌：业务接口的响应体可能携带凭据。 */
export class ProjectTokenError extends Error {
  constructor(
    readonly code: ProjectTokenErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ProjectTokenError'
  }
}

/** Key 在账号里的位置；解析一次后随 PAT 缓存，换发 PAT 不必再查客户信息。 */
export interface ProjectScope {
  organizationId: string
  projectId: string
}

export interface KeyLocation extends ProjectScope {
  apiKeyId: string
}

export interface ProjectAccessToken extends KeyLocation {
  token: string
  /** 毫秒时间戳。 */
  expiresAt: number
}

export interface ProjectTokenOptions {
  family: ZhipuFamily
  loginToken: string
  location?: KeyLocation
  fetch?: typeof fetch
}

type Json = Record<string, unknown>

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

// 业务接口的成功码有数字与字符串两种拼写。
function isSuccessCode(code: unknown): boolean {
  return code === 200 || code === 0 || code === '200' || code === '0'
}

async function call(
  fetcher: typeof fetch,
  url: string,
  init: { method: 'GET' | 'POST'; authorization: string; body?: string },
): Promise<Json | undefined> {
  let response: Response
  try {
    response = await fetcher(url, {
      method: init.method,
      headers: { Authorization: init.authorization, 'Content-Type': 'application/json' },
      ...(init.body === undefined ? {} : { body: init.body }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    })
  } catch {
    throw new ProjectTokenError('http', '无法连接智谱业务接口')
  }
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => {})
    throw new ProjectTokenError('unauthorized', '智谱登录态已失效，请重新登录')
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new ProjectTokenError('http', `智谱业务接口返回 HTTP ${response.status}`)
  }
  try {
    return object(JSON.parse(await response.text()))
  } catch {
    throw new ProjectTokenError('invalid-response', '智谱业务接口返回了无效响应')
  }
}

/** 取 envelope 的 data；业务失败码原样带出，响应正文不进错误。 */
function dataOf(body: Json | undefined): unknown {
  if (body === undefined || !isSuccessCode(body.code)) {
    const code = body === undefined ? '无响应' : `code ${String(body.code)}`
    throw new ProjectTokenError('invalid-response', `智谱业务接口业务失败（${code}）`)
  }
  return body.data
}

async function locateProject(options: ProjectTokenOptions, origin: string): Promise<ProjectScope> {
  const customer = object(
    dataOf(
      await call(options.fetch ?? fetch, `${origin}/api/biz/customer/getCustomerInfo`, {
        method: 'GET',
        // customerInfo 要求裸业务 token，带 Bearer 前缀会被判为登录失效。
        authorization: options.loginToken,
      }),
    ),
  )
  const organizations = Array.isArray(customer?.organizations) ? customer.organizations : []
  // 个人 Key 只能落在非团队项目；优先名为「默认机构 / 默认项目」的那一组。
  const personal = organizations.flatMap((raw) => {
    const organization = object(raw)
    const organizationId = text(organization?.organizationId)
    const projects = (Array.isArray(organization?.projects) ? organization.projects : []).flatMap((entry) => {
      const project = object(entry)
      const projectId = text(project?.projectId)
      return projectId === undefined || String(project?.projectType ?? '') === TEAM_PROJECT_TYPE
        ? []
        : [{ projectId, projectName: text(project?.projectName) }]
    })
    return organizationId === undefined || projects.length === 0
      ? []
      : [{ organizationId, organizationName: text(organization?.organizationName), projects }]
  })
  const organization =
    personal.find((entry) => entry.organizationName?.includes(DEFAULT_ORG_NAME)) ?? personal[0]
  const project =
    organization?.projects.find((entry) => entry.projectName?.includes(DEFAULT_PROJECT_NAME)) ??
    organization?.projects[0]
  if (organization === undefined || project === undefined) {
    throw new ProjectTokenError('no-project', '智谱账号下没有可用的个人项目')
  }
  return { organizationId: organization.organizationId, projectId: project.projectId }
}

async function resolveKeyId(
  options: ProjectTokenOptions,
  origin: string,
  scope: ProjectScope,
): Promise<KeyLocation> {
  const keysUrl = `${origin}/api/biz/v1/organization/${encodeURIComponent(scope.organizationId)}/projects/${encodeURIComponent(scope.projectId)}/api_keys`
  // 个人 Key 管理沿用 customerInfo 的鉴权约定：BigModel 裸 token，Z.ai 带 Bearer。
  const authorization = options.family === 'zai' ? `Bearer ${options.loginToken}` : options.loginToken
  const fetcher = options.fetch ?? fetch
  const list = dataOf(await call(fetcher, keysUrl, { method: 'GET', authorization }))
  const existing = (Array.isArray(list) ? list : []).find((entry) => object(entry)?.name === KEY_NAME)
  const apiKeyId = text(object(existing)?.apiKey)
  if (apiKeyId !== undefined) return { ...scope, apiKeyId }
  const created = object(
    dataOf(
      await call(fetcher, keysUrl, {
        method: 'POST',
        authorization,
        body: JSON.stringify({ name: KEY_NAME, usageScene: USAGE_SCENE_CODING_PLAN }),
      }),
    ),
  )
  const createdId = text(created?.apiKey)
  if (createdId === undefined) throw new ProjectTokenError('invalid-response', '智谱业务接口未返回 Key 标识')
  return { ...scope, apiKeyId: createdId }
}

/**
 * 用登录态换 Coding Plan 模型请求用的短期项目访问令牌（PAT）。链路对齐 ZCode 的
 * ProjectAccessTokenClient：定位个人项目 → 复用或创建 zcode-api-key → 签发 PAT。
 */
export async function issueProjectToken(options: ProjectTokenOptions): Promise<ProjectAccessToken> {
  const loginToken = options.loginToken.trim().replace(/^Bearer\s+/i, '')
  if (!loginToken) throw new ProjectTokenError('unauthorized', '智谱登录态已失效，请重新登录')
  const scoped = { ...options, loginToken }
  const origin = ZHIPU_BUSINESS_ORIGINS[options.family]
  const location =
    options.location ?? (await resolveKeyId(scoped, origin, await locateProject(scoped, origin)))
  const startedAt = Date.now()
  const issued = object(
    dataOf(
      await call(
        scoped.fetch ?? fetch,
        `${origin}/api/biz/v1/organization/${encodeURIComponent(location.organizationId)}/projects/${encodeURIComponent(location.projectId)}/api_keys/${encodeURIComponent(location.apiKeyId)}/access_tokens`,
        {
          method: 'POST',
          authorization: `Bearer ${loginToken}`,
          body: JSON.stringify({ clientType: 'zcode', clientVersion: ZCODE_PROTOCOL_VERSION }),
        },
      ),
    ),
  )
  const token = text(issued?.accessToken)
  if (issued === undefined || issued.enable === false || token === undefined) {
    throw new ProjectTokenError('disabled', '智谱账号的 Coding Plan Key 已被停用')
  }
  const expiresIn = issued.expiresIn
  const expiresAt = issued.expiresAt
  // 有效期从发出签发请求时保守起算，网络耗时不计入。
  const lifetimeMs =
    typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0
      ? expiresIn * 1000
      : undefined
  const absoluteMs =
    typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > 0
      ? expiresAt * 1000
      : undefined
  const deadlines = [lifetimeMs === undefined ? undefined : startedAt + lifetimeMs, absoluteMs].filter(
    (value): value is number => value !== undefined,
  )
  if (deadlines.length === 0) throw new ProjectTokenError('invalid-response', '智谱业务接口未返回 PAT 有效期')
  return { ...location, token, expiresAt: Math.min(...deadlines) }
}
