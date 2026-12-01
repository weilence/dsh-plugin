import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  issueProjectToken,
  PAT_REFRESH_LEAD_MS,
  ProjectTokenError,
  ZHIPU_BUSINESS_ORIGINS,
} from '../src/zhipu/project-token'

const LOGIN_TOKEN = 'tok-secret-123'
const FIXED_NOW = Date.parse('2026-06-01T00:00:00Z')

type PresetResponse = Response | Error

/** 按调用顺序吐出预设响应（Error 视为网络故障）的假 fetch，队列耗尽即抛错。 */
function presetFetch(...presets: PresetResponse[]) {
  const queue = [...presets]
  return vi.fn<typeof fetch>(async () => {
    const next = queue.shift()
    if (next === undefined) throw new Error('测试没有为这次请求预设响应')
    if (next instanceof Error) throw next
    return next
  })
}

type FetchMock = ReturnType<typeof presetFetch>

function org(id: string, name: string, projects: unknown[]): Record<string, unknown> {
  return { organizationId: id, organizationName: name, projects }
}

function project(id: string, name: string, projectType: unknown): Record<string, unknown> {
  return { projectId: id, projectName: name, projectType }
}

function customerJson(data: unknown, code: unknown = 200): Response {
  return Response.json({ code, data })
}

function keysJson(list: unknown[], code: unknown = 200): Response {
  return Response.json({ code, data: list })
}

function createdKeyJson(data: unknown): Response {
  return Response.json({ code: 200, data })
}

function patJson(data: Record<string, unknown> = {}): Response {
  return Response.json({
    code: 200,
    data: {
      enable: true,
      accessToken: 'pat-secret-1',
      tokenType: 'Bearer',
      expiresIn: 3600,
      expiresAt: 1900000000,
      ...data,
    },
  })
}

function defaultCustomerData(): Record<string, unknown> {
  return {
    organizations: [
      org('org-a', '某某机构A', [project('pa-1', '项目A', '1')]),
      org('org-b', '默认机构', [
        project('pb-1', '项目B', 1),
        project('pb-team1', '默认项目（团队）', '2'),
        project('pb-2', '默认项目X', '0'),
        project('pb-team2', '默认项目Y', 2),
      ]),
    ],
  }
}

function defaultKeysList(): unknown[] {
  return [
    { name: 'other-key', apiKey: 'k-other' },
    { name: 'zcode-api-key', apiKey: 'key-777' },
  ]
}

/** 默认三步链路预设：客户信息 → 已有 zcode-api-key → 签发 PAT；传 created 时插入 Key 创建步。 */
function fullFlow(
  presets: { customer?: Response; keys?: Response; created?: Response; pat?: Response } = {},
) {
  const list: PresetResponse[] = [
    presets.customer ?? customerJson(defaultCustomerData()),
    presets.keys ?? keysJson(defaultKeysList()),
  ]
  if (presets.created !== undefined) list.push(presets.created)
  list.push(presets.pat ?? patJson())
  return presetFetch(...list)
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>
}

function methodOf(init: RequestInit | undefined): string {
  return init?.method ?? 'GET'
}

function callOf(fetchMock: FetchMock, index: number) {
  const [url, init] = fetchMock.mock.calls[index]
  return {
    url: String(url),
    method: methodOf(init),
    headers: headersOf(init),
    body: init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown),
  }
}

async function tokenError(run: () => Promise<unknown>): Promise<ProjectTokenError> {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectTokenError)
    return error as ProjectTokenError
  }
  throw new Error('预期 issueProjectToken 抛错，实际成功返回')
}

