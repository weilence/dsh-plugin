import { defineTool } from '@deepseek-ai/dsh-tools'
import { defaultAttachmentsRoot, saveAttachment } from './attachments'
import { createConfluenceClient } from './confluence'
import { createJiraClient } from './jira'
import type { SitesManager } from './sites'
import { buildWriteTools } from './write-tools'
import {
  confluenceProductOf,
  jiraProductOf,
  TOOL_CONF_GET_PAGE,
  TOOL_CONF_SEARCH,
  TOOL_JIRA_GET_ATTACHMENT,
  TOOL_JIRA_GET_ISSUE,
  TOOL_JIRA_GET_TRANSITIONS,
  TOOL_JIRA_GET_VERSIONS,
  TOOL_JIRA_SEARCH,
  type SiteDraft,
} from './shared'

export interface ToolDeps {
  /** hint 是调用内容（工单号 / JQL / CQL），供项目键自动匹配唯一站点。 */
  requireSite(name: string | undefined, hint?: string): SiteDraft
  /** Jira 凭据（cloud 兼作 Confluence）。 */
  jiraTokenOf(site: SiteDraft): Promise<string>
  /** Confluence 凭据（Server 独立 PAT；cloud 与 Jira 同一凭据）。 */
  confluenceTokenOf(site: SiteDraft): Promise<string>
}

export interface ToolOptions {
  /** 附件缓存根；缺省按官方 cache 语义解析，测试注入临时目录。 */
  attachmentsRoot?: string
}

const JIRA_SEARCH_LIMIT_MAX = 50
const CONF_SEARCH_LIMIT_MAX = 25
const DEFAULT_ISSUE_COMMENTS = 5
const COMMENT_BODY_CHARS = 800
const DEFAULT_DESCRIPTION_CHARS = 12_000
const DEFAULT_PAGE_CHARS = 12_000
const PAGE_CHARS_MIN = 2_000
const PAGE_CHARS_MAX = 50_000
/** 单附件下载上限：防误下巨档拖垮调用与磁盘。 */
const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
const EXTRA_FIELDS_MAX = 50

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const clipLine = (text: string, maxChars: number): string =>
  text.length > maxChars ? `${text.slice(0, maxChars)}…` : text

/** 面向人的可读大小：B / KB / MB 一位小数。 */
const sizeOf = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// 工具产物进入宿主管道前须是 lossless JSON：可选字段经一次 JSON 往返剔除
// undefined；JSON.parse 的 any 恰好同时满足 schema 推断产物与 JsonValue。
const lossless = (value: unknown) => JSON.parse(JSON.stringify(value))

/** 调用方附加字段的轻校验：字段 id 只允许字母数字 / _ / . / -，去重后限 50 个。 */
function parseFieldList(value: readonly string[] | undefined): string[] {
  if (value === undefined) return []
  const fields = [...new Set(value.map((item) => item.trim()).filter((item) => item !== ''))]
  if (fields.length > EXTRA_FIELDS_MAX) {
    throw new Error(`fields 最多 ${EXTRA_FIELDS_MAX} 个`)
  }
  const invalid = fields.find((field) => !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(field))
  if (invalid !== undefined) {
    throw new Error(`字段 id「${invalid}」不合法：只允许字母、数字、下划线、点和连字符`)
  }
  return fields
}

