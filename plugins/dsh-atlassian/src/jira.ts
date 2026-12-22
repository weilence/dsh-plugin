import { adfToMarkdown, truncateText, wikiToMarkdown } from './markup'
import { createRestClient, type FetchLike } from './rest'
import type { ProductSite, SiteKind } from './shared'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

export interface JiraIssueSummary {
  key: string
  summary: string
  type?: string
  status?: string
  assignee?: string
  reporter?: string
  updated?: string
  url: string
  /** 仅当调用方通过 fields 请求附加字段时出现；值是 Jira 原始字段值（有界压缩）。 */
  fields?: Record<string, JsonValue>
  fieldsTruncated?: boolean
}

export interface JiraSearchResult {
  site: string
  /** 新版 cloud 搜索不保证返回总数；null = 未知。 */
  total: number | null
  issues: JiraIssueSummary[]
  truncated: boolean
}

export interface JiraComment {
  author: string
  created?: string
  body: string
}

/** 附件清单条目：不含内容，内容按 id 用 jira_get_attachment 按需下载。 */
export interface JiraAttachment {
  id: string
  filename: string
  size: number
  mimeType?: string
}

export interface JiraIssueDetail extends JiraIssueSummary {
  /** 产物经宿主管道按 output schema 强校验，四个 client 方法都必须携带站点名。 */
  site: string
  reporter?: string
  reporterId?: string
  assigneeId?: string
  labels: string[]
  created?: string
  description: string
  descriptionTruncated: boolean
  descriptionTotalChars: number
  comments: JiraComment[]
  commentsTruncated: boolean
  /** 扫描范围内被排除名单命中的评论条数（评论端点无服务端按作者过滤，过滤在扫描时进行）。 */
  commentsFiltered: number
  /** 附件清单（不含内容）；图片等按 id 走 jira_get_attachment 按需下载。 */
  attachments: JiraAttachment[]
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
}

export interface JiraTransitionField {
  id: string
  name?: string
  required: boolean
}

export interface JiraTransition {
  id: string
  name: string
  to?: { id?: string; name?: string }
  hasFieldScreen: boolean
  screenFields: JiraTransitionField[]
}

export interface JiraVersion {
  id: string
  name: string
  released: boolean
  releaseDate?: string
  archived?: boolean
}

export interface JiraIssueSnapshot {
  key: string
  summary: string
  status?: string
  resolution?: string
  fixVersions: string[]
  assignee?: string
  assigneeId?: string
  reporter?: string
  reporterId?: string
  updated?: string
  url: string
}

interface RawFields {
  summary?: unknown
  issuetype?: { name?: unknown }
  status?: { name?: unknown }
  assignee?: { displayName?: unknown }
  reporter?: { displayName?: unknown }
  labels?: unknown
  created?: unknown
  updated?: unknown
  description?: unknown
  attachment?: unknown
  resolution?: unknown
  fixVersions?: unknown
  versions?: unknown
  priority?: unknown
  parent?: unknown
  subtasks?: unknown
  issuelinks?: unknown
  [fieldId: string]: unknown
}

interface RawAttachment {
  id?: unknown
  filename?: unknown
  size?: unknown
  mimeType?: unknown
  content?: unknown
}

interface RawComment {
  id?: unknown
  author?: { displayName?: unknown }
  created?: unknown
  body?: unknown
}

interface RawPerson {
  displayName?: unknown
  accountId?: unknown
  name?: unknown
}

const MAX_RAW_FIELD_CHARS = 2_000
const MAX_ISSUELINKS = 50

export function jiraApiPrefix(kind: SiteKind): string {
  return kind === 'cloud' ? '/rest/api/3' : '/rest/api/2'
}

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

function personName(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return
  return optionalText((value as RawPerson).displayName)
}

function personId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return
  const person = value as RawPerson
  return optionalText(person.accountId) ?? optionalText(person.name)
}

function named(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return
  return optionalText((value as { name?: unknown }).name)
}

function versionNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => named(entry)).filter((entry): entry is string => entry !== undefined)
}

