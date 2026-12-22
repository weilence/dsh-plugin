import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { errMsg } from '@dsh-plugins/shared'
import { HttpError } from '@dsh-plugins/shared/http'
import { createRestClient } from './rest'
import { createJiraClient, jiraApiPrefix, type JiraIssueSnapshot } from './jira'
import { markdownToAdf, markdownToWiki } from './markdown'
import type { ToolDeps } from './tools'
import {
  confluenceProductOf,
  jiraProductOf,
  TOOL_CONF_REQUEST,
  TOOL_JIRA_ADD_COMMENT,
  TOOL_JIRA_REQUEST,
  TOOL_JIRA_TRANSITION_ISSUE,
  TOOL_JIRA_UPDATE_ISSUE,
  type ProductSite,
  type SiteKind,
} from './shared'
import {
  assertConfirmation,
  assertRequestBodyBounded,
  assertWritesEnabled,
  confirmationOf,
  normalizeApiPath,
  type HttpMethod,
  type PreviewInput,
} from './write-safety'

const lossless = (value: unknown) => JSON.parse(JSON.stringify(value))

const requestPreviewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    method: { type: 'string', required: true },
    path: { type: 'string', required: true },
    url: { type: 'string', required: true },
    body: { type: 'json' },
  },
} as const

const issueSnapshotSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    key: { type: 'string', required: true },
    summary: { type: 'string', required: true },
    status: { type: 'string' },
    resolution: { type: 'string' },
    fixVersions: { type: 'array', required: true, items: { type: 'string' } },
    assignee: { type: 'string' },
    assigneeId: { type: 'string' },
    reporter: { type: 'string' },
    reporterId: { type: 'string' },
    updated: { type: 'string' },
    url: { type: 'string', required: true },
  },
} as const

const commentSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    created: { type: 'string' },
    author: { type: 'string' },
  },
} as const

interface PreparedRequest {
  method: HttpMethod
  path: string
  url: string
  body?: JsonValue
  confirmation: string
}

function prepareRequest(
  product: 'jira' | 'confluence',
  site: ProductSite,
  method: HttpMethod,
  rawPath: string,
  body?: unknown,
): PreparedRequest {
  assertRequestBodyBounded(body)
  const normalized = normalizeApiPath(site, rawPath)
  const jsonBody = body === undefined ? undefined : (JSON.parse(JSON.stringify(body)) as JsonValue)
  const confirmation = confirmationOf({
    product,
    site,
    method,
    path: normalized.path,
    body: jsonBody,
  })
  return {
    method,
    path: normalized.path,
    url: normalized.url,
    ...(jsonBody === undefined ? {} : { body: jsonBody }),
    confirmation,
  }
}

function previewInput(
  product: 'jira' | 'confluence',
  site: ProductSite,
  prepared: PreparedRequest,
): PreviewInput {
  return {
    product,
    site,
    method: prepared.method,
    path: prepared.path,
    body: prepared.body,
  }
}

function requestView(prepared: PreparedRequest): {
  method: string
  path: string
  url: string
  body?: JsonValue
} {
  return {
    method: prepared.method,
    path: prepared.path,
    url: prepared.url,
    ...(prepared.body === undefined ? {} : { body: prepared.body }),
  }
}