function issue(options: Partial<Parameters<typeof issueProjectToken>[0]> = {}, fetchMock?: FetchMock) {
  return issueProjectToken({
    family: 'bigmodel',
    loginToken: LOGIN_TOKEN,
    fetch: fetchMock ?? fullFlow(),
    ...options,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('issueProjectToken', () => {
  describe('常量', () => {
    it('业务域名与 PAT 提前刷新量', () => {
      expect(ZHIPU_BUSINESS_ORIGINS.bigmodel).toBe('https://bigmodel.cn')
      expect(ZHIPU_BUSINESS_ORIGINS.zai).toBe('https://api.z.ai')
      expect(PAT_REFRESH_LEAD_MS).toBe(120000)
    })
  })

  describe('完整链路（bigmodel）', () => {
    it('三步协议：裸 token 定位默认项目 → 复用已有 Key → Bearer 签发 PAT', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow()
      const token = await issue({ fetch: fetchMock })
      expect(fetchMock).toHaveBeenCalledTimes(3)
      const customer = callOf(fetchMock, 0)
      expect(customer.url).toBe(`${ZHIPU_BUSINESS_ORIGINS.bigmodel}/api/biz/customer/getCustomerInfo`)
      expect(customer.method).toBe('GET')
      expect(customer.headers.Authorization).toBe(LOGIN_TOKEN)
      const keys = callOf(fetchMock, 1)
      expect(keys.url).toBe(
        `${ZHIPU_BUSINESS_ORIGINS.bigmodel}/api/biz/v1/organization/org-b/projects/pb-2/api_keys`,
      )
      expect(keys.method).toBe('GET')
      expect(keys.headers.Authorization).toBe(LOGIN_TOKEN)
      const issueCall = callOf(fetchMock, 2)
      expect(issueCall.url).toBe(
        `${ZHIPU_BUSINESS_ORIGINS.bigmodel}/api/biz/v1/organization/org-b/projects/pb-2/api_keys/key-777/access_tokens`,
      )
      expect(issueCall.method).toBe('POST')
      expect(issueCall.headers.Authorization).toBe(`Bearer ${LOGIN_TOKEN}`)
      expect(issueCall.headers['Content-Type']).toBe('application/json')
      expect(issueCall.body).toEqual({ clientType: 'zcode', clientVersion: '4.0.0' })
      expect(token).toEqual({
        token: 'pat-secret-1',
        organizationId: 'org-b',
        projectId: 'pb-2',
        apiKeyId: 'key-777',
        expiresAt: FIXED_NOW + 3600 * 1000,
      })
    })

    it('机构与项目都没有默认命名时各取第一个', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({
        customer: customerJson({
          organizations: [
            org('o1', '机构一', [project('p1', '项目一', '1'), project('p2', '项目二', '1')]),
            org('o2', '机构二', [project('p3', '项目三', '1')]),
          ],
        }),
      })
      await issue({ fetch: fetchMock })
      expect(callOf(fetchMock, 1).url).toContain('/api/biz/v1/organization/o1/projects/p1/api_keys')
    })

    it('路径段做 URL 编码', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({
        customer: customerJson({ organizations: [org('org x/1', '机构', [project('p y/2', '项目', '1')])] }),
        keys: keysJson([{ name: 'zcode-api-key', apiKey: 'key z/3' }]),
      })
      await issue({ fetch: fetchMock })
      expect(callOf(fetchMock, 1).url).toBe(
        'https://bigmodel.cn/api/biz/v1/organization/org%20x%2F1/projects/p%20y%2F2/api_keys',
      )
      expect(callOf(fetchMock, 2).url).toBe(
        'https://bigmodel.cn/api/biz/v1/organization/org%20x%2F1/projects/p%20y%2F2/api_keys/key%20z%2F3/access_tokens',
      )
    })

    it('团队项目（数字与字符串 2）与无可用项目的机构都排除，全部不可用 → no-project', async () => {
      vi.setSystemTime(FIXED_NOW)
      const onlyTeam = fullFlow({
        customer: customerJson({
          organizations: [org('o1', '机构一', [project('p1', '项目一', '2'), project('p2', '项目二', 2)])],
        }),
      })
      const error = await tokenError(() => issue({ fetch: onlyTeam }))
      expect(error.code).toBe('no-project')
      expect(onlyTeam).toHaveBeenCalledTimes(1)
      const empty = fullFlow({ customer: customerJson({ organizations: [] }) })
      const emptyError = await tokenError(() => issue({ fetch: empty }))
      expect(emptyError.code).toBe('no-project')
    })
  })

  describe('Key 定位', () => {
    it('没有 zcode-api-key 时 POST 创建（usageScene: 1）并使用新 Key 签发', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({
        keys: keysJson([{ name: 'other-key', apiKey: 'k-other' }]),
        created: createdKeyJson({ apiKey: 'key-new-1' }),
      })
      const token = await issue({ fetch: fetchMock })
      expect(fetchMock).toHaveBeenCalledTimes(4)
      const create = callOf(fetchMock, 2)
      expect(create.method).toBe('POST')
      expect(create.url).toBe(
        `${ZHIPU_BUSINESS_ORIGINS.bigmodel}/api/biz/v1/organization/org-b/projects/pb-2/api_keys`,
      )
      expect(create.body).toEqual({ name: 'zcode-api-key', usageScene: 1 })
      expect(callOf(fetchMock, 3).url).toContain('/api_keys/key-new-1/access_tokens')
      expect(token.apiKeyId).toBe('key-new-1')
    })

    it('创建响应缺 apiKey → invalid-response', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({ keys: keysJson([]), created: createdKeyJson({}) })
      const error = await tokenError(() => issue({ fetch: fetchMock }))
      expect(error.code).toBe('invalid-response')
    })
  })

  describe('family 与鉴权头', () => {
    it('zai：域名 api.z.ai，customerInfo 仍用裸 token，api_keys 与 access_tokens 用 Bearer', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow()
      await issue({ family: 'zai', fetch: fetchMock })
      expect(callOf(fetchMock, 0).url).toBe(`${ZHIPU_BUSINESS_ORIGINS.zai}/api/biz/customer/getCustomerInfo`)
      expect(callOf(fetchMock, 0).headers.Authorization).toBe(LOGIN_TOKEN)
      expect(callOf(fetchMock, 1).headers.Authorization).toBe(`Bearer ${LOGIN_TOKEN}`)
      expect(callOf(fetchMock, 2).headers.Authorization).toBe(`Bearer ${LOGIN_TOKEN}`)
    })

    it('带 Bearer 前缀的 loginToken 会被剥掉前缀再使用', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow()
      await issue({ family: 'zai', loginToken: `Bearer ${LOGIN_TOKEN}`, fetch: fetchMock })
      expect(callOf(fetchMock, 0).headers.Authorization).toBe(LOGIN_TOKEN)
      expect(callOf(fetchMock, 1).headers.Authorization).toBe(`Bearer ${LOGIN_TOKEN}`)
      expect(callOf(fetchMock, 2).headers.Authorization).toBe(`Bearer ${LOGIN_TOKEN}`)
    })
  })

  describe('PAT 有效期', () => {
    it('expiresAt 取 min(调用开始时间 + expiresIn*1000, expiresAt*1000)：expiresIn 较小时取 expiresIn', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({ pat: patJson({ expiresIn: 60, expiresAt: FIXED_NOW / 1000 + 7200 }) })
      const token = await issue({ fetch: fetchMock })
      expect(token.expiresAt).toBe(FIXED_NOW + 60 * 1000)
    })

    it('expiresAt 较小时取 expiresAt', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({ pat: patJson({ expiresIn: 7200, expiresAt: FIXED_NOW / 1000 + 60 }) })
      const token = await issue({ fetch: fetchMock })
      expect(token.expiresAt).toBe(FIXED_NOW + 60 * 1000)
    })

    it('只返回 expiresIn / 只返回 expiresAt 时各自生效', async () => {
      vi.setSystemTime(FIXED_NOW)
      const onlyLifetime = fullFlow({ pat: patJson({ expiresIn: 120, expiresAt: undefined }) })
      const a = await issue({ fetch: onlyLifetime })
      expect(a.expiresAt).toBe(FIXED_NOW + 120 * 1000)
      const onlyAbsolute = fullFlow({
        pat: patJson({ expiresIn: undefined, expiresAt: FIXED_NOW / 1000 + 300 }),
      })
      const b = await issue({ fetch: onlyAbsolute })
      expect(b.expiresAt).toBe(FIXED_NOW + 300 * 1000)
    })

    it('expiresIn 与 expiresAt 都缺失（或 expiresIn 非正数）→ invalid-response', async () => {
      vi.setSystemTime(FIXED_NOW)
      const bothMissing = fullFlow({ pat: patJson({ expiresIn: undefined, expiresAt: undefined }) })
      const error = await tokenError(() => issue({ fetch: bothMissing }))
      expect(error.code).toBe('invalid-response')
      const zeroLifetime = fullFlow({ pat: patJson({ expiresIn: 0, expiresAt: undefined }) })
      const zeroError = await tokenError(() => issue({ fetch: zeroLifetime }))
      expect(zeroError.code).toBe('invalid-response')
    })
  })

  describe('停用', () => {
    it('enable 为 false 或缺 accessToken → disabled', async () => {
      vi.setSystemTime(FIXED_NOW)
      const disabled = fullFlow({ pat: patJson({ enable: false }) })
      const error = await tokenError(() => issue({ fetch: disabled }))
      expect(error.code).toBe('disabled')
      const noToken = fullFlow({ pat: patJson({ accessToken: undefined }) })
      const noTokenError = await tokenError(() => issue({ fetch: noToken }))
      expect(noTokenError.code).toBe('disabled')
    })
  })

  describe('location 直传', () => {
    it('传入 location 时跳过定位，只发一次 access_tokens 请求', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = presetFetch(patJson({ accessToken: 'pat-direct' }))
      const token = await issue({
        location: { organizationId: 'org-l', projectId: 'p-l', apiKeyId: 'key-l' },
        fetch: fetchMock,
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(callOf(fetchMock, 0).url).toBe(
        'https://bigmodel.cn/api/biz/v1/organization/org-l/projects/p-l/api_keys/key-l/access_tokens',
      )
      expect(token).toEqual({
        token: 'pat-direct',
        organizationId: 'org-l',
        projectId: 'p-l',
        apiKeyId: 'key-l',
        expiresAt: FIXED_NOW + 3600 * 1000,
      })
    })
  })

  describe('错误映射', () => {
    it('HTTP 401 / 403 → unauthorized', async () => {
      vi.setSystemTime(FIXED_NOW)
      const unauthorized401 = await tokenError(() =>
        issue({ fetch: fullFlow({ customer: Response.json({ code: 401 }, { status: 401 }) }) }),
      )
      expect(unauthorized401.code).toBe('unauthorized')
      const unauthorized403 = await tokenError(() =>
        issue({ fetch: fullFlow({ keys: Response.json({}, { status: 403 }) }) }),
      )
      expect(unauthorized403.code).toBe('unauthorized')
    })

    it('其他非 2xx → http；fetch 抛错（网络）→ http', async () => {
      vi.setSystemTime(FIXED_NOW)
      const serverError = await tokenError(() =>
        issue({ fetch: fullFlow({ customer: Response.json({}, { status: 500 }) }) }),
      )
      expect(serverError.code).toBe('http')
      expect(serverError.message).toContain('500')
      const network = await tokenError(() => issue({ fetch: presetFetch(new Error('连接被重置')) }))
      expect(network.code).toBe('http')
    })

    it('响应不是 JSON → invalid-response', async () => {
      vi.setSystemTime(FIXED_NOW)
      const error = await tokenError(() =>
        issue({ fetch: fullFlow({ customer: new Response('<html>oops</html>', { status: 200 }) }) }),
      )
      expect(error.code).toBe('invalid-response')
    })

    it('业务码非成功 → invalid-response，消息带 code 值', async () => {
      vi.setSystemTime(FIXED_NOW)
      const error = await tokenError(() =>
        issue({
          fetch: fullFlow({
            pat: Response.json({ code: 40001, msg: '被限制', data: { accessToken: 'pat-secret-1' } }),
          }),
        }),
      )
      expect(error.code).toBe('invalid-response')
      expect(error.message).toContain('code 40001')
    })

    it('成功码 0 / "200" / "0" 变体都接受', async () => {
      vi.setSystemTime(FIXED_NOW)
      const fetchMock = fullFlow({
        customer: customerJson(defaultCustomerData(), 0),
        keys: keysJson(defaultKeysList(), '200'),
        pat: Response.json({
          code: '0',
          data: {
            enable: true,
            accessToken: 'pat-codes',
            tokenType: 'Bearer',
            expiresIn: 60,
            expiresAt: 1900000000,
          },
        }),
      })
      const token = await issue({ fetch: fetchMock })
      expect(token.token).toBe('pat-codes')
      expect(token.expiresAt).toBe(FIXED_NOW + 60 * 1000)
    })
  })

  describe('登录态', () => {
    it('loginToken 为空白 → unauthorized 且不发起任何请求', async () => {
      const fetchMock = presetFetch()
      const error = await tokenError(() => issue({ loginToken: '   ', fetch: fetchMock }))
      expect(error.code).toBe('unauthorized')
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('泄密', () => {
    it('错误消息不包含 loginToken 与 accessToken 的值', async () => {
      vi.setSystemTime(FIXED_NOW)
      const unauthorized = await tokenError(() =>
        issue({
          fetch: fullFlow({ customer: Response.json({ code: 401, msg: LOGIN_TOKEN }, { status: 401 }) }),
        }),
      )
      expect(unauthorized.message).not.toContain(LOGIN_TOKEN)
      const businessFailure = await tokenError(() =>
        issue({
          fetch: fullFlow({ pat: Response.json({ code: 40001, data: { accessToken: 'pat-secret-1' } }) }),
        }),
      )
      expect(businessFailure.message).not.toContain(LOGIN_TOKEN)
      expect(businessFailure.message).not.toContain('pat-secret-1')
    })
  })
})