function issueRef(value: unknown): { key: string; summary?: string; status?: string } | undefined {
  if (typeof value !== 'object' || value === null) return
  const record = value as { key?: unknown; fields?: unknown }
  const key = optionalText(record.key)
  if (key === undefined) return
  const fields =
    typeof record.fields === 'object' && record.fields !== null ? (record.fields as RawFields) : {}
  return {
    key,
    summary: optionalText(fields.summary),
    status: named(fields.status),
  }
}

/**
 * 长尾字段可能是任意结构；原样保留小的 JSON，超出预算时明确标出截断标记，
 * 避免一个 customfield 把整次工具产物撑爆。需要的完整内容可改用 jira_get_issue。
 */
function compactFieldValue(value: unknown): { value: JsonValue; truncated: boolean } {
  const normalized = JSON.parse(JSON.stringify(value)) as JsonValue
  const serialized = JSON.stringify(normalized)
  if (serialized === undefined || serialized.length <= MAX_RAW_FIELD_CHARS) {
    return { value: normalized, truncated: false }
  }
  return {
    value: { truncated: true, chars: serialized.length, preview: serialized.slice(0, MAX_RAW_FIELD_CHARS) },
    truncated: true,
  }
}

function selectedFields(
  fields: RawFields,
  requested: readonly string[] | undefined,
): { values?: Record<string, JsonValue>; truncated?: boolean } {
  if (requested === undefined || requested.length === 0) return {}
  const values: Record<string, JsonValue> = {}
  let truncated = false
  for (const fieldId of requested) {
    if (fields[fieldId] === undefined) continue
    const compacted = compactFieldValue(fields[fieldId])
    values[fieldId] = compacted.value
    if (compacted.truncated) truncated = true
  }
  return truncated ? { values, truncated: true } : { values }
}

/** 附件清单条目解析：id / filename / size 是后续按 id 下载的最小事实，缺一不可。 */
function parseAttachments(value: unknown): JiraAttachment[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (item): item is RawAttachment =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RawAttachment).id === 'string' &&
        typeof (item as RawAttachment).filename === 'string' &&
        typeof (item as RawAttachment).size === 'number',
    )
    .map((item) => ({
      id: item.id as string,
      filename: item.filename as string,
      size: item.size as number,
      mimeType: optionalText(item.mimeType),
    }))
}

function bodyToMarkdown(kind: SiteKind, body: unknown): string {
  if (kind === 'cloud') return adfToMarkdown(body)
  return typeof body === 'string' ? wikiToMarkdown(body) : ''
}