/** 写方向卡片 meta：请求预览（dryRun）与回执（done）共用的结构化请求事实。 */
function presentationRequest(
  request:
    | {
        method: string
        path: string
        url: string
        body?: JsonValue
      }
    | undefined,
): Record<string, JsonValue> | undefined {
  if (request === undefined) return undefined
  return {
    method: request.method,
    path: request.path,
    url: request.url,
    ...(request.body === undefined ? {} : { body: request.body }),
  }
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function previewText(prepared: PreparedRequest): string[] {
  return [
    `将发送请求：${prepared.method} ${prepared.path}`,
    `URL: ${prepared.url}`,
    `请求体：\n${prepared.body === undefined ? '（无）' : jsonText(prepared.body)}`,
    `确认摘要：${prepared.confirmation}`,
    '确认无误后，以相同参数重调并传 dryRun: false（或省略 dryRun）以及 confirm=上面的摘要；执行时还会弹出宿主审批。',
  ]
}

function boundedResponseResult(response: {
  status: number
  contentType?: string
  text: string
  truncated: boolean
}): {
  status: number
  contentType?: string
  response?: JsonValue
  responseText?: string
  responseTruncated: boolean
} {
  if (
    !response.truncated &&
    response.text.trim() !== '' &&
    (response.contentType ?? '').toLowerCase().includes('json')
  ) {
    try {
      const parsed = JSON.parse(response.text) as JsonValue
      return {
        status: response.status,
        ...(response.contentType === undefined ? {} : { contentType: response.contentType }),
        response: parsed,
        responseTruncated: false,
      }
    } catch {
      // 非 JSON 的 content-type 撒谎很常见：原文照实返回。
    }
  }
  return {
    status: response.status,
    ...(response.contentType === undefined ? {} : { contentType: response.contentType }),
    responseText: response.text,
    responseTruncated: response.truncated,
  }
}

/**
 * 把用户友好的字段简写归一成 Jira 原生形态；已经给出 Jira 原生对象的值原样透传。
 * 例如 resolution: "已解决" → { name: "已解决" }；assignee: "<id>"
 * 在 Cloud → { accountId }，在 Server → { name }。未知字段不改。
 */
function normalizeJiraFields(siteKind: SiteKind, raw: unknown): Record<string, JsonValue> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, 'fields 必须是 Jira 字段对象（字段名 → 字段值）')
  }
  const fields = JSON.parse(JSON.stringify(raw)) as Record<string, JsonValue>
  for (const field of ['resolution', 'priority']) {
    if (typeof fields[field] === 'string') fields[field] = { name: fields[field] as string }
  }
  for (const field of ['fixVersions', 'versions']) {
    const value = fields[field]
    if (typeof value === 'string') fields[field] = [{ name: value }]
    else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
      fields[field] = value.map((item) => ({ name: item }))
    }
  }
  for (const field of ['assignee', 'reporter']) {
    if (typeof fields[field] === 'string') {
      fields[field] =
        siteKind === 'cloud' ? { accountId: fields[field] as string } : { name: fields[field] as string }
    }
  }
  return fields
}

function assertNonEmptyFields(fields: Record<string, JsonValue>): void {
  if (Object.keys(fields).length === 0) throw new HttpError(400, 'fields 不能为空对象')
}

function writeBaseSchema() {
  return {
    site: { type: 'string', required: true },
    key: { type: 'string', required: true },
    dryRun: { type: 'boolean', required: true },
    request: requestPreviewSchema,
    confirmation: { type: 'string' },
  } as const
}

function snapshotLine(snapshot: JiraIssueSnapshot): string {
  return [
    `${snapshot.key} ${snapshot.summary}`,
    `状态: ${snapshot.status ?? '-'}`,
    `解决结果: ${snapshot.resolution ?? '-'}`,
    `修复版本: ${snapshot.fixVersions.join(', ') || '-'}`,
    `负责人: ${snapshot.assignee ?? '-'}${snapshot.assigneeId === undefined ? '' : ` (${snapshot.assigneeId})`}`,
    `报告人: ${snapshot.reporter ?? '-'}${snapshot.reporterId === undefined ? '' : ` (${snapshot.reporterId})`}`,
    `链接: ${snapshot.url}`,
  ].join(' · ')
}

/**
 * 写已经成功后，读回核对失败不能伪装成「整次写失败」——那会诱导模型重试并重复写入。
 * 把核对失败原样放进 verificationError，写结果本身仍算成功。
 */
