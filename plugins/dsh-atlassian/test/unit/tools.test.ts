import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTools, type ToolDeps } from '../../src/tools'

const site = {
  name: 'acme',
  kind: 'cloud' as const,
  atlassianUrl: 'https://acme.atlassian.net',
  email: 'a@b.com',
}

type ToolExec = Parameters<ReturnType<typeof buildTools>[number]['execute']>[1]

/** 工具体只消费 signal：其余 ToolRunContext 成员对本实现不可达。 */
const fakeExec = (): ToolExec => ({ signal: new AbortController().signal }) as unknown as ToolExec

function fakeDeps(): ToolDeps & { requireCalls: [string | undefined, string | undefined][] } {
  const requireCalls: [string | undefined, string | undefined][] = []
  return {
    requireCalls,
    requireSite(name, hint) {
      requireCalls.push([name, hint])
      return site
    },
    async jiraTokenOf() {
      return 'jira-tok'
    },
    async confluenceTokenOf() {
      return 'conf-tok'
    },
  }
}

function canned(body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildTools', () => {
  it('P0 工具集合固定：五个原有只读、两个新只读、七个写入口', () => {
    const tools = buildTools(fakeDeps())
    expect(tools.map((tool) => tool.name)).toEqual([
      'jira_search',
      'jira_get_issue',
      'jira_get_attachment',
      'confluence_search',
      'confluence_get_page',
      'jira_get_transitions',
      'jira_get_versions',
      'jira_request',
      'confluence_request',
      'jira_add_comment',
      'jira_transition_issue',
      'jira_update_issue',
    ])
  })

  it('jira_search execute：走 requireSite/tokenOf，产物 lossless（undefined 字段被剔除）', async () => {
    const deps = fakeDeps()
    canned({
      issues: [{ key: 'P-1', fields: { summary: '第一', status: { name: 'Open' }, assignee: null } }],
      total: 1,
    })
    const [search] = buildTools(deps)
    const value = (await search.execute({ jql: 'x', limit: 3 }, fakeExec())) as {
      site: string
      total: number
      truncated: boolean
      issues: Record<string, unknown>[]
    }
    expect(deps.requireCalls).toEqual([[undefined, 'x']])
    expect(value).toEqual({
      site: 'acme',
      total: 1,
      truncated: false,
      issues: [{ key: 'P-1', summary: '第一', status: 'Open', url: 'https://acme.atlassian.net/browse/P-1' }],
    })
    expect(Object.keys(value.issues[0] ?? {})).not.toContain('assignee')
  })

  it('render 输出模型文本，presentationMeta 携带卡片事实', async () => {
    canned({ issues: [{ key: 'P-1', fields: { summary: '第一', status: { name: 'Open' } } }], total: 1 })
    const [search] = buildTools(fakeDeps())
    const value = (await search.execute({ jql: 'x' }, fakeExec())) as {
      site: string
      total: number
      truncated: boolean
      issues: { key: string; summary: string; url: string }[]
    }
    const blocks = search.output.render({}, value)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ type: 'text' })
    const text = (blocks[0] as { text: string }).text
    expect(text).toContain('[P-1] 第一')
    expect(text).toContain('https://acme.atlassian.net/browse/P-1')
    const meta = search.output.presentationMeta?.({}, value) as { kind: string; issues: unknown[] }
    expect(meta.kind).toBe('jira-search')
    expect(meta.issues).toHaveLength(1)
  })

  it('limit 越界收敛到上限', async () => {
    const fetchSpy = vi.fn(
      async (_url: string | URL, init?: RequestInit) =>
        new Response(JSON.stringify({ issues: [], total: 0 }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const [search] = buildTools(fakeDeps())
    await search.execute({ jql: 'x', limit: 999 }, fakeExec())
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as { maxResults: number }
    expect(body.maxResults).toBe(50)
  })

  it('requireSite 的失败（未配站点）直接上抛为工具失败', async () => {
    const [search] = buildTools({
      requireSite: () => {
        throw new Error('未配置任何 Atlassian 站点：请在插件详情页添加站点并配置 token')
      },
      jiraTokenOf: async () => 'tok',
      confluenceTokenOf: async () => 'tok',
    })
    await expect(search.execute({ jql: 'x' }, fakeExec())).rejects.toThrow(/未配置任何 Atlassian 站点/)
  })

  it('confluence_get_page execute：offset/maxChars 透传', async () => {
    const fetchSpy = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            id: '1',
            title: '页',
            space: { key: 'DEV', name: '研发' },
            version: { number: 1 },
            body: { storage: { value: '<p>正文内容很多</p>' } },
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const tools = buildTools(fakeDeps())
    const page = tools[4]
    const value = (await page.execute({ id: '1', offset: 2 }, fakeExec())) as {
      body: string
      offset: number
      truncated: boolean
    }
    expect(value.body).toBe('内容很多')
    expect(value.offset).toBe(2)
    expect(value.truncated).toBe(false)
  })

  it('requireSite 的 hint：工单号 / JQL / CQL 随调用传入，页面 id 不带', async () => {
    canned({ issues: [], total: 0 })
    const deps = fakeDeps()
    // 数组解构用空位跳过第三件（jira_get_attachment）：本用例只关心 hint 传参。
    const [search, getIssue, , confSearch, confPage] = buildTools(deps)
    await search.execute({ jql: 'project = ABC AND assignee = me()' }, fakeExec())
    await getIssue.execute({ key: 'DEF-9' }, fakeExec())
    await confSearch.execute({ cql: 'type=page AND text ~ "部署"' }, fakeExec())
    await confPage.execute({ id: '100' }, fakeExec())
    expect(deps.requireCalls).toEqual([
      [undefined, 'project = ABC AND assignee = me()'],
      [undefined, 'DEF-9'],
      [undefined, 'type=page AND text ~ "部署"'],
      [undefined, undefined],
    ])
  })

  it('jira_get_issue：站点过滤名单与调用参数合并下传，产物带 commentsFiltered', async () => {
    const fetchSpy = vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target.includes('/comment?')) {
        return new Response(
          JSON.stringify({
            comments: [
              { author: { displayName: 'gitlab' }, created: '2026-01-01', body: 'bot' },
              { author: { displayName: '张三' }, created: '2026-01-02', body: '真评论' },
            ],
            total: 2,
          }),
          { status: 200 },
        )
      }
      // fields 参数会让 Jira 裁剪返回体，详情请求必须显式带 description。
      expect(target).toContain('fields=')
      expect(target).toContain(',description')
      return new Response(JSON.stringify({ key: 'P-9', fields: { summary: '详情' } }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)
    const deps = fakeDeps()
    const configured = { ...site, commentExcludeAuthors: ['gitlab'] }
    const tools = buildTools({ ...deps, requireSite: () => configured })
    const getIssue = tools[1]
    const value = (await getIssue.execute({ key: 'P-9', excludeAuthors: ['张三'] }, fakeExec())) as {
      comments: unknown[]
      commentsFiltered: number
      commentsTruncated: boolean
    }
    // 站点名单（gitlab）与调用参数（张三）合并后全部命中：真实评论一条不剩，如实报告过滤数。
    expect(value.comments).toEqual([])
    expect(value.commentsFiltered).toBe(2)
    expect(value.commentsTruncated).toBe(false)
    const text = (getIssue.output.render({}, value as never)[0] as { text: string }).text
    expect(text).toContain('已按过滤名单排除 2 条评论')
  })

  it('jira_get_attachment execute：下载落盘到注入根目录，产物带路径；render 提示 read_image', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-atlassian-tools-'))
    try {
      const fetchSpy = vi.fn(async (url: string | URL) => {
        const target = String(url)
        if (target.includes('/secure/attachment/')) {
          return new Response(new Uint8Array([104, 105]), { status: 200 })
        }
        if (target.includes('/attachment/')) {
          return new Response(
            JSON.stringify({
              id: '100',
              filename: '截图.png',
              size: 2,
              mimeType: 'image/png',
              content: 'https://acme.atlassian.net/secure/attachment/100/截图.png',
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({}), { status: 200 })
      })
      vi.stubGlobal('fetch', fetchSpy)
      const tools = buildTools(fakeDeps(), { attachmentsRoot: root })
      const tool = tools.find((entry) => entry.name === 'jira_get_attachment')
      const value = (await tool?.execute({ id: '100' }, fakeExec())) as {
        site: string
        id: string
        filename: string
        size: number
        path: string
        mimeType?: string
      }
      expect(value).toMatchObject({
        site: 'acme',
        id: '100',
        filename: '截图.png',
        size: 2,
        mimeType: 'image/png',
      })
      expect(value.path.startsWith(root)).toBe(true)
      expect(value.path).toContain('100-截图.png')
      await expect(readFile(value.path)).resolves.toEqual(Buffer.from([104, 105]))
      const text = (tool?.output.render({}, value as never)[0] as { text: string }).text
      expect(text).toContain('已下载 截图.png（2 B）')
      expect(text).toContain('read_image')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('jira_get_attachment：超上限显式拒绝且不拉内容', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: '9',
            filename: 'big.zip',
            size: 21 * 1024 * 1024,
            content: 'https://x/big.zip',
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const tools = buildTools(fakeDeps(), { attachmentsRoot: '/tmp/dsh-atlassian-unused' })
    const tool = tools.find((entry) => entry.name === 'jira_get_attachment')
    await expect(tool?.execute({ id: '9' }, fakeExec())).rejects.toThrow(/超过单文件下载上限/)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('render：附件清单段列出 id / 文件名 / 大小 / MIME', async () => {
    const [, getIssue] = buildTools(fakeDeps())
    const value = {
      site: 'x',
      key: 'K-1',
      summary: 'S',
      url: 'u',
      labels: [],
      description: '',
      descriptionTruncated: false,
      descriptionTotalChars: 0,
      comments: [],
      commentsTruncated: false,
      commentsFiltered: 0,
      attachments: [
        { id: '100', filename: '截图.png', size: 2048, mimeType: 'image/png' },
        { id: '101', filename: 'data.xlsx', size: 1024 * 1024 },
      ],
    }
    const text = (getIssue.output.render({}, value as never)[0] as { text: string }).text
    expect(text).toContain('jira_get_attachment')
    expect(text).toContain('- 100 · 截图.png（2 KB · image/png）')
    expect(text).toContain('- 101 · data.xlsx（1.0 MB）')
  })

  it('jira_update_issue：dryRun 不发网、返回精确请求与摘要；同摘要执行后才 PUT 并重查关键字段', async () => {
    const calls: { url: string; method: string; body?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        calls.push({
          url: String(url),
          method,
          ...(init?.body === undefined ? {} : { body: String(init.body) }),
        })
        if (method === 'PUT') return new Response(null, { status: 204 })
        return new Response(
          JSON.stringify({
            key: 'P-1',
            fields: {
              summary: 'S',
              status: { name: '已处理' },
              resolution: { name: '已解决' },
              fixVersions: [{ name: '3.6.10-RC7' }],
              assignee: { displayName: '张三', accountId: 'acc-1' },
            },
          }),
          { status: 200 },
        )
      }),
    )
    const deps = { ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) }
    const tools = buildTools(deps)
    const update = tools.find((tool) => tool.name === 'jira_update_issue')
    const args = {
      key: 'P-1',
      fields: { resolution: '已解决', fixVersions: ['3.6.10-RC7'] },
    }
    const preview = (await update?.execute({ ...args, dryRun: true }, fakeExec())) as {
      request: { body: { fields: Record<string, unknown> } }
      confirmation: string
    }
    expect(calls).toEqual([])
    expect(preview.request.body.fields).toEqual({
      resolution: { name: '已解决' },
      fixVersions: [{ name: '3.6.10-RC7' }],
    })
    expect(preview.confirmation).toMatch(/^[a-f0-9]{64}$/)
    await expect(update?.execute({ ...args, confirm: '0'.repeat(64) }, fakeExec())).rejects.toThrow(/不匹配/)
    expect(calls).toEqual([])
    const result = (await update?.execute({ ...args, confirm: preview.confirmation }, fakeExec())) as {
      issue: { resolution?: string; fixVersions: string[]; assigneeId?: string }
    }
    expect(calls.map((call) => call.method)).toEqual(['PUT', 'GET'])
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      fields: { resolution: { name: '已解决' }, fixVersions: [{ name: '3.6.10-RC7' }] },
    })
    expect(result.issue.resolution).toBe('已解决')
    expect(result.issue.fixVersions).toEqual(['3.6.10-RC7'])
    expect(result.issue.assigneeId).toBe('acc-1')
  })

  it('写开关关闭时连 dryRun 也拒绝，不读取凭据或发请求', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const tools = buildTools(fakeDeps())
    const update = tools.find((tool) => tool.name === 'jira_update_issue')
    await expect(
      update?.execute({ key: 'P-1', fields: { labels: ['a'] }, dryRun: true }, fakeExec()),
    ).rejects.toThrow(/未开启写操作/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('写已成功但读回失败时返回 verificationError，不伪装成整次写失败', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') return new Response(null, { status: 204 })
        return new Response(JSON.stringify({ errorMessages: ['无权读取'] }), { status: 403 })
      }),
    )
    const deps = { ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) }
    const tools = buildTools(deps)
    const update = tools.find((tool) => tool.name === 'jira_update_issue')
    const args = { key: 'P-1', fields: { labels: ['a'] } }
    const preview = (await update?.execute({ ...args, dryRun: true }, fakeExec())) as {
      confirmation: string
    }
    const result = (await update?.execute({ ...args, confirm: preview.confirmation }, fakeExec())) as {
      issue?: unknown
      verificationError?: string
    }
    expect(result.issue).toBeUndefined()
    expect(result.verificationError).toContain('无权读取')
  })

  it('jira_transition_issue：transition 支持名字，screenFields 为空也照样带 fields 预览', async () => {
    const calls: { url: string; method: string; body?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        calls.push({
          url: String(url),
          method,
          ...(init?.body === undefined ? {} : { body: String(init.body) }),
        })
        if (method === 'GET' && String(url).includes('/transitions?')) {
          return new Response(
            JSON.stringify({
              transitions: [{ id: '5', name: '解决问题', to: { id: '6', name: '已处理' }, fields: {} }],
            }),
            { status: 200 },
          )
        }
        if (method === 'POST') return new Response(null, { status: 204 })
        return new Response(
          JSON.stringify({
            key: 'P-1',
            fields: {
              summary: 'S',
              status: { name: '已处理' },
              resolution: { name: '已解决' },
              fixVersions: [{ name: '3.6.10-RC7' }],
            },
          }),
          { status: 200 },
        )
      }),
    )
    const deps = { ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) }
    const tools = buildTools(deps)
    const transition = tools.find((tool) => tool.name === 'jira_transition_issue')
    const args = {
      key: 'P-1',
      transition: '解决问题',
      fields: { resolution: '已解决', fixVersions: ['3.6.10-RC7'] },
    }
    const preview = (await transition?.execute({ ...args, dryRun: true }, fakeExec())) as {
      request: { body: { transition: { id: string }; fields: Record<string, unknown> } }
      confirmation: string
    }
    expect(preview.request.body.transition).toEqual({ id: '5' })
    expect(preview.request.body.fields).toEqual({
      resolution: { name: '已解决' },
      fixVersions: [{ name: '3.6.10-RC7' }],
    })
    const result = (await transition?.execute({ ...args, confirm: preview.confirmation }, fakeExec())) as {
      transition: { id: string; name: string }
      issue: { status?: string }
    }
    const post = calls.find((call) => call.method === 'POST')
    expect(JSON.parse(post?.body ?? '{}')).toEqual({
      transition: { id: '5' },
      fields: { resolution: { name: '已解决' }, fixVersions: [{ name: '3.6.10-RC7' }] },
    })
    expect(result.transition).toEqual({ id: '5', name: '解决问题' })
    expect(result.issue.status).toBe('已处理')
  })

  it('jira_add_comment：Cloud 发 ADF，Server 发 wiki markup，dryRun 不产生评论请求', async () => {
    const tools = buildTools({ ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) })
    const add = tools.find((tool) => tool.name === 'jira_add_comment')
    const cloud = (await add?.execute({ key: 'P-1', body: '**粗体**', dryRun: true }, fakeExec())) as {
      request: { body: { body: { type?: string } } }
    }
    expect(cloud.request.body.body.type).toBe('doc')

    const serverSite = {
      ...site,
      kind: 'server' as const,
      atlassianUrl: undefined,
      email: undefined,
      jiraUrl: 'http://jira.intra:8080',
      confluenceUrl: 'http://conf.intra:8090',
      allowWrites: true,
    }
    const serverTools = buildTools({ ...fakeDeps(), requireSite: () => serverSite })
    const serverAdd = serverTools.find((tool) => tool.name === 'jira_add_comment')
    const server = (await serverAdd?.execute({ key: 'P-1', body: '**粗体**', dryRun: true }, fakeExec())) as {
      request: { body: { body: string } }
    }
    expect(server.request.body.body).toBe('*粗体*')
  })

  it('jira_request：GET 直接读取且有界响应；跨 origin 的 path 在发送前拒绝', async () => {
    const viFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', viFetch)
    const tools = buildTools(fakeDeps())
    const requestTool = tools.find((tool) => tool.name === 'jira_request')
    const result = (await requestTool?.execute(
      { method: 'GET', path: '/rest/api/3/serverInfo' },
      fakeExec(),
    )) as { status: number; response?: unknown; executed: boolean }
    expect(result.executed).toBe(true)
    expect(result.status).toBe(200)
    expect(result.response).toEqual({ ok: true })
    const before = viFetch.mock.calls.length
    await expect(
      requestTool?.execute({ method: 'GET', path: '//evil.example/x' }, fakeExec()),
    ).rejects.toThrow(/path/)
    expect(viFetch).toHaveBeenCalledTimes(before)
  })

  it('jira_request：POST 先 dryRun 拿摘要，再带 confirm 才发送；dryRun 不触网', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchSpy)
    const deps = { ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) }
    const tools = buildTools(deps)
    const requestTool = tools.find((tool) => tool.name === 'jira_request')
    const args = {
      method: 'POST' as const,
      path: '/rest/api/3/issue/P-1/transitions',
      body: { transition: { id: '5' }, fields: { resolution: { name: '已解决' } } },
    }
    const preview = (await requestTool?.execute({ ...args, dryRun: true }, fakeExec())) as {
      request: { method: string; path: string; body: unknown }
      confirmation: string
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(preview.request).toMatchObject({
      method: 'POST',
      path: '/rest/api/3/issue/P-1/transitions',
      body: args.body,
    })
    const result = (await requestTool?.execute({ ...args, confirm: preview.confirmation }, fakeExec())) as {
      executed: boolean
      status: number
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ executed: true, status: 204 })
  })

  it('jira_search fields：请求带附加字段，模型文本能直接看到值', async () => {
    const fetchSpy = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            issues: [
              {
                key: 'P-1',
                fields: {
                  summary: 'S',
                  fixVersions: [{ name: '3.6.10-RC7' }],
                  resolution: { name: '已解决' },
                },
              },
            ],
            total: 1,
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const [search] = buildTools(fakeDeps())
    const value = (await search.execute(
      { jql: 'project = P', fields: ['fixVersions', 'resolution'] },
      fakeExec(),
    )) as never
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as { fields: string[] }
    expect(body.fields).toContain('fixVersions')
    expect(body.fields).toContain('resolution')
    const text = (search.output.render({}, value)[0] as { text: string }).text
    expect(text).toContain('fixVersions=')
    expect(text).toContain('3.6.10-RC7')
    expect(text).toContain('resolution=')
  })

  it('全部 P0 工具的产物满足各自 output schema 形状（宿主管道强校验，本地护栏防漂移）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const target = String(url)
        if (target.includes('/comment?')) {
          return new Response(JSON.stringify({ comments: [], total: 0 }), { status: 200 })
        }
        if (target.includes('/secure/attachment/')) {
          return new Response(new Uint8Array([1, 2]), { status: 200 })
        }
        if (target.includes('/attachment/')) {
          return new Response(
            JSON.stringify({
              id: '100',
              filename: 'a.png',
              size: 2,
              mimeType: 'image/png',
              content: 'https://acme.atlassian.net/secure/attachment/100/a.png',
            }),
            { status: 200 },
          )
        }
        if (target.includes('/search/jql')) {
          return new Response(
            JSON.stringify({ issues: [{ key: 'P-1', fields: { summary: '第一' } }], total: 1 }),
            { status: 200 },
          )
        }
        if (target.includes('/transitions?')) {
          return new Response(
            JSON.stringify({
              transitions: [{ id: '5', name: '解决问题', to: { id: '6', name: '已处理' }, fields: {} }],
            }),
            { status: 200 },
          )
        }
        if (target.includes('/project/P-9/versions')) {
          return new Response(JSON.stringify([{ id: '12', name: '3.6.10-RC7', released: false }]), {
            status: 200,
          })
        }
        if (target.includes('/issue/')) {
          return new Response(JSON.stringify({ key: 'P-9', fields: { summary: '详情' } }), { status: 200 })
        }
        if (target.includes('rest/api/search')) {
          return new Response(
            JSON.stringify({
              results: [{ content: { id: '7', title: '页', type: 'page' }, excerpt: '', url: '/x' }],
              totalSize: 1,
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            id: '7',
            title: '页',
            space: { key: 'DEV' },
            body: { storage: { value: '<p>正文</p>' } },
          }),
          { status: 200 },
        )
      }),
    )
    const root = await mkdtemp(join(tmpdir(), 'dsh-atlassian-shape-'))
    try {
      const tools = buildTools(
        { ...fakeDeps(), requireSite: () => ({ ...site, allowWrites: true }) },
        { attachmentsRoot: root },
      )
      const [
        search,
        getIssue,
        getAttachment,
        confSearch,
        confPage,
        getTransitions,
        getVersions,
        jiraRequest,
        confluenceRequest,
        addComment,
        transitionIssue,
        updateIssue,
      ] = tools
      const results: [string, unknown][] = [
        ['jira_search', await search.execute({ jql: 'x' }, fakeExec())],
        ['jira_get_issue', await getIssue.execute({ key: 'P-9' }, fakeExec())],
        ['jira_get_attachment', await getAttachment.execute({ id: '100' }, fakeExec())],
        ['confluence_search', await confSearch.execute({ cql: 'text ~ "x"' }, fakeExec())],
        ['confluence_get_page', await confPage.execute({ id: '7' }, fakeExec())],
        ['jira_get_transitions', await getTransitions.execute({ key: 'P-9' }, fakeExec())],
        ['jira_get_versions', await getVersions.execute({ project: 'P-9' }, fakeExec())],
        [
          'jira_request',
          await jiraRequest.execute({ method: 'GET', path: '/rest/api/3/serverInfo' }, fakeExec()),
        ],
        [
          'confluence_request',
          await confluenceRequest.execute({ method: 'GET', path: '/rest/api/content/7' }, fakeExec()),
        ],
        [
          'jira_add_comment',
          await addComment.execute({ key: 'P-9', body: '**c**', dryRun: true }, fakeExec()),
        ],
        [
          'jira_transition_issue',
          await transitionIssue.execute(
            { key: 'P-9', transition: '解决问题', fields: { resolution: '已解决' }, dryRun: true },
            fakeExec(),
          ),
        ],
        [
          'jira_update_issue',
          await updateIssue.execute({ key: 'P-9', fields: { labels: ['a'] }, dryRun: true }, fakeExec()),
        ],
      ]
      for (const [name, value] of results) {
        const tool = tools.find((entry) => entry.name === name)
        assertConforms(tool?.output.schema, value, name)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

type SchemaNode = {
  type?: string
  /** defineTool 把 DSL 归一化为标准 JSON Schema：required 是对象节点上的键名数组。 */
  required?: string[]
  properties?: Record<string, unknown>
  items?: unknown
  oneOf?: unknown[]
  additionalProperties?: boolean
}

/** 按宿主统一 schema DSL 递归核对产物：required 缺席与 additionalProperties 之外的键都是宿主管道会拒绝的漂移。 */
function assertConforms(schema: unknown, value: unknown, path: string): void {
  const node = schema as SchemaNode
  if (node.oneOf !== undefined) {
    const misses: string[] = []
    for (const branch of node.oneOf) {
      try {
        assertConforms(branch, value, path)
        return
      } catch (error) {
        misses.push(String(error))
      }
    }
    throw new Error(`${path} 不满足任何 oneOf 分支：${misses.join('；')}`)
  }
  switch (node.type) {
    case 'string':
      expect(value, path).toBeTypeOf('string')
      return
    case 'number':
    case 'integer':
      expect(value, path).toBeTypeOf('number')
      return
    case 'boolean':
      expect(value, path).toBeTypeOf('boolean')
      return
    case 'null':
      expect(value, path).toBeNull()
      return
    case 'array': {
      expect(Array.isArray(value), path).toBe(true)
      const list = value as unknown[]
      for (const [index, item] of list.entries()) assertConforms(node.items, item, `${path}[${index}]`)
      return
    }
    case 'object': {
      const record = value as Record<string, unknown> | null
      expect(record !== null && typeof record === 'object' && !Array.isArray(record), path).toBe(true)
      const present = record ?? {}
      const props = node.properties ?? {}
      for (const [key, prop] of Object.entries(props)) {
        if (present[key] !== undefined) assertConforms(prop, present[key], `${path}.${key}`)
      }
      for (const key of node.required ?? []) {
        expect(present[key] !== undefined, `${path}.${key} 必填缺失`).toBe(true)
      }
      if (node.additionalProperties === false) {
        const extra = Object.keys(present).filter((key) => !(key in props))
        expect(extra, `${path} 多出的键`).toEqual([])
      }
      return
    }
    default:
      return
  }
}

describe('presentationMeta 卡片事实', () => {
  const tools = buildTools(fakeDeps())
  const metaOf = (name: string, args: unknown, value: unknown): Record<string, unknown> => {
    const tool = tools.find((entry) => entry.name === name)
    return tool?.output.presentationMeta?.(args, value as never) as Record<string, unknown>
  }

  it('检索与附件补齐查询语句与本地文件事实', () => {
    const search = metaOf(
      'jira_search',
      { jql: 'project = P' },
      {
        site: 'acme',
        total: 2,
        truncated: false,
        issues: [{ key: 'P-1', summary: 'S', url: 'https://acme.atlassian.net/browse/P-1' }],
      },
    )
    expect(search).toMatchObject({
      kind: 'jira-search',
      jql: 'project = P',
      total: 2,
      truncated: false,
      issues: [{ key: 'P-1', summary: 'S' }],
    })

    const confSearch = metaOf(
      'confluence_search',
      { cql: 'text ~ "部署"' },
      {
        site: 'acme',
        total: 1,
        truncated: false,
        results: [{ id: '7', title: '页', space: 'DEV', url: 'https://acme.atlassian.net/wiki/x' }],
      },
    )
    expect(confSearch).toMatchObject({
      kind: 'confluence-search',
      cql: 'text ~ "部署"',
      results: [{ id: '7', title: '页', space: 'DEV' }],
    })

    const attachment = metaOf(
      'jira_get_attachment',
      { id: '100' },
      {
        site: 'acme',
        id: '100',
        filename: 'a.png',
        size: 12,
        path: '/cache/100-a.png',
        mimeType: 'image/png',
      },
    )
    expect(attachment).toMatchObject({
      kind: 'jira-attachment',
      filename: 'a.png',
      site: 'acme',
      path: '/cache/100-a.png',
      size: 12,
      mimeType: 'image/png',
    })
  })

  it('流转与版本列表保留结构化条目而非预拼文案', () => {
    const transitions = metaOf(
      'jira_get_transitions',
      { key: 'P-1' },
      {
        site: 'acme',
        key: 'P-1',
        url: 'https://acme.atlassian.net/browse/P-1',
        transitions: [
          {
            id: '5',
            name: '解决问题',
            to: { id: '6', name: '已处理' },
            hasFieldScreen: false,
            screenFields: [],
          },
        ],
      },
    )
    expect(transitions).toMatchObject({
      kind: 'jira-transitions',
      key: 'P-1',
      url: 'https://acme.atlassian.net/browse/P-1',
      transitions: [{ id: '5', name: '解决问题', to: { name: '已处理' } }],
    })
    expect(transitions).not.toHaveProperty('title')

    const versions = metaOf(
      'jira_get_versions',
      { project: 'P' },
      {
        site: 'acme',
        project: 'P',
        versions: [{ id: '12', name: '3.6.10-RC7', released: false }],
      },
    )
    expect(versions).toMatchObject({
      kind: 'jira-versions',
      project: 'P',
      versions: [{ id: '12', name: '3.6.10-RC7', released: false }],
    })
    expect(versions).not.toHaveProperty('facts')
  })

  it('写工具：dryRun 带请求预览与确认摘要，执行后带响应或快照', () => {
    const requestPreview = metaOf(
      'jira_request',
      { method: 'POST', path: '/rest/api/3/x' },
      {
        site: 'acme',
        product: 'jira',
        dryRun: true,
        executed: false,
        request: {
          method: 'POST',
          path: '/rest/api/3/x',
          url: 'https://acme.atlassian.net/rest/api/3/x',
          body: { a: 1 },
        },
        confirmation: 'abc',
      },
    )
    expect(requestPreview).toMatchObject({
      kind: 'atlassian-action',
      action: 'jira-request',
      state: 'dryRun',
      request: {
        method: 'POST',
        path: '/rest/api/3/x',
        url: 'https://acme.atlassian.net/rest/api/3/x',
        body: { a: 1 },
      },
      confirmation: 'abc',
    })
    expect(requestPreview).not.toHaveProperty('httpStatus')

    const requestDone = metaOf(
      'confluence_request',
      { method: 'GET', path: '/rest/api/content/7' },
      {
        site: 'acme',
        product: 'confluence',
        dryRun: false,
        executed: true,
        request: {
          method: 'GET',
          path: '/rest/api/content/7',
          url: 'https://acme.atlassian.net/wiki/rest/api/content/7',
        },
        status: 200,
        contentType: 'application/json',
        response: { ok: true },
        responseTruncated: false,
      },
    )
    expect(requestDone).toMatchObject({
      action: 'confluence-request',
      state: 'done',
      httpStatus: 200,
      contentType: 'application/json',
      response: { ok: true },
      responseTruncated: false,
    })

    const commentPreview = metaOf(
      'jira_add_comment',
      { key: 'P-1', body: '**粗体**' },
      {
        site: 'acme',
        key: 'P-1',
        dryRun: true,
        request: {
          method: 'POST',
          path: '/rest/api/3/issue/P-1/comment',
          url: 'https://acme.atlassian.net/rest/api/3/issue/P-1/comment',
          body: { body: { type: 'doc' } },
        },
        confirmation: 'abc',
      },
    )
    expect(commentPreview).toMatchObject({
      action: 'jira-add-comment',
      state: 'dryRun',
      key: 'P-1',
      commentBody: '**粗体**',
      confirmation: 'abc',
    })

    const transitionDone = metaOf(
      'jira_transition_issue',
      { key: 'P-1', transition: '解决问题' },
      {
        site: 'acme',
        key: 'P-1',
        dryRun: false,
        transition: { id: '5', name: '解决问题' },
        issue: {
          key: 'P-1',
          summary: 'S',
          status: '已处理',
          fixVersions: [],
          url: 'https://acme.atlassian.net/browse/P-1',
        },
      },
    )
    expect(transitionDone).toMatchObject({
      action: 'jira-transition-issue',
      state: 'done',
      transition: { id: '5', name: '解决问题' },
      issue: { status: '已处理', summary: 'S' },
    })
    expect(transitionDone).not.toHaveProperty('request')

    const updatePreview = metaOf(
      'jira_update_issue',
      { key: 'P-1', fields: { resolution: '已解决', labels: ['a'] } },
      {
        site: 'acme',
        key: 'P-1',
        dryRun: true,
        request: {
          method: 'PUT',
          path: '/rest/api/3/issue/P-1',
          url: 'https://acme.atlassian.net/rest/api/3/issue/P-1',
          body: { fields: {} },
        },
        confirmation: 'abc',
      },
    )
    expect(updatePreview).toMatchObject({
      action: 'jira-update-issue',
      state: 'dryRun',
      fieldNames: ['resolution', 'labels'],
    })

    const verificationFailed = metaOf(
      'jira_update_issue',
      { key: 'P-1', fields: { labels: ['a'] } },
      { site: 'acme', key: 'P-1', dryRun: false, verificationError: 'HTTP 403' },
    )
    expect(verificationFailed).toMatchObject({
      action: 'jira-update-issue',
      state: 'done',
      verificationError: 'HTTP 403',
    })
    expect(verificationFailed).not.toHaveProperty('issue')
  })
})