export function buildTools(deps: ToolDeps, options: ToolOptions = {}) {
  const attachmentsRoot = options.attachmentsRoot ?? defaultAttachmentsRoot()
  const jiraSearch = defineTool({
    name: TOOL_JIRA_SEARCH,
    description:
      '用 JQL 检索 Jira 工单，返回 key、标题、状态、负责人等摘要与浏览器链接。可用 fields 追加 fixVersions、resolution 等原始字段；读取单个工单用 jira_get_issue。',
    parameters: {
      jql: {
        type: 'string',
        required: true,
        description: "JQL 查询，如 'assignee = currentUser() AND sprint in openSprints()'",
      },
      site: {
        type: 'string',
        description:
          '站点名（插件详情页配置的站点名）；缺省时按 JQL 里的项目键自动匹配唯一站点，再落默认站点或唯一站点',
      },
      limit: { type: 'integer', description: `返回条数上限（1-${JIRA_SEARCH_LIMIT_MAX}，缺省 15）` },
      fields: {
        type: 'array',
        items: { type: 'string' },
        description:
          "附加返回的 Jira 字段 id 数组（如 ['fixVersions','resolution']），最多 50 个；摘要默认字段始终会取，附加字段在各 issue 的 fields 映射中返回",
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          total: { oneOf: [{ type: 'number' }, { type: 'null' }], required: true },
          truncated: { type: 'boolean', required: true },
          issues: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                url: { type: 'string', required: true },
                type: { type: 'string' },
                status: { type: 'string' },
                assignee: { type: 'string' },
                reporter: { type: 'string' },
                updated: { type: 'string' },
                fields: { type: 'object', additionalProperties: true },
                fieldsTruncated: { type: 'boolean' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderJiraSearch(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'jira-search',
            site: value.site,
            total: value.total,
            truncated: value.truncated,
            issues: value.issues,
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.jql)
      const token = await deps.jiraTokenOf(site)
      const client = createJiraClient(jiraProductOf(site), token)
      const limit = clamp(args.limit ?? 15, 1, JIRA_SEARCH_LIMIT_MAX)
      const fields = parseFieldList(args.fields)
      return JSON.parse(JSON.stringify(await client.search(args.jql, limit, { fields, signal: exec.signal })))
    },
  })

  const jiraGetIssue = defineTool({
    name: TOOL_JIRA_GET_ISSUE,
    description:
      '读取单个 Jira 工单：标题、状态、负责人、描述（markdown 化）与最近评论、浏览器链接；并带 resolution、fixVersions、影响版本、priority、parent/subtasks/issuelinks 与 assignee/reporter 标识。',
    parameters: {
      key: { type: 'string', required: true, description: '工单号，如 PROJ-123' },
      site: {
        type: 'string',
        description:
          '站点名；缺省时按工单号的项目键前缀（如 PROJ-123 的 PROJ）自动匹配唯一站点，再落默认站点或唯一站点',
      },
      comments: { type: 'integer', description: '附带最近评论的条数（0-20，缺省 5；0 = 不取评论）' },
      excludeAuthors: {
        type: 'array',
        items: { type: 'string' },
        description:
          '临时追加排除的评论作者（displayName 大小写不敏感子串匹配），与站点配置的评论过滤名单合并',
      },
      fields: {
        type: 'array',
        items: { type: 'string' },
        description:
          "附加返回的 Jira 字段 id 数组（如 ['customfield_10010']）；原始值进产物的 fields 映射，可用来核对未内建的字段",
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          key: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          url: { type: 'string', required: true },
          labels: { type: 'array', required: true, items: { type: 'string' } },
          description: { type: 'string', required: true },
          descriptionTruncated: { type: 'boolean', required: true },
          descriptionTotalChars: { type: 'integer', required: true },
          comments: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                author: { type: 'string', required: true },
                body: { type: 'string', required: true },
                created: { type: 'string' },
              },
            },
          },
          commentsTruncated: { type: 'boolean', required: true },
          commentsFiltered: { type: 'integer', required: true },
          attachments: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                filename: { type: 'string', required: true },
                size: { type: 'integer', required: true },
                mimeType: { type: 'string' },
              },
            },
          },
          type: { type: 'string' },
          status: { type: 'string' },
          assignee: { type: 'string' },
          assigneeId: { type: 'string' },
          reporter: { type: 'string' },
          reporterId: { type: 'string' },
          created: { type: 'string' },
          updated: { type: 'string' },
          resolution: { type: 'string' },
          fixVersions: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
          versions: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
          priority: { type: 'string' },
          parent: {
            type: 'object',
            additionalProperties: false,
            properties: {
              key: { type: 'string', required: true },
              summary: { type: 'string' },
              status: { type: 'string' },
            },
          },
          subtasks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                summary: { type: 'string' },
                status: { type: 'string' },
              },
            },
          },
          issuelinks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', required: true },
                direction: { type: 'string', enum: ['inward', 'outward'], required: true },
                key: { type: 'string', required: true },
                summary: { type: 'string' },
                status: { type: 'string' },
              },
            },
          },
          issuelinksTotal: { type: 'integer', required: true },
          fields: { type: 'object', additionalProperties: true },
          fieldsTruncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderJiraIssue(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'jira-issue',
            key: value.key,
            summary: value.summary,
            status: value.status,
            type: value.type,
            assignee: value.assignee,
            url: value.url,
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.key)
      const token = await deps.jiraTokenOf(site)
      const client = createJiraClient(jiraProductOf(site), token)
      const comments = clamp(args.comments ?? DEFAULT_ISSUE_COMMENTS, 0, 20)
      const fields = parseFieldList(args.fields)
      // 站点配置的过滤名单是常设事实，调用参数临时追加：合并后交给 client 在扫描时过滤。
      const excludeAuthors = [...(site.commentExcludeAuthors ?? []), ...(args.excludeAuthors ?? [])]
      return JSON.parse(
        JSON.stringify(
          await client.issue(
            args.key.trim(),
            {
              comments,
              maxDescriptionChars: DEFAULT_DESCRIPTION_CHARS,
              excludeAuthors,
              fields,
            },
            exec.signal,
          ),
        ),
      )
    },
  })

  const jiraGetAttachment = defineTool({
    name: TOOL_JIRA_GET_ATTACHMENT,
    description:
      '下载 Jira 工单附件到本地缓存目录并返回文件路径；图片类附件可直接用 read_image 打开查看。附件 id 从 jira_get_issue 产物的 attachments 清单获取。',
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: '附件 id（jira_get_issue 产物 attachments 清单里）',
      },
      site: {
        type: 'string',
        description:
          '站点名；缺省时按附件所属自动匹配唯一站点，再落默认站点或唯一站点（附件 id 无项目键线索，多站点时建议显式传）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          id: { type: 'string', required: true },
          filename: { type: 'string', required: true },
          size: { type: 'integer', required: true },
          path: { type: 'string', required: true },
          mimeType: { type: 'string' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已下载 ${value.filename}（${sizeOf(value.size)}）→ ${value.path}` +
            (value.mimeType?.startsWith('image/') === true ? '；图片文件，可用 read_image 打开查看' : ''),
        },
      ],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'jira-attachment',
            site: value.site,
            id: value.id,
            filename: value.filename,
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      // 附件 id 无项目键线索：缺省 site 只能落默认/唯一站点，多站点环境需显式指明。
      const site = deps.requireSite(args.site, undefined)
      const token = await deps.jiraTokenOf(site)
      const client = createJiraClient(jiraProductOf(site), token)
      const meta = await client.attachment(args.id.trim(), exec.signal)
      if (meta.size > ATTACHMENT_MAX_BYTES) {
        throw new Error(
          `附件 ${meta.filename}（${sizeOf(meta.size)}）超过单文件下载上限 ${sizeOf(ATTACHMENT_MAX_BYTES)}，未下载`,
        )
      }
      const data = await client.download(meta.content, exec.signal)
      const path = await saveAttachment(attachmentsRoot, args.id.trim(), meta.filename, data)
      return JSON.parse(
        JSON.stringify({
          site: site.name,
          id: args.id.trim(),
          filename: meta.filename,
          size: data.length,
          path,
          mimeType: meta.mimeType,
        }),
      )
    },
  })

  const confSearch = defineTool({
    name: TOOL_CONF_SEARCH,
    description:
      '用 CQL 检索 Confluence 文档（知识库搜索），返回标题、空间、摘要与页面 id；读取正文用 confluence_get_page。',
    parameters: {
      cql: {
        type: 'string',
        required: true,
        description:
          'Confluence CQL，如 \'type=page AND text ~ "部署流程"\'；自由关键词可写成 text ~ "关键词"',
      },
      site: {
        type: 'string',
        description: '站点名；缺省时按 CQL 里的空间键 / 项目键自动匹配唯一站点，再落默认站点或唯一站点',
      },
      limit: { type: 'integer', description: `返回条数上限（1-${CONF_SEARCH_LIMIT_MAX}，缺省 10）` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          total: { oneOf: [{ type: 'number' }, { type: 'null' }], required: true },
          truncated: { type: 'boolean', required: true },
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                url: { type: 'string', required: true },
                space: { type: 'string' },
                type: { type: 'string' },
                excerpt: { type: 'string' },
                updated: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderConfSearch(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'confluence-search',
            site: value.site,
            total: value.total,
            truncated: value.truncated,
            results: value.results,
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.cql)
      const token = await deps.confluenceTokenOf(site)
      const client = createConfluenceClient(confluenceProductOf(site), token)
      const limit = clamp(args.limit ?? 10, 1, CONF_SEARCH_LIMIT_MAX)
      return JSON.parse(JSON.stringify(await client.search(args.cql, limit, exec.signal)))
    },
  })

  const confGetPage = defineTool({
    name: TOOL_CONF_GET_PAGE,
    description:
      '读取一篇 Confluence 页面正文（markdown 化，超长自动截断并支持 offset 续取）。页面 id 来自 confluence_search。',
    parameters: {
      id: { type: 'string', required: true, description: '页面 id（confluence_search 结果里的 id）' },
      site: { type: 'string', description: '站点名；缺省用唯一站点或默认站点' },
      maxChars: {
        type: 'integer',
        description: `本次读取的字符数（${PAGE_CHARS_MIN}-${PAGE_CHARS_MAX}，缺省 ${DEFAULT_PAGE_CHARS}）`,
      },
      offset: { type: 'integer', description: '起始字符偏移（续取时传上次返回的 offset + body 长度）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          url: { type: 'string', required: true },
          body: { type: 'string', required: true },
          offset: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          totalChars: { type: 'integer', required: true },
          space: { type: 'string' },
          version: { type: 'integer' },
          updated: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderConfPage(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'confluence-page',
            id: value.id,
            title: value.title,
            space: value.space,
            url: value.url,
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site)
      const token = await deps.confluenceTokenOf(site)
      const client = createConfluenceClient(confluenceProductOf(site), token)
      const maxChars = clamp(args.maxChars ?? DEFAULT_PAGE_CHARS, PAGE_CHARS_MIN, PAGE_CHARS_MAX)
      return JSON.parse(
        JSON.stringify(
          await client.page(args.id.trim(), { maxChars, offset: Math.max(0, args.offset ?? 0) }, exec.signal),
        ),
      )
    },
  })

  const jiraGetTransitions = defineTool({
    name: TOOL_JIRA_GET_TRANSITIONS,
    description:
      '查询 Jira 工单当前可用的流转动作：id、名称、目标状态与屏幕字段提示。screenFields 只是提示，字段为空也不代表不能带 fields；Jira 拒绝时透传原文。',
    parameters: {
      key: { type: 'string', required: true, description: '工单号，如 PROJ-123' },
      site: {
        type: 'string',
        description: '站点名；缺省时按工单号项目键自动匹配唯一站点，再落默认站点或唯一站点',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          key: { type: 'string', required: true },
          url: { type: 'string', required: true },
          transitions: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                to: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                  },
                },
                hasFieldScreen: { type: 'boolean', required: true },
                screenFields: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'string', required: true },
                      name: { type: 'string' },
                      required: { type: 'boolean', required: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderJiraTransitions(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'atlassian-action',
            title: `${value.key} · ${value.transitions.length} transitions`,
            state: 'read',
            url: value.url,
            facts: value.transitions.map(
              (transition) =>
                `${transition.id} · ${transition.name} → ${transition.to?.name ?? '-'}${
                  transition.hasFieldScreen ? ` · ${transition.screenFields.length} fields` : ''
                }`,
            ),
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.key)
      const token = await deps.jiraTokenOf(site)
      const client = createJiraClient(jiraProductOf(site), token)
      const transitions = await client.transitions(args.key.trim(), exec.signal)
      return lossless({
        site: site.name,
        key: args.key.trim(),
        url: client.issueUrl(args.key.trim()),
        transitions,
      })
    },
  })

  const jiraGetVersions = defineTool({
    name: TOOL_JIRA_GET_VERSIONS,
    description:
      '读取 Jira 项目的版本列表：id、name、released、releaseDate 等，用来确定 fixVersions 的合法值（以项目近期现值判断，不靠猜）。',
    parameters: {
      project: {
        type: 'string',
        required: true,
        description: 'Jira 项目键，如 PROJ',
      },
      site: {
        type: 'string',
        description: '站点名；缺省时按项目键自动匹配唯一站点，再落默认站点或唯一站点',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          project: { type: 'string', required: true },
          versions: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                released: { type: 'boolean', required: true },
                releaseDate: { type: 'string' },
                archived: { type: 'boolean' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderJiraVersions(value) }],
      presentationMeta: (_args, value) =>
        JSON.parse(
          JSON.stringify({
            kind: 'atlassian-action',
            title: `${value.project} · ${value.versions.length} versions`,
            state: 'read',
            facts: value.versions.slice(0, 12).map((version) => version.name),
          }),
        ),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const project = args.project.trim()
      const site = deps.requireSite(args.site, project)
      const token = await deps.jiraTokenOf(site)
      const client = createJiraClient(jiraProductOf(site), token)
      return lossless({
        site: site.name,
        project,
        versions: await client.versions(project, exec.signal),
      })
    },
  })

  return [
    jiraSearch,
    jiraGetIssue,
    jiraGetAttachment,
    confSearch,
    confGetPage,
    jiraGetTransitions,
    jiraGetVersions,
    ...buildWriteTools(deps),
  ]
}

// —— 产物消费视图：字段与上方 schema 一致（推断值结构对齐 client 的返回类型）——

interface JiraSearchValue {
  site: string
  total: number | null
  truncated: boolean
  issues: {
    key: string
    summary: string
    url: string
    type?: string
    status?: string
    assignee?: string
    reporter?: string
    updated?: string
    fields?: Record<string, unknown>
    fieldsTruncated?: boolean
  }[]
}

interface JiraIssueValue {
  site: string
  key: string
  summary: string
  url: string
  labels: string[]
  description: string
  descriptionTruncated: boolean
  descriptionTotalChars: number
  comments: { author: string; body: string; created?: string }[]
  commentsTruncated: boolean
  commentsFiltered: number
  attachments: { id: string; filename: string; size: number; mimeType?: string }[]
  type?: string
  status?: string
  assignee?: string
  assigneeId?: string
  reporter?: string
  reporterId?: string
  created?: string
  updated?: string
  resolution?: string
  fixVersions: string[]
  versions: string[]
  priority?: string
  parent?: { key: string; summary?: string; status?: string }
  subtasks: { key: string; summary?: string; status?: string }[]
  issuelinks: {
    type: string
    direction: 'inward' | 'outward'
    key: string
    summary?: string
    status?: string
  }[]
  issuelinksTotal: number
  fields?: Record<string, unknown>
  fieldsTruncated?: boolean
}

interface ConfSearchValue {
  site: string
  total: number | null
  truncated: boolean
  results: {
    id: string
    title: string
    url: string
    space?: string
    type?: string
    excerpt?: string
    updated?: string
  }[]
}

interface ConfPageValue {
  site: string
  id: string
  title: string
  url: string
  body: string
  offset: number
  truncated: boolean
  totalChars: number
  space?: string
  version?: number
  updated?: string
}

interface JiraTransitionsValue {
  site: string
  key: string
  url: string
  transitions: {
    id: string
    name: string
    to?: { id?: string; name?: string }
    hasFieldScreen: boolean
    screenFields: { id: string; name?: string; required: boolean }[]
  }[]
}

interface JiraVersionsValue {
  site: string
  project: string
  versions: {
    id: string
    name: string
    released: boolean
    releaseDate?: string
    archived?: boolean
  }[]
}

function renderJiraSearch(value: JiraSearchValue): string {
  const head = `站点 ${value.site}：${value.total === null ? '总数未知' : `共 ${value.total} 条`}，返回 ${value.issues.length} 条`
  const lines = value.issues.map((issue) => {
    const extras = [
      issue.type,
      issue.status,
      issue.assignee === undefined ? undefined : `负责人: ${issue.assignee}`,
      issue.reporter === undefined ? undefined : `报告人: ${issue.reporter}`,
    ]
      .filter((item): item is string => item !== undefined)
      .join(' · ')
    const fields =
      issue.fields === undefined
        ? ''
        : `\n  附加字段: ${clipLine(formatFieldValues(issue.fields), 600)}${
            issue.fieldsTruncated === true ? '（部分值过长，已压缩展示）' : ''
          }`
    return `\n- [${issue.key}] ${issue.summary}${extras === '' ? '' : `（${extras}）`}\n  ${issue.url}${fields}`
  })
  const tail = value.truncated ? '\n\n结果未完全返回：可收窄 JQL 或增大 limit 后重查。' : ''
  return [head, ...lines].join('') + tail
}

function formatFieldValues(fields: Record<string, unknown>): string {
  return Object.entries(fields)
    .map(([field, value]) => `${field}=${formatFieldValue(value)}`)
    .join('; ')
}

function formatFieldValue(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return `[${value
      .map((item) =>
        typeof item === 'object' && item !== null && 'name' in item
          ? String((item as { name?: unknown }).name ?? '')
          : formatFieldValue(item),
      )
      .join(', ')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (record['truncated'] === true && typeof record['preview'] === 'string') {
      return `[过长 ${String(record['chars'] ?? '?')} 字符] ${clipLine(record['preview'], 240)}`
    }
    if (typeof record['name'] === 'string') return record['name']
    return clipLine(JSON.stringify(record), 500)
  }
  return String(value)
}

function renderJiraIssue(value: JiraIssueValue): string {
  const assignee =
    value.assignee === undefined
      ? undefined
      : `负责人: ${value.assignee}${value.assigneeId === undefined ? '' : ` (${value.assigneeId})`}`
  const reporter =
    value.reporter === undefined
      ? undefined
      : `报告人: ${value.reporter}${value.reporterId === undefined ? '' : ` (${value.reporterId})`}`
  const facts = [
    `站点: ${value.site}`,
    value.type === undefined ? undefined : `类型: ${value.type}`,
    value.status === undefined ? undefined : `状态: ${value.status}`,
    assignee,
    reporter,
    value.resolution === undefined ? undefined : `解决结果: ${value.resolution}`,
    `修复版本: ${(value.fixVersions ?? []).join(', ') || '-'}`,
    `影响版本: ${(value.versions ?? []).join(', ') || '-'}`,
    value.priority === undefined ? undefined : `优先级: ${value.priority}`,
    `标签: ${value.labels.length > 0 ? value.labels.join(', ') : '-'}`,
  ].filter((item): item is string => item !== undefined)
  const sections = [
    `${value.key} ${value.summary}`,
    facts.join(' · '),
    `创建: ${value.created ?? '-'} · 更新: ${value.updated ?? '-'} · 链接: ${value.url}`,
    '## 描述',
    value.description === '' ? '（无描述）' : value.description,
  ]
  if (value.descriptionTruncated) {
    sections.push(`（描述共 ${value.descriptionTotalChars} 字符，已截断）`)
  }
  if (value.comments.length > 0) {
    sections.push(
      `## 最近评论（${value.comments.length} 条）`,
      ...value.comments.map((comment) => {
        const meta = comment.author || '-'
        const when = comment.created === undefined ? '' : ` · ${comment.created}`
        return `- ${meta}${when}：${clipLine(comment.body, COMMENT_BODY_CHARS)}`
      }),
    )
  }
  if (value.commentsTruncated) {
    sections.push('（评论未全部返回，仅显示最近的若干条）')
  }
  if (value.commentsFiltered > 0) {
    sections.push(`（已按过滤名单排除 ${value.commentsFiltered} 条评论）`)
  }
  if (value.attachments.length > 0) {
    sections.push(
      `## 附件（下载单个附件用 jira_get_attachment，参数传 id）`,
      ...value.attachments.map(
        (attachment) =>
          `- ${attachment.id} · ${attachment.filename}（${sizeOf(attachment.size)}${
            attachment.mimeType === undefined ? '' : ` · ${attachment.mimeType}`
          }）`,
      ),
    )
  }
  if (value.parent !== undefined) {
    sections.push(
      `## 父工单\n- ${value.parent.key} · ${value.parent.summary ?? ''}${
        value.parent.status === undefined ? '' : `（${value.parent.status}）`
      }`,
    )
  }
  if ((value.subtasks ?? []).length > 0) {
    sections.push(
      `## 子任务\n${(value.subtasks ?? [])
        .map(
          (subtask) =>
            `- ${subtask.key} · ${subtask.summary ?? ''}${
              subtask.status === undefined ? '' : `（${subtask.status}）`
            }`,
        )
        .join('\n')}`,
    )
  }
  if ((value.issuelinks ?? []).length > 0) {
    sections.push(
      `## 关联工单（${value.issuelinks.length}/${value.issuelinksTotal}）\n${value.issuelinks
        .map(
          (link) =>
            `- ${link.type} · ${link.direction} · ${link.key} · ${link.summary ?? ''}${
              link.status === undefined ? '' : `（${link.status}）`
            }`,
        )
        .join('\n')}`,
    )
  }
  if (value.fields !== undefined) {
    sections.push(
      `## 附加字段\n${formatFieldValues(value.fields)}${
        value.fieldsTruncated === true ? '\n（部分附加字段过长，已压缩展示）' : ''
      }`,
    )
  }
  return sections.join('\n\n')
}

function renderJiraTransitions(value: JiraTransitionsValue): string {
  const lines = value.transitions.map((transition) => {
    const fields =
      transition.screenFields.length === 0
        ? '屏幕字段: 列表未返回（不代表不能带 fields，Jira 会最终裁决）'
        : `屏幕字段: ${transition.screenFields
            .map((field) => `${field.name ?? field.id}${field.required ? '（必填）' : ''} [${field.id}]`)
            .join('、')}`
    return `- ${transition.id} · ${transition.name} → ${transition.to?.name ?? '-'}${transition.to?.id === undefined ? '' : ` [${transition.to.id}]`}\n  ${fields}`
  })
  return [
    `${value.key} 当前可用流转（${value.transitions.length}）`,
    ...lines,
    'screenFields / hasFieldScreen 只作提示：即使显示为空，jira_transition_issue 仍可传 fields，由 Jira 返回是否允许。',
  ].join('\n')
}

function renderJiraVersions(value: JiraVersionsValue): string {
  const lines = value.versions.map(
    (version) =>
      `- ${version.name}（id=${version.id}${version.released ? '，已发布' : '，未发布'}${
        version.releaseDate === undefined ? '' : `，发布日期 ${version.releaseDate}`
      }${version.archived === true ? '，已归档' : ''}）`,
  )
  return [`${value.project} 的版本（${value.versions.length}）`, ...lines].join('\n')
}

function renderConfSearch(value: ConfSearchValue): string {
  const head = `站点 ${value.site}：${value.total === null ? '' : `共 ${value.total} 条，`}返回 ${value.results.length} 条（读取正文用 confluence_get_page，参数传 id）`
  const lines = value.results.map((item) => {
    const extras = [item.space, item.type, item.updated === undefined ? undefined : `更新: ${item.updated}`]
      .filter((entry): entry is string => entry !== undefined)
      .join(' · ')
    const excerpt = item.excerpt === undefined ? '' : `\n  摘要: ${clipLine(item.excerpt, 200)}`
    return `\n- ${item.title}${extras === '' ? '' : `（${extras}）`} id=${item.id}\n  ${item.url}${excerpt}`
  })
  const tail = value.truncated ? '\n\n结果未完全返回：可收窄 CQL 或增大 limit 后重查。' : ''
  return [head, ...lines].join('') + tail
}

function renderConfPage(value: ConfPageValue): string {
  const head = `${value.title}（${value.space ?? '-'} · 版本 ${value.version ?? '-'} · 更新 ${value.updated ?? '-'}）\n链接: ${value.url}`
  const body = value.body === '' ? '（正文为空）' : value.body
  const tail = value.truncated
    ? `\n\n（正文共 ${value.totalChars} 字符，本次从 offset ${value.offset} 起；续取请传 offset=${value.offset + value.body.length}）`
    : ''
  return `${head}\n\n${body}${tail}`
}