/** Jira REST client：cloud v3 与 server v2 的搜索/详情差异收在这一层。 */
export function createJiraClient(site: ProductSite, token: string, fetchImpl?: FetchLike) {
  const rest = createRestClient(site, token, fetchImpl)
  const apiPrefix = jiraApiPrefix(site.kind)
  const baseUrl = site.url.replace(/\/+$/, '')
  const issueUrl = (key: string): string => `${baseUrl}/browse/${encodeURIComponent(key)}`

  const SEARCH_FIELDS = [
    'summary',
    'issuetype',
    'status',
    'assignee',
    'reporter',
    'labels',
    'created',
    'updated',
  ]
  const DETAIL_FIELDS = [
    'description',
    'attachment',
    'resolution',
    'fixVersions',
    'versions',
    'priority',
    'parent',
    'subtasks',
    'issuelinks',
  ]
  const SNAPSHOT_FIELDS = [
    'summary',
    'status',
    'resolution',
    'fixVersions',
    'assignee',
    'reporter',
    'updated',
  ]
  const unique = (values: readonly string[]): string[] => [...new Set(values)]

  /** 机器人刷屏保护：扫描上限（超出即停并如实报告），防被排除评论占满近期历史时无限翻页。 */
  const COMMENT_SCAN_MAX = 200

  /**
   * 评论端点没有按作者过滤的服务端参数，且默认最旧在前：
   * orderBy=-created 让最新在前，从最新往回逐页扫描，排除名单命中不计数，
   * 攒满请求数或触及扫描上限即停——热工单与机器人刷屏都不把调用拖垮。
   */
  async function fetchRecentComments(
    encoded: string,
    options: { wanted: number; excludeAuthors: string[] },
    signal?: AbortSignal,
  ): Promise<{ comments: JiraComment[]; truncated: boolean; filtered: number }> {
    if (options.wanted <= 0) return { comments: [], truncated: false, filtered: 0 }
    const excluded = options.excludeAuthors.map((entry) => entry.toLowerCase())
    const pageSize = options.wanted + 10
    const comments: JiraComment[] = []
    let filtered = 0
    let scanned = 0
    let total: number | null = null
    for (let startAt = 0; comments.length < options.wanted; startAt += pageSize) {
      if (total !== null && scanned >= Math.min(total, COMMENT_SCAN_MAX)) break
      const payload = (await rest.get(
        `${apiPrefix}/issue/${encoded}/comment?maxResults=${pageSize}&startAt=${startAt}&orderBy=-created`,
        signal,
      )) as { comments?: unknown; total?: unknown } | null
      if (typeof payload?.total === 'number') total = payload.total
      const list = Array.isArray(payload?.comments) ? (payload.comments as RawComment[]) : []
      if (list.length === 0) break
      for (const comment of list) {
        scanned += 1
        if (comments.length >= options.wanted) break
        const author = optionalText(comment.author?.displayName) ?? ''
        if (excluded.some((entry) => author.toLowerCase().includes(entry))) {
          filtered += 1
          continue
        }
        comments.push({
          author,
          created: optionalText(comment.created),
          body: bodyToMarkdown(site.kind, comment.body),
        })
      }
      // 不足一页即到末尾；同时防服务端对越界 startAt 夹取导致停在同一页。
      if (list.length < pageSize) break
    }
    return { comments, truncated: total !== null && scanned < total, filtered }
  }

  function parseSummary(key: string, fields: RawFields): JiraIssueSummary {
    return {
      key,
      summary: optionalText(fields.summary) ?? '',
      type: optionalText(fields.issuetype?.name),
      status: optionalText(fields.status?.name),
      assignee: optionalText(fields.assignee?.displayName),
      reporter: optionalText(fields.reporter?.displayName),
      updated: optionalText(fields.updated),
      url: issueUrl(key),
    }
  }

  return {
    issueUrl,
    async search(
      jql: string,
      limit: number,
      options: { signal?: AbortSignal; fields?: readonly string[] } = {},
    ): Promise<JiraSearchResult> {
      // cloud：旧 /rest/api/3/search 已整体移除，走新 /search/jql（POST，nextPageToken 分页）；
      // server：/rest/api/2/search 原样可用。
      const requested = unique([...SEARCH_FIELDS, ...(options.fields ?? [])])
      const payload =
        site.kind === 'cloud'
          ? await rest.post(
              `${apiPrefix}/search/jql`,
              { jql, maxResults: limit, fields: requested },
              options.signal,
            )
          : await rest.get(
              `${apiPrefix}/search?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=${requested.join(',')}`,
              options.signal,
            )
      const record = payload as { issues?: unknown; total?: unknown; nextPageToken?: unknown } | null
      const list = Array.isArray(record?.issues)
        ? (record.issues as { key?: unknown; fields?: RawFields }[])
        : []
      const total = typeof record?.total === 'number' ? record.total : null
      const truncated =
        total !== null
          ? list.length < total
          : typeof record?.nextPageToken === 'string' || typeof record?.nextPageToken === 'object'
      return {
        site: site.name,
        total,
        truncated,
        issues: list
          .filter((item) => typeof item.key === 'string')
          .map((item) => {
            const fields = item.fields ?? {}
            const summary = parseSummary(item.key as string, fields)
            const extra = selectedFields(fields, options.fields)
            if (extra.values !== undefined) summary.fields = extra.values
            if (extra.truncated === true) summary.fieldsTruncated = true
            return summary
          }),
      }
    },
    async issue(
      key: string,
      options: {
        comments: number
        maxDescriptionChars: number
        excludeAuthors?: string[]
        fields?: readonly string[]
      },
      signal?: AbortSignal,
    ): Promise<JiraIssueDetail> {
      const encoded = encodeURIComponent(key)
      // fields 参数会让 Jira 裁剪返回体，详情必须显式带上 description 与 attachment。
      const requested = unique([...SEARCH_FIELDS, ...DETAIL_FIELDS, ...(options.fields ?? [])])
      const payload = await rest.get(`${apiPrefix}/issue/${encoded}?fields=${requested.join(',')}`, signal)
      const fields = ((payload as { fields?: unknown } | null)?.fields ?? {}) as RawFields
      const description = truncateText(
        bodyToMarkdown(site.kind, fields.description),
        options.maxDescriptionChars,
      )
      const recent = await fetchRecentComments(
        encoded,
        { wanted: options.comments, excludeAuthors: options.excludeAuthors ?? [] },
        signal,
      )
      const rawLinks = Array.isArray(fields.issuelinks) ? fields.issuelinks : []
      const issuelinks = rawLinks
        .map((entry) => {
          if (typeof entry !== 'object' || entry === null) return
          const link = entry as {
            type?: { name?: unknown; outward?: unknown; inward?: unknown }
            outwardIssue?: unknown
            inwardIssue?: unknown
          }
          const outward = issueRef(link.outwardIssue)
          const inward = outward === undefined ? issueRef(link.inwardIssue) : undefined
          const ref = outward ?? inward
          if (ref === undefined) return
          return {
            type:
              optionalText(link.type?.name) ??
              (outward !== undefined ? optionalText(link.type?.outward) : optionalText(link.type?.inward)) ??
              'related',
            direction: outward !== undefined ? ('outward' as const) : ('inward' as const),
            ...ref,
          }
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
      const parent = issueRef(fields.parent)
      const extra = selectedFields(fields, options.fields)
      return {
        site: site.name,
        ...parseSummary(key, fields),
        reporter: optionalText(fields.reporter?.displayName),
        reporterId: personId(fields.reporter),
        assigneeId: personId(fields.assignee),
        labels: Array.isArray(fields.labels)
          ? fields.labels.filter((item): item is string => typeof item === 'string')
          : [],
        created: optionalText(fields.created),
        description: description.text,
        descriptionTruncated: description.truncated,
        descriptionTotalChars: description.totalChars,
        comments: recent.comments,
        commentsTruncated: recent.truncated,
        commentsFiltered: recent.filtered,
        attachments: parseAttachments(fields.attachment),
        resolution: named(fields.resolution),
        fixVersions: versionNames(fields.fixVersions),
        versions: versionNames(fields.versions),
        priority: named(fields.priority),
        ...(parent === undefined ? {} : { parent }),
        subtasks: Array.isArray(fields.subtasks)
          ? fields.subtasks
              .map((entry) => issueRef(entry))
              .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
          : [],
        issuelinks: issuelinks.slice(0, MAX_ISSUELINKS),
        issuelinksTotal: rawLinks.length,
        ...(extra.values === undefined ? {} : { fields: extra.values }),
        ...(extra.truncated === true ? { fieldsTruncated: true } : {}),
      }
    },
    async transitions(key: string, signal?: AbortSignal): Promise<JiraTransition[]> {
      const payload = await rest.get(
        `${apiPrefix}/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`,
        signal,
      )
      const list = (payload as { transitions?: unknown } | null)?.transitions
      if (!Array.isArray(list)) return []
      return list
        .map((entry) => {
          if (typeof entry !== 'object' || entry === null) return
          const transition = entry as {
            id?: unknown
            name?: unknown
            to?: { id?: unknown; name?: unknown }
            fields?: unknown
          }
          const id = optionalText(transition.id)
          const name = optionalText(transition.name)
          if (id === undefined || name === undefined) return
          const rawFields =
            typeof transition.fields === 'object' &&
            transition.fields !== null &&
            !Array.isArray(transition.fields)
              ? (transition.fields as Record<string, unknown>)
              : {}
          const screenFields = Object.entries(rawFields).map(([fieldId, definition]) => {
            const details =
              typeof definition === 'object' && definition !== null
                ? (definition as { name?: unknown; required?: unknown })
                : {}
            return {
              id: fieldId,
              name: optionalText(details.name),
              required: details.required === true,
            }
          })
          const toId = optionalText(transition.to?.id)
          const toName = optionalText(transition.to?.name)
          return {
            id,
            name,
            ...(toId === undefined && toName === undefined
              ? {}
              : {
                  to: {
                    ...(toId === undefined ? {} : { id: toId }),
                    ...(toName === undefined ? {} : { name: toName }),
                  },
                }),
            hasFieldScreen: screenFields.length > 0,
            screenFields,
          }
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    },
    async transition(
      key: string,
      transitionId: string,
      fields: unknown,
      signal?: AbortSignal,
    ): Promise<void> {
      await rest.post(
        `${apiPrefix}/issue/${encodeURIComponent(key)}/transitions`,
        {
          transition: { id: transitionId },
          ...(fields === undefined ? {} : { fields }),
        },
        signal,
      )
    },
    async update(key: string, fields: unknown, signal?: AbortSignal): Promise<void> {
      await rest.put(`${apiPrefix}/issue/${encodeURIComponent(key)}`, { fields }, signal)
    },
    async addComment(
      key: string,
      body: unknown,
      signal?: AbortSignal,
    ): Promise<{ id: string; created?: string; author?: string }> {
      const payload = (await rest.post(
        `${apiPrefix}/issue/${encodeURIComponent(key)}/comment`,
        { body },
        signal,
      )) as RawComment | null
      const id = optionalText(payload?.id)
      if (id === undefined) throw new Error('Jira 创建评论的响应缺少评论 id')
      return {
        id,
        created: optionalText(payload?.created),
        author: optionalText(payload?.author?.displayName),
      }
    },
    async versions(projectKey: string, signal?: AbortSignal): Promise<JiraVersion[]> {
      const payload = await rest.get(
        `${apiPrefix}/project/${encodeURIComponent(projectKey)}/versions`,
        signal,
      )
      if (!Array.isArray(payload)) return []
      return payload
        .map((entry) => {
          if (typeof entry !== 'object' || entry === null) return
          const version = entry as {
            id?: unknown
            name?: unknown
            released?: unknown
            releaseDate?: unknown
            archived?: unknown
          }
          const id = optionalText(version.id)
          const name = optionalText(version.name)
          if (id === undefined || name === undefined) return
          return {
            id,
            name,
            released: version.released === true,
            releaseDate: optionalText(version.releaseDate),
            ...(typeof version.archived === 'boolean' ? { archived: version.archived } : {}),
          }
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    },
    async snapshot(key: string, signal?: AbortSignal): Promise<JiraIssueSnapshot> {
      const payload = (await rest.get(
        `${apiPrefix}/issue/${encodeURIComponent(key)}?fields=${SNAPSHOT_FIELDS.join(',')}`,
        signal,
      )) as { key?: unknown; fields?: unknown } | null
      const fields = (payload?.fields ?? {}) as RawFields
      return {
        key: optionalText(payload?.key) ?? key,
        summary: optionalText(fields.summary) ?? '',
        status: named(fields.status),
        resolution: named(fields.resolution),
        fixVersions: versionNames(fields.fixVersions),
        assignee: personName(fields.assignee),
        assigneeId: personId(fields.assignee),
        reporter: personName(fields.reporter),
        reporterId: personId(fields.reporter),
        updated: optionalText(fields.updated),
        url: issueUrl(key),
      }
    },
    /** 附件元数据：content 是下载用的绝对 URL（认证在宿主域内）。 */
    async attachment(
      id: string,
      signal?: AbortSignal,
    ): Promise<{ filename: string; size: number; mimeType?: string; content: string }> {
      const payload = (await rest.get(
        `${apiPrefix}/attachment/${encodeURIComponent(id)}`,
        signal,
      )) as RawAttachment | null
      const filename = optionalText(payload?.filename)
      const content = optionalText(payload?.content)
      if (filename === undefined || content === undefined) {
        throw new Error(`附件 ${id} 元数据不完整：缺少 filename 或 content`)
      }
      return {
        filename,
        size: typeof payload?.size === 'number' ? payload.size : 0,
        mimeType: optionalText(payload?.mimeType),
        content,
      }
    },
    /** 附件内容下载：url 来自 attachment() 的 content。 */
    async download(url: string, signal?: AbortSignal): Promise<Buffer> {
      return rest.getBinary(url, signal)
    },
    /** 连接测试：轻量身份端点，两代 API 同名。 */
    async myself(signal?: AbortSignal): Promise<void> {
      await rest.get(`${apiPrefix}/myself`, signal)
    },
  }
}

export type JiraClient = ReturnType<typeof createJiraClient>