async function snapshotAfterWrite(
  client: ReturnType<typeof createJiraClient>,
  key: string,
  signal?: AbortSignal,
): Promise<{ issue?: JiraIssueSnapshot; verificationError?: string }> {
  try {
    return { issue: await client.snapshot(key, signal) }
  } catch (error) {
    return { verificationError: errMsg(error) }
  }
}

function verificationSuffix(error: string | undefined): string {
  return error === undefined
    ? ''
    : `\n写后核对失败：${error}\n写操作本身已成功，不要盲目重试；请用 jira_get_issue 重新核对。`
}

function renderWritePreview(args: {
  site: string
  key: string
  prepared: PreparedRequest
  transition?: { id: string; name: string }
  comment?: boolean
}): string {
  const lines = [
    `【写操作预览】${args.site} · ${args.key}`,
    ...(args.transition === undefined ? [] : [`流转: ${args.transition.name}（id=${args.transition.id}）`]),
    ...(args.comment === true ? ['评论正文将按站点形态转换：Cloud → ADF，Server → wiki markup。'] : []),
    ...previewText(args.prepared),
  ]
  return lines.join('\n')
}

function buildRawRequestTool(
  deps: ToolDeps,
  options: {
    name: string
    product: 'jira' | 'confluence'
    description: string
  },
) {
  return defineTool({
    name: options.name,
    description: options.description,
    parameters: {
      method: {
        type: 'string',
        required: true,
        enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        description: 'HTTP 方法；GET 只读，其它方法都要先 dryRun 预览并带 confirm，且需要站点已开启写操作',
      },
      path: {
        type: 'string',
        required: true,
        description:
          '相对已配置产品根地址的 REST path，必须以 / 开头；Jira 如 /rest/api/2/issue/PROJ-1，Confluence Cloud 需带 /wiki 前缀（如 /wiki/rest/api/content/123），Server 如 /rest/api/content/123。限定同源且位于配置的 base path 内',
      },
      body: {
        type: 'json',
        description: 'JSON 请求体；只用于非 GET 方法（GET 带了会被拒绝）',
      },
      site: {
        type: 'string',
        description: '站点名；缺省时按 path 里的项目键自动匹配唯一站点，再落默认站点或唯一站点',
      },
      dryRun: {
        type: 'boolean',
        description:
          '非 GET 写请求的预览开关：true 时只返回精确的 method/path/body 与 confirmation，不发送请求',
      },
      confirm: {
        type: 'string',
        description:
          '执行写请求时必填：上一次 dryRun 返回的 confirmation 原样值；请求变化后摘要不匹配会被拒绝',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          site: { type: 'string', required: true },
          product: { type: 'string', enum: ['jira', 'confluence'], required: true },
          dryRun: { type: 'boolean', required: true },
          executed: { type: 'boolean', required: true },
          request: { ...requestPreviewSchema, required: true },
          confirmation: { type: 'string' },
          status: { type: 'integer' },
          contentType: { type: 'string' },
          response: { type: 'json' },
          responseText: { type: 'string' },
          responseTruncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: (value.dryRun
            ? [
                `【${value.product} 写操作预览】${value.request.method} ${value.request.path}`,
                `URL: ${value.request.url}`,
                `请求体：\n${value.request.body === undefined ? '（无）' : jsonText(value.request.body)}`,
                `确认摘要：${value.confirmation ?? ''}`,
                '确认后以相同参数重新调用并传 confirm；执行时会弹出宿主审批。',
              ]
            : [
                `${value.product} 请求 ${value.request.method} ${value.request.path} → HTTP ${value.status ?? '?'}`,
                value.response !== undefined
                  ? jsonText(value.response)
                  : (value.responseText ?? '（无响应体）'),
                value.responseTruncated === true ? '（响应已截断，仅显示前 32 KiB）' : '',
              ]
          )
            .filter((line) => line !== '')
            .join('\n'),
        },
      ],
      presentationMeta: (_args, value) =>
        lossless({
          kind: 'atlassian-action',
          action: options.product === 'jira' ? 'jira-request' : 'confluence-request',
          state: value.dryRun ? 'dryRun' : 'done',
          site: value.site,
          request: presentationRequest(value.request),
          confirmation: value.dryRun ? value.confirmation : undefined,
          httpStatus: value.dryRun ? undefined : value.status,
          contentType: value.dryRun ? undefined : value.contentType,
          response: value.dryRun ? undefined : value.response,
          responseText: value.dryRun ? undefined : value.responseText,
          responseTruncated: value.dryRun ? undefined : value.responseTruncated === true,
        }),
    },
    isConcurrencySafe: (args) => args.method === 'GET',
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.path)
      const productSite = options.product === 'jira' ? jiraProductOf(site) : confluenceProductOf(site)
      const method = args.method as HttpMethod
      if (method === 'GET' && args.body !== undefined) {
        throw new HttpError(400, 'GET 请求不能带 body；需要 query 请直接写在 path 里')
      }
      if (method === 'GET' && args.dryRun === true) {
        throw new HttpError(400, 'GET 是只读请求，不需要 dryRun 与 confirm')
      }
      const isWrite = method !== 'GET'
      if (isWrite) assertWritesEnabled(site)
      const prepared = prepareRequest(options.product, productSite, method, args.path, args.body)
      const input = previewInput(options.product, productSite, prepared)

      if (isWrite && args.dryRun === true) {
        return lossless({
          site: site.name,
          product: options.product,
          dryRun: true,
          executed: false,
          request: requestView(prepared),
          confirmation: prepared.confirmation,
        })
      }
      if (isWrite) assertConfirmation(input, args.confirm)

      const token =
        options.product === 'jira' ? await deps.jiraTokenOf(site) : await deps.confluenceTokenOf(site)
      const rest = createRestClient(productSite, token)
      const response = await rest.request(method, prepared.path, prepared.body, exec.signal)
      return lossless({
        site: site.name,
        product: options.product,
        dryRun: false,
        executed: true,
        request: requestView(prepared),
        ...boundedResponseResult(response),
      })
    },
  })
}

export function buildWriteTools(deps: ToolDeps) {
  const jiraRequest = buildRawRequestTool(deps, {
    name: TOOL_JIRA_REQUEST,
    product: 'jira',
    description:
      'Jira REST 长尾逃生口：复用当前站点与宿主凭据，把请求限定在同源、已配置 base path 内。GET 直接读取；POST/PUT/PATCH/DELETE 必须先 dryRun 预览精确请求并带 confirm，且站点需开启写操作。响应有界（32 KiB）。',
  })
  const confluenceRequest = buildRawRequestTool(deps, {
    name: TOOL_CONF_REQUEST,
    product: 'confluence',
    description:
      'Confluence REST 长尾逃生口：复用当前站点与宿主凭据，把请求限定在同源、已配置 base path 内。GET 直接读取；非 GET 必须先 dryRun 预览并带 confirm，且站点需开启写操作。响应有界（32 KiB）。',
  })

  const jiraAddComment = defineTool({
    name: TOOL_JIRA_ADD_COMMENT,
    description:
      '给 Jira 工单添加评论。正文收 Markdown，插件按站点形态转换：Cloud 发 ADF，Server / DC 发 wiki markup；返回评论 id 与写后工单关键字段。写操作先 dryRun 预览，再带 confirm 执行并经宿主审批。',
    parameters: {
      key: { type: 'string', required: true, description: '工单号，如 PROJ-123' },
      body: {
        type: 'string',
        required: true,
        description: 'Markdown 评论正文；支持常用标题、列表、引用、代码块与行内标记，未识别的语法按文本发送',
      },
      site: { type: 'string', description: '站点名；缺省时按工单号项目键自动匹配唯一站点' },
      dryRun: { type: 'boolean', description: 'true = 只返回精确请求预览与 confirmation，不发送评论' },
      confirm: { type: 'string', description: '执行时传上一次 dryRun 返回的 confirmation' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...writeBaseSchema(),
          comment: commentSchema,
          issue: issueSnapshotSchema,
          verificationError: { type: 'string' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: value.dryRun
            ? renderWritePreview({
                site: value.site,
                key: value.key,
                prepared: {
                  method: value.request?.method as HttpMethod,
                  path: value.request?.path ?? '',
                  url: value.request?.url ?? '',
                  body: value.request?.body,
                  confirmation: value.confirmation ?? '',
                },
                comment: true,
              })
            : [
                `已给 ${value.key} 添加评论 ${value.comment?.id ?? '?'}${value.comment?.author === undefined ? '' : ` · ${value.comment.author}`}`,
                value.comment?.created === undefined ? '' : `创建时间: ${value.comment.created}`,
                value.issue === undefined ? '' : snapshotLine(value.issue),
                verificationSuffix(value.verificationError).trim(),
              ]
                .filter((line) => line !== '')
                .join('\n'),
        },
      ],
      presentationMeta: (args, value) =>
        lossless({
          kind: 'atlassian-action',
          action: 'jira-add-comment',
          state: value.dryRun ? 'dryRun' : 'done',
          site: value.site,
          key: value.key,
          request: value.dryRun ? presentationRequest(value.request) : undefined,
          confirmation: value.dryRun ? value.confirmation : undefined,
          commentBody: value.dryRun ? args.body : undefined,
          comment: value.dryRun ? undefined : value.comment,
          issue: value.dryRun ? undefined : value.issue,
          verificationError: value.dryRun ? undefined : value.verificationError,
        }),
    },
    isConcurrencySafe: () => false,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.key)
      assertWritesEnabled(site)
      if (args.body.trim() === '') throw new HttpError(400, '评论正文不能为空')
      const token = await deps.jiraTokenOf(site)
      const productSite = jiraProductOf(site)
      const client = createJiraClient(productSite, token)
      const key = args.key.trim()
      const converted = site.kind === 'cloud' ? markdownToAdf(args.body) : markdownToWiki(args.body)
      const path = `${jiraApiPrefix(site.kind)}/issue/${encodeURIComponent(key)}/comment`
      const prepared = prepareRequest('jira', productSite, 'POST', path, { body: converted })
      const input = previewInput('jira', productSite, prepared)
      if (args.dryRun === true) {
        return lossless({
          site: site.name,
          key,
          dryRun: true,
          request: requestView(prepared),
          confirmation: prepared.confirmation,
        })
      }
      assertConfirmation(input, args.confirm)
      const comment = await client.addComment(key, converted, exec.signal)
      const readBack = await snapshotAfterWrite(client, key, exec.signal)
      return lossless({ site: site.name, key, dryRun: false, comment, ...readBack })
    },
  })

  const jiraTransitionIssue = defineTool({
    name: TOOL_JIRA_TRANSITION_ISSUE,
    description:
      '执行 Jira 流转，可一次带 Jira 原生 fields（如 resolution、fixVersions、assignee）。transition 可传 id 或名字。不要依据 jira_get_transitions 的 screenFields 为空就拒绝带字段；Jira 拒绝时原文会透传。写后返回 status、resolution、fixVersions、assignee 等关键字段。',
    parameters: {
      key: { type: 'string', required: true, description: '工单号，如 PROJ-123' },
      transition: {
        type: 'string',
        required: true,
        description: '可用流转的 id 或名称（名称有多个匹配时必须改用 id）；可先用 jira_get_transitions 查',
      },
      fields: {
        type: 'json',
        description:
          'Jira 原生字段对象，原样透传。简写：resolution/priority 可给 name，fixVersions 可给名称数组，assignee/reporter 可给账号 id（Cloud 包成 accountId，Server 包成 name）；如 {"resolution":"已解决","fixVersions":["3.6.10-RC7"]}',
      },
      site: { type: 'string', description: '站点名；缺省时按工单号项目键自动匹配唯一站点' },
      dryRun: { type: 'boolean', description: 'true = 只返回精确请求预览与 confirmation，不执行流转' },
      confirm: { type: 'string', description: '执行时传上一次 dryRun 返回的 confirmation' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...writeBaseSchema(),
          transition: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              name: { type: 'string', required: true },
            },
          },
          issue: issueSnapshotSchema,
          verificationError: { type: 'string' },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: value.dryRun
            ? renderWritePreview({
                site: value.site,
                key: value.key,
                prepared: {
                  method: value.request?.method as HttpMethod,
                  path: value.request?.path ?? '',
                  url: value.request?.url ?? '',
                  body: value.request?.body,
                  confirmation: value.confirmation ?? '',
                },
                transition: value.transition,
              })
            : [
                `已执行流转：${value.transition.name}（id=${value.transition.id}）`,
                value.issue === undefined ? '' : snapshotLine(value.issue),
                verificationSuffix(value.verificationError).trim(),
              ]
                .filter((line) => line !== '')
                .join('\n'),
        },
      ],
      presentationMeta: (_args, value) =>
        lossless({
          kind: 'atlassian-action',
          action: 'jira-transition-issue',
          state: value.dryRun ? 'dryRun' : 'done',
          site: value.site,
          key: value.key,
          transition: value.transition,
          request: value.dryRun ? presentationRequest(value.request) : undefined,
          confirmation: value.dryRun ? value.confirmation : undefined,
          issue: value.dryRun ? undefined : value.issue,
          verificationError: value.dryRun ? undefined : value.verificationError,
        }),
    },
    isConcurrencySafe: () => false,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.key)
      assertWritesEnabled(site)
      const token = await deps.jiraTokenOf(site)
      const productSite = jiraProductOf(site)
      const client = createJiraClient(productSite, token)
      const key = args.key.trim()
      const transitions = await client.transitions(key, exec.signal)
      const wanted = args.transition.trim()
      const byId = transitions.find((transition) => transition.id === wanted)
      const byName = transitions.filter((transition) => transition.name === wanted)
      const matched =
        byId ??
        (byName.length === 1
          ? byName[0]
          : byName.length > 1
            ? undefined
            : transitions.find((transition) => transition.name.toLowerCase() === wanted.toLowerCase()))
      if (matched === undefined) {
        if (byName.length > 1) {
          throw new HttpError(
            400,
            `流转名称「${wanted}」有多个匹配，请改传 id：${byName.map((item) => item.id).join('、')}`,
          )
        }
        throw new HttpError(
          400,
          `当前工单没有可用流转「${wanted}」；可用：${
            transitions.map((transition) => `${transition.id} ${transition.name}`).join('、') || '（无）'
          }`,
        )
      }
      const fields = args.fields === undefined ? undefined : normalizeJiraFields(site.kind, args.fields)
      if (fields !== undefined) assertNonEmptyFields(fields)
      const path = `${jiraApiPrefix(site.kind)}/issue/${encodeURIComponent(key)}/transitions`
      const body = {
        transition: { id: matched.id },
        ...(fields === undefined ? {} : { fields }),
      }
      const prepared = prepareRequest('jira', productSite, 'POST', path, body)
      const input = previewInput('jira', productSite, prepared)
      if (args.dryRun === true) {
        return lossless({
          site: site.name,
          key,
          dryRun: true,
          request: requestView(prepared),
          confirmation: prepared.confirmation,
          transition: { id: matched.id, name: matched.name },
        })
      }
      assertConfirmation(input, args.confirm)
      await client.transition(key, matched.id, fields, exec.signal)
      const readBack = await snapshotAfterWrite(client, key, exec.signal)
      return lossless({
        site: site.name,
        key,
        dryRun: false,
        transition: { id: matched.id, name: matched.name },
        ...readBack,
      })
    },
  })

  const jiraUpdateIssue = defineTool({
    name: TOOL_JIRA_UPDATE_ISSUE,
    description:
      '只改 Jira 字段（PUT），用于流转后的 fixVersions、assignee 等单独更新。fields 为 Jira 原生字段对象并原样透传；Jira 的字段级 errors 原文会透出。写后返回 status、resolution、fixVersions、assignee 等关键字段。',
    parameters: {
      key: { type: 'string', required: true, description: '工单号，如 PROJ-123' },
      fields: {
        type: 'json',
        required: true,
        description:
          '要改的 Jira 字段对象（至少一个键）。简写：resolution/priority 可给 name，fixVersions 可给名称数组，assignee/reporter 可给账号 id（Cloud 包成 accountId，Server 包成 name）；未知字段原样发送',
      },
      site: { type: 'string', description: '站点名；缺省时按工单号项目键自动匹配唯一站点' },
      dryRun: { type: 'boolean', description: 'true = 只返回精确请求预览与 confirmation，不发送更新' },
      confirm: { type: 'string', description: '执行时传上一次 dryRun 返回的 confirmation' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...writeBaseSchema(),
          issue: issueSnapshotSchema,
          verificationError: { type: 'string' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.dryRun
            ? renderWritePreview({
                site: value.site,
                key: value.key,
                prepared: {
                  method: value.request?.method as HttpMethod,
                  path: value.request?.path ?? '',
                  url: value.request?.url ?? '',
                  body: value.request?.body,
                  confirmation: value.confirmation ?? '',
                },
              })
            : [
                `已更新 ${value.key}`,
                value.issue === undefined ? '' : snapshotLine(value.issue),
                verificationSuffix(value.verificationError).trim(),
              ]
                .filter((line) => line !== '')
                .join('\n'),
        },
      ],
      presentationMeta: (args, value) => {
        const fieldNames =
          typeof args.fields === 'object' && args.fields !== null && !Array.isArray(args.fields)
            ? Object.keys(args.fields)
            : []
        return lossless({
          kind: 'atlassian-action',
          action: 'jira-update-issue',
          state: value.dryRun ? 'dryRun' : 'done',
          site: value.site,
          key: value.key,
          fieldNames,
          request: value.dryRun ? presentationRequest(value.request) : undefined,
          confirmation: value.dryRun ? value.confirmation : undefined,
          issue: value.dryRun ? undefined : value.issue,
          verificationError: value.dryRun ? undefined : value.verificationError,
        })
      },
    },
    isConcurrencySafe: () => false,
    timeoutMs: 35_000,
    async execute(args, exec) {
      const site = deps.requireSite(args.site, args.key)
      assertWritesEnabled(site)
      const fields = normalizeJiraFields(site.kind, args.fields)
      assertNonEmptyFields(fields)
      const token = await deps.jiraTokenOf(site)
      const productSite = jiraProductOf(site)
      const client = createJiraClient(productSite, token)
      const key = args.key.trim()
      const path = `${jiraApiPrefix(site.kind)}/issue/${encodeURIComponent(key)}`
      const prepared = prepareRequest('jira', productSite, 'PUT', path, { fields })
      const input = previewInput('jira', productSite, prepared)
      if (args.dryRun === true) {
        return lossless({
          site: site.name,
          key,
          dryRun: true,
          request: requestView(prepared),
          confirmation: prepared.confirmation,
        })
      }
      assertConfirmation(input, args.confirm)
      await client.update(key, fields, exec.signal)
      const readBack = await snapshotAfterWrite(client, key, exec.signal)
      return lossless({ site: site.name, key, dryRun: false, ...readBack })
    },
  })

  return [jiraRequest, confluenceRequest, jiraAddComment, jiraTransitionIssue, jiraUpdateIssue]
}
