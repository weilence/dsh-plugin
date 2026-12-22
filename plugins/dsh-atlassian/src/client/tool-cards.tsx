import { useMemo, type ReactNode } from 'react'
import {
  DisclosureRow,
  IconApiOutlineRegular,
  IconBranchOutlineRegular,
  IconBrowseOutlineRegular,
  IconDeliverDocRegular,
  IconEditOutlineRegular,
  IconLayersOutlineRegular,
  IconListPenOutlineRegular,
  IconPaperclipOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  InspectButton,
  MarkdownText,
  Tag,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { NS, type AtlassianT } from './locales'
import styles from './tool-cards.module.css'

// 卡片界面文案走宿主 locale；业务事实来自 presentationMeta（持久化在
// tool/result 上，历史回放同样可读）。行壳复用宿主 DisclosureRow，与内置
// 工具行同一条 24px 基线；展开区用宿主原语渲染结构化内容。

type ToolCardProps = ToolCallViewProps & PropsLocale<typeof NS>

const ICONS = {
  search: <IconSearchOutlineRegular />,
  issue: <IconDeliverDocRegular />,
  page: <IconBrowseOutlineRegular />,
  attachment: <IconPaperclipOutlineRegular />,
  transitions: <IconBranchOutlineRegular />,
  versions: <IconLayersOutlineRegular />,
  api: <IconApiOutlineRegular />,
  comment: <IconListPenOutlineRegular />,
  edit: <IconEditOutlineRegular />,
} as const

// —— 基础读取 ——

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const metaOfKind = (meta: unknown, kind: string): Record<string, unknown> | null =>
  isRecord(meta) && meta['kind'] === kind ? meta : null

const stringOf = (record: Record<string, unknown>, key: string): string | undefined =>
  typeof record[key] === 'string' ? (record[key] as string) : undefined

const nonEmpty = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = stringOf(record, key)
  return value !== undefined && value !== '' ? value : undefined
}

const clip = (text: string, max = 80): string => (text.length > max ? `${text.slice(0, max)}…` : text)

/** 模型面渲染文本（含截断说明）；preparing 阶段节点无 content。 */
function textOf(block: unknown): string {
  const content =
    isRecord(block) && Array.isArray(block['content']) ? (block['content'] as readonly unknown[]) : []
  return content
    .map((entry) =>
      isRecord(entry) && entry['type'] === 'text' && typeof entry['text'] === 'string' ? entry['text'] : '',
    )
    .filter((text) => text !== '')
    .join('\n')
}

function firstLine(text: string, max = 140): string {
  const line = text.split(/\r?\n/).find((item) => item.trim() !== '') ?? ''
  return clip(line.trim(), max)
}

/** 进行中阶段读取流式参数（preparing 时它是增长视图）；失败或 meta 缺失的回退标题也用它。 */
function arg(view: ToolCallViewProps, key: string): string {
  return view.block.args.text(key) ?? ''
}

/** 外链图标与 Inspect 的固定文案；均在词典里维护。 */
const linkLabel = (t: AtlassianT): string => t('tool.openLink')

function useMarkdownLabels(t: AtlassianT): MarkdownLabels {
  return useMemo(
    () => ({
      code: {
        copyLabel: t('tool.markdown.copy'),
        copiedLabel: t('tool.markdown.copied'),
        toolbarLabels: {
          codeLabel: t('tool.markdown.code'),
          wrapLabel: t('tool.markdown.wrap'),
          unwrapLabel: t('tool.markdown.unwrap'),
        },
      },
      footnotes: t('tool.markdown.footnotes'),
    }),
    [t],
  )
}

// —— meta 形状守卫（旧记录或畸形 meta 回落通用展示） ——

interface SearchIssue {
  key: string
  summary: string
  type?: string
  status?: string
  assignee?: string
  url: string
}

interface JiraSearchMeta {
  kind: 'jira-search'
  jql?: string
  total: number | null
  truncated: boolean
  issues: SearchIssue[]
}

interface ConfSearchResult {
  id: string
  title: string
  space?: string
  type?: string
  updated?: string
  excerpt?: string
  url: string
}

interface ConfSearchMeta {
  kind: 'confluence-search'
  cql?: string
  total: number | null
  truncated: boolean
  results: ConfSearchResult[]
}

interface IssueMeta {
  kind: 'jira-issue'
  key: string
  summary: string
  status?: string
  type?: string
  assignee?: string
  url: string
}

interface PageMeta {
  kind: 'confluence-page'
  id: string
  title: string
  space?: string
  url: string
}

interface AttachmentMeta {
  kind: 'jira-attachment'
  filename: string
  site?: string
  path?: string
  size?: number
  mimeType?: string
}

interface TransitionItem {
  id: string
  name: string
  to?: { id?: string; name?: string }
  hasFieldScreen: boolean
  screenFields: { id: string; name?: string; required: boolean }[]
}

interface TransitionsMeta {
  kind: 'jira-transitions'
  key: string
  url: string
  transitions: TransitionItem[]
}

interface VersionItem {
  id: string
  name: string
  released: boolean
  releaseDate?: string
  archived?: boolean
}

interface VersionsMeta {
  kind: 'jira-versions'
  project: string
  versions: VersionItem[]
}

type ActionName =
  'jira-request' | 'confluence-request' | 'jira-add-comment' | 'jira-transition-issue' | 'jira-update-issue'

interface RequestMeta {
  method: string
  path: string
  url: string
  body?: unknown
}

interface IssueSnapshot {
  key: string
  summary: string
  status?: string
  resolution?: string
  fixVersions: string[]
  assignee?: string
  reporter?: string
  updated?: string
  url: string
}

interface CommentMeta {
  id: string
  author?: string
  created?: string
}

interface ActionMeta {
  kind: 'atlassian-action'
  action: ActionName
  state: 'dryRun' | 'done'
  site?: string
  key?: string
  request?: RequestMeta
  confirmation?: string
  httpStatus?: number
  contentType?: string
  response?: unknown
  responseText?: string
  responseTruncated: boolean
  commentBody?: string
  comment?: CommentMeta
  transition?: { id: string; name: string }
  fieldNames: string[]
  issue?: IssueSnapshot
  verificationError?: string
}

function asJiraSearchMeta(meta: unknown): JiraSearchMeta | null {
  const record = metaOfKind(meta, 'jira-search')
  if (record === null || !Array.isArray(record['issues'])) return null
  return {
    kind: 'jira-search',
    jql: nonEmpty(record, 'jql'),
    total: typeof record['total'] === 'number' ? record['total'] : null,
    truncated: record['truncated'] === true,
    issues: record['issues'].filter(isRecord).map((item) => ({
      key: stringOf(item, 'key') ?? '',
      summary: stringOf(item, 'summary') ?? '',
      type: nonEmpty(item, 'type'),
      status: nonEmpty(item, 'status'),
      assignee: nonEmpty(item, 'assignee'),
      url: stringOf(item, 'url') ?? '',
    })),
  }
}

function asConfSearchMeta(meta: unknown): ConfSearchMeta | null {
  const record = metaOfKind(meta, 'confluence-search')
  if (record === null || !Array.isArray(record['results'])) return null
  return {
    kind: 'confluence-search',
    cql: nonEmpty(record, 'cql'),
    total: typeof record['total'] === 'number' ? record['total'] : null,
    truncated: record['truncated'] === true,
    results: record['results'].filter(isRecord).map((item) => ({
      id: stringOf(item, 'id') ?? '',
      title: stringOf(item, 'title') ?? '',
      space: nonEmpty(item, 'space'),
      type: nonEmpty(item, 'type'),
      updated: nonEmpty(item, 'updated'),
      excerpt: nonEmpty(item, 'excerpt'),
      url: stringOf(item, 'url') ?? '',
    })),
  }
}

function asIssueMeta(meta: unknown): IssueMeta | null {
  const record = metaOfKind(meta, 'jira-issue')
  if (record === null) return null
  const key = nonEmpty(record, 'key')
  const url = nonEmpty(record, 'url')
  if (key === undefined || url === undefined) return null
  return {
    kind: 'jira-issue',
    key,
    summary: stringOf(record, 'summary') ?? '',
    status: nonEmpty(record, 'status'),
    type: nonEmpty(record, 'type'),
    assignee: nonEmpty(record, 'assignee'),
    url,
  }
}

function asPageMeta(meta: unknown): PageMeta | null {
  const record = metaOfKind(meta, 'confluence-page')
  if (record === null) return null
  const url = nonEmpty(record, 'url')
  if (url === undefined) return null
  return {
    kind: 'confluence-page',
    id: stringOf(record, 'id') ?? '',
    title: stringOf(record, 'title') ?? '',
    space: nonEmpty(record, 'space'),
    url,
  }
}

function asAttachmentMeta(meta: unknown): AttachmentMeta | null {
  const record = metaOfKind(meta, 'jira-attachment')
  if (record === null) return null
  const filename = nonEmpty(record, 'filename')
  if (filename === undefined) return null
  return {
    kind: 'jira-attachment',
    filename,
    site: nonEmpty(record, 'site'),
    path: nonEmpty(record, 'path'),
    size: typeof record['size'] === 'number' ? record['size'] : undefined,
    mimeType: nonEmpty(record, 'mimeType'),
  }
}

function asTransitionsMeta(meta: unknown): TransitionsMeta | null {
  const record = metaOfKind(meta, 'jira-transitions')
  if (record === null || !Array.isArray(record['transitions'])) return null
  const key = nonEmpty(record, 'key')
  const url = nonEmpty(record, 'url')
  if (key === undefined || url === undefined) return null
  const transitions: TransitionItem[] = []
  for (const item of record['transitions']) {
    if (!isRecord(item)) continue
    const id = nonEmpty(item, 'id')
    const name = nonEmpty(item, 'name')
    if (id === undefined || name === undefined) continue
    const to = isRecord(item['to'])
      ? { id: nonEmpty(item['to'], 'id'), name: nonEmpty(item['to'], 'name') }
      : undefined
    const screenFields: TransitionItem['screenFields'] = []
    if (Array.isArray(item['screenFields'])) {
      for (const field of item['screenFields']) {
        if (!isRecord(field)) continue
        const fieldId = nonEmpty(field, 'id')
        if (fieldId === undefined) continue
        screenFields.push({
          id: fieldId,
          name: nonEmpty(field, 'name'),
          required: field['required'] === true,
        })
      }
    }
    transitions.push({
      id,
      name,
      ...(to === undefined ? {} : { to }),
      hasFieldScreen: item['hasFieldScreen'] === true,
      screenFields,
    })
  }
  return { kind: 'jira-transitions', key, url, transitions }
}

function asVersionsMeta(meta: unknown): VersionsMeta | null {
  const record = metaOfKind(meta, 'jira-versions')
  if (record === null || !Array.isArray(record['versions'])) return null
  const project = nonEmpty(record, 'project')
  if (project === undefined) return null
  const versions: VersionItem[] = []
  for (const item of record['versions']) {
    if (!isRecord(item)) continue
    const id = nonEmpty(item, 'id')
    const name = nonEmpty(item, 'name')
    if (id === undefined || name === undefined) continue
    versions.push({
      id,
      name,
      released: item['released'] === true,
      releaseDate: nonEmpty(item, 'releaseDate'),
      archived: item['archived'] === true,
    })
  }
  return { kind: 'jira-versions', project, versions }
}

function parseRequest(value: unknown): RequestMeta | null {
  if (!isRecord(value)) return null
  const method = nonEmpty(value, 'method')
  const path = nonEmpty(value, 'path')
  const url = nonEmpty(value, 'url')
  if (method === undefined || path === undefined || url === undefined) return null
  return {
    method,
    path,
    url,
    ...(Object.hasOwn(value, 'body') ? { body: value['body'] } : {}),
  }
}

function parseSnapshot(value: unknown): IssueSnapshot | undefined {
  if (!isRecord(value)) return undefined
  const key = nonEmpty(value, 'key')
  const url = nonEmpty(value, 'url')
  if (key === undefined || url === undefined) return undefined
  return {
    key,
    summary: stringOf(value, 'summary') ?? '',
    status: nonEmpty(value, 'status'),
    resolution: nonEmpty(value, 'resolution'),
    fixVersions: Array.isArray(value['fixVersions'])
      ? value['fixVersions'].filter((item): item is string => typeof item === 'string')
      : [],
    assignee: nonEmpty(value, 'assignee'),
    reporter: nonEmpty(value, 'reporter'),
    updated: nonEmpty(value, 'updated'),
    url,
  }
}

function parseComment(value: unknown): CommentMeta | undefined {
  if (!isRecord(value)) return undefined
  const id = nonEmpty(value, 'id')
  if (id === undefined) return undefined
  return { id, author: nonEmpty(value, 'author'), created: nonEmpty(value, 'created') }
}

function parseTransitionBrief(value: unknown): { id: string; name: string } | undefined {
  if (!isRecord(value)) return undefined
  const id = nonEmpty(value, 'id')
  const name = nonEmpty(value, 'name')
  return id === undefined || name === undefined ? undefined : { id, name }
}

function asActionMeta(meta: unknown, action: ActionName): ActionMeta | null {
  const record = metaOfKind(meta, 'atlassian-action')
  if (record === null || record['action'] !== action) return null
  const state = record['state']
  if (state !== 'dryRun' && state !== 'done') return null
  const request = record['request'] === undefined ? undefined : parseRequest(record['request'])
  if (record['request'] !== undefined && request === null) return null
  const transition = parseTransitionBrief(record['transition'])
  if (action === 'jira-request' || action === 'confluence-request') {
    if (request === null || request === undefined) return null
    if (state === 'done' && typeof record['httpStatus'] !== 'number') return null
  } else {
    if (nonEmpty(record, 'key') === undefined) return null
    if (state === 'dryRun' && (request === null || request === undefined)) return null
    if (action === 'jira-transition-issue' && transition === undefined) return null
  }
  return {
    kind: 'atlassian-action',
    action,
    state,
    site: nonEmpty(record, 'site'),
    key: nonEmpty(record, 'key'),
    request: request ?? undefined,
    confirmation: nonEmpty(record, 'confirmation'),
    httpStatus: typeof record['httpStatus'] === 'number' ? record['httpStatus'] : undefined,
    contentType: nonEmpty(record, 'contentType'),
    response: Object.hasOwn(record, 'response') ? record['response'] : undefined,
    responseText: stringOf(record, 'responseText'),
    responseTruncated: record['responseTruncated'] === true,
    commentBody: stringOf(record, 'commentBody'),
    comment: parseComment(record['comment']),
    transition,
    fieldNames: Array.isArray(record['fieldNames'])
      ? record['fieldNames'].filter((item): item is string => typeof item === 'string' && item !== '')
      : [],
    issue: parseSnapshot(record['issue']),
    verificationError: nonEmpty(record, 'verificationError'),
  }
}

// —— 行壳与通用块 ——

interface CardShellProps {
  view: ToolCardProps
  icon: ReactNode
  title: string
  summary?: string
  suffix?: ReactNode
  link?: string
  running?: boolean
  errorText?: string
  expandable: boolean
  children?: ReactNode
}

/** 宿主原生 24px 行壳：图标 · 标题 · 摘要 · 尾部标签 · 外链图标；展开区在行下。 */
function CardShell({
  view,
  icon,
  title,
  summary,
  suffix,
  link,
  running = false,
  errorText,
  expandable,
  children,
}: CardShellProps): ReactNode {
  const disclosure = view.useDisclosure()
  const { t } = view
  const open = expandable && disclosure.expanded
  const showError = errorText !== undefined && errorText !== ''
  const collapsed =
    showError || (summary !== undefined && summary !== '') || suffix !== undefined ? (
      <>
        {showError ? (
          <>
            <span className={styles.errDot} aria-hidden />
            <span className={styles.errorSummary}>{errorText}</span>
          </>
        ) : summary !== undefined && summary !== '' ? (
          <>
            <span className={styles.sep} data-shimmer-decoration aria-hidden />
            <span className={styles.summary}>{summary}</span>
          </>
        ) : null}
        {suffix === undefined ? null : <span className={styles.suffix}>{suffix}</span>}
      </>
    ) : undefined
  return (
    <div className={styles.root} data-inspect-scope>
      <DisclosureRow
        icon={icon}
        title={title}
        open={open}
        expandable={expandable}
        onToggle={disclosure.toggle}
        running={running}
        expandOnRowClick
        keepContentWhenOpen
        titleClassName={styles.title}
        collapsedContent={collapsed}
        headerAccessory={
          link === undefined ? undefined : (
            <a
              className={styles.openLink}
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={linkLabel(t)}
              title={linkLabel(t)}
            >
              <IconRightUpOutlineRegular size={14} />
            </a>
          )
        }
      >
        {open ? (
          <>
            {children}
            {view.inspect === undefined ? null : (
              <InspectButton label={t('tool.inspect')} onClick={view.inspect} className={styles.inspect} />
            )}
          </>
        ) : undefined}
      </DisclosureRow>
    </div>
  )
}

function PendingCard(props: {
  view: ToolCardProps
  icon: ReactNode
  title: string
  summary?: string
}): ReactNode {
  return (
    <CardShell
      view={props.view}
      icon={props.icon}
      title={props.title}
      summary={props.summary}
      running
      expandable={false}
    />
  )
}

/** 失败或 meta 缺失时的兜底行：错误态红点 + 错误首行；展开仍给工具原文（保留换行）。 */
function fallbackRow(
  view: ToolCardProps,
  icon: ReactNode,
  title: string,
  summary: string | undefined,
): ReactNode {
  const text = textOf(view.block)
  const failed = view.phase === 'result' && view.block.isError
  return (
    <CardShell
      view={view}
      icon={icon}
      title={title}
      summary={failed ? undefined : summary}
      errorText={failed ? firstLine(text) || view.t('tool.failed') : undefined}
      expandable={text !== ''}
    >
      <div className={styles.surface}>
        <pre className={styles.rawText}>{text}</pre>
      </div>
    </CardShell>
  )
}

function SearchCount(props: {
  t: AtlassianT
  product: 'jira' | 'conf'
  total: number | null
  shown: number
}): ReactNode {
  const { t, product, total, shown } = props
  return (
    <span className={styles.suffixText}>
      {total !== null
        ? t(`tool.${product}.hits`, { count: total })
        : t(`tool.${product}.shown`, { count: shown })}
    </span>
  )
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// —— 只读：检索 ——

export function JiraSearchCard(props: ToolCardProps): ReactNode {
  const icon = ICONS.search
  const title = props.t('tool.title.jiraSearch')
  const pendingSummary = clip(arg(props, 'jql'), 80)
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary || undefined} />
  }
  const meta = asJiraSearchMeta(props.block.meta)
  if (props.block.isError || meta === null)
    return fallbackRow(props, icon, title, pendingSummary || undefined)
  return (
    <CardShell
      view={props}
      icon={icon}
      title={title}
      summary={meta.jql === undefined ? undefined : clip(meta.jql, 80)}
      suffix={
        <>
          <SearchCount t={props.t} product="jira" total={meta.total} shown={meta.issues.length} />
          {meta.truncated ? <Tag tone="warning">{props.t('tool.search.truncated')}</Tag> : null}
        </>
      }
      expandable
    >
      <div className={styles.surface}>
        {meta.issues.length === 0 ? (
          <div className={styles.emptyText}>{props.t('tool.search.empty')}</div>
        ) : (
          <ul className={styles.resultList}>
            {meta.issues.map((issue, index) => {
              const facts = [
                issue.type,
                issue.status,
                issue.assignee === undefined
                  ? undefined
                  : `${props.t('tool.field.assignee')}: ${issue.assignee}`,
              ]
                .filter((item): item is string => item !== undefined && item !== '')
                .join(' · ')
              return (
                <li key={`${issue.key}-${index}`} className={styles.resultItem}>
                  <div className={styles.resultHead}>
                    <span className={styles.itemKey}>{issue.key}</span>
                    {issue.url === '' ? (
                      <span className={styles.itemStrong}>{issue.summary}</span>
                    ) : (
                      <a
                        className={styles.itemLink}
                        href={issue.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {issue.summary || issue.url}
                      </a>
                    )}
                  </div>
                  {facts === '' ? null : <div className={styles.itemMeta}>{facts}</div>}
                </li>
              )
            })}
          </ul>
        )}
        {meta.truncated ? <div className={styles.note}>{props.t('tool.search.truncatedHint')}</div> : null}
      </div>
    </CardShell>
  )
}

export function ConfSearchCard(props: ToolCardProps): ReactNode {
  const icon = ICONS.search
  const title = props.t('tool.title.confSearch')
  const pendingSummary = clip(arg(props, 'cql'), 80)
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary || undefined} />
  }
  const meta = asConfSearchMeta(props.block.meta)
  if (props.block.isError || meta === null)
    return fallbackRow(props, icon, title, pendingSummary || undefined)
  return (
    <CardShell
      view={props}
      icon={icon}
      title={title}
      summary={meta.cql === undefined ? undefined : clip(meta.cql, 80)}
      suffix={
        <>
          <SearchCount t={props.t} product="conf" total={meta.total} shown={meta.results.length} />
          {meta.truncated ? <Tag tone="warning">{props.t('tool.search.truncated')}</Tag> : null}
        </>
      }
      expandable
    >
      <div className={styles.surface}>
        {meta.results.length === 0 ? (
          <div className={styles.emptyText}>{props.t('tool.search.empty')}</div>
        ) : (
          <ul className={styles.resultList}>
            {meta.results.map((item, index) => {
              const facts = [
                item.space,
                item.type,
                item.updated === undefined ? undefined : props.t('tool.updatedAt', { date: item.updated }),
              ]
                .filter((entry): entry is string => entry !== undefined && entry !== '')
                .join(' · ')
              return (
                <li key={`${item.id}-${index}`} className={styles.resultItem}>
                  <div className={styles.resultHead}>
                    {item.url === '' ? (
                      <span className={styles.itemStrong}>{item.title}</span>
                    ) : (
                      <a
                        className={styles.itemLink}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {item.title || item.url}
                      </a>
                    )}
                  </div>
                  {facts === '' ? null : <div className={styles.itemMeta}>{facts}</div>}
                  {item.excerpt === undefined ? null : (
                    <div className={styles.itemExcerpt}>{item.excerpt}</div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {meta.truncated ? <div className={styles.note}>{props.t('tool.search.truncatedHint')}</div> : null}
      </div>
    </CardShell>
  )
}

// —— 只读：实体 ——

export function JiraIssueCard(props: ToolCardProps): ReactNode {
  const labels = useMarkdownLabels(props.t)
  const icon = ICONS.issue
  const title = props.t('tool.title.getIssue')
  const pendingSummary = arg(props, 'key')
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary || undefined} />
  }
  const meta = asIssueMeta(props.block.meta)
  if (props.block.isError || meta === null)
    return fallbackRow(props, icon, title, pendingSummary || undefined)
  const body = textOf(props.block)
  const heading = meta.summary === '' ? meta.key : `${meta.key} · ${clip(meta.summary, 80)}`
  return (
    <CardShell
      view={props}
      icon={icon}
      title={heading}
      suffix={meta.status === undefined ? undefined : <Tag tone="outline">{meta.status}</Tag>}
      link={meta.url}
      expandable={body !== ''}
    >
      <div className={styles.surface}>
        <MarkdownText text={body} labels={labels} variant="compact" />
      </div>
    </CardShell>
  )
}

export function ConfPageCard(props: ToolCardProps): ReactNode {
  const labels = useMarkdownLabels(props.t)
  const icon = ICONS.page
  const title = props.t('tool.title.getPage')
  const pendingId = arg(props, 'id')
  const pendingSummary = pendingId === '' ? undefined : `#${pendingId}`
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary} />
  }
  const meta = asPageMeta(props.block.meta)
  if (props.block.isError || meta === null) return fallbackRow(props, icon, title, pendingSummary)
  const body = textOf(props.block)
  return (
    <CardShell
      view={props}
      icon={icon}
      title={clip(meta.title || meta.id || title, 60)}
      summary={meta.space}
      link={meta.url}
      expandable={body !== ''}
    >
      <div className={styles.surface}>
        <MarkdownText text={body} labels={labels} variant="compact" />
      </div>
    </CardShell>
  )
}

export function JiraAttachmentCard(props: ToolCardProps): ReactNode {
  const icon = ICONS.attachment
  const title = props.t('tool.title.getAttachment')
  const pendingId = arg(props, 'id')
  const pendingSummary = pendingId === '' ? undefined : `#${pendingId}`
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary} />
  }
  const meta = asAttachmentMeta(props.block.meta)
  if (props.block.isError || meta === null) return fallbackRow(props, icon, title, pendingSummary)
  const filePath = meta.path
  const details = [meta.size === undefined ? undefined : sizeText(meta.size), meta.mimeType]
    .filter((item): item is string => item !== undefined && item !== '')
    .join(' · ')
  const hasBody = filePath !== undefined || details !== '' || textOf(props.block) !== ''
  return (
    <CardShell
      view={props}
      icon={icon}
      title={clip(meta.filename, 60)}
      summary={meta.site}
      expandable={hasBody}
    >
      {filePath === undefined && details === '' ? (
        <div className={styles.surface}>
          <pre className={styles.rawText}>{textOf(props.block)}</pre>
        </div>
      ) : (
        <div className={styles.surface}>
          <div className={styles.stack}>
            {filePath === undefined ? null : (
              <button
                type="button"
                className={styles.fileLink}
                title={props.t('tool.openFile')}
                onClick={() => props.openFile(filePath)}
              >
                {filePath}
              </button>
            )}
            {details === '' ? null : <div className={styles.itemMeta}>{details}</div>}
          </div>
        </div>
      )}
    </CardShell>
  )
}

// —— 只读：列表 ——

export function JiraTransitionsCard(props: ToolCardProps): ReactNode {
  const icon = ICONS.transitions
  const title = props.t('tool.title.getTransitions')
  const pendingSummary = arg(props, 'key')
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary || undefined} />
  }
  const meta = asTransitionsMeta(props.block.meta)
  if (props.block.isError || meta === null)
    return fallbackRow(props, icon, title, pendingSummary || undefined)
  return (
    <CardShell
      view={props}
      icon={icon}
      title={`${title} · ${meta.key}`}
      summary={props.t('tool.transitions.count', { count: meta.transitions.length })}
      link={meta.url}
      expandable
    >
      <div className={styles.surface}>
        {meta.transitions.length === 0 ? (
          <div className={styles.emptyText}>{props.t('tool.list.empty')}</div>
        ) : (
          <ul className={styles.resultList}>
            {meta.transitions.map((transition) => (
              <li key={transition.id} className={styles.transitionItem}>
                <div className={styles.resultHead}>
                  <span className={styles.itemKey}>#{transition.id}</span>
                  <span className={styles.itemStrong}>{transition.name}</span>
                  <span className={styles.itemArrow} aria-hidden>
                    →
                  </span>
                  <span className={styles.itemStrong}>{transition.to?.name ?? '—'}</span>
                  {transition.hasFieldScreen && transition.screenFields.length > 0 ? (
                    <span className={styles.itemMeta}>
                      {props.t('tool.transitions.fields', { count: transition.screenFields.length })}
                    </span>
                  ) : null}
                </div>
                {transition.screenFields.length === 0 ? null : (
                  <div className={styles.fieldChips}>
                    {transition.screenFields.map((field) => (
                      <span key={field.id} className={styles.fieldChip}>
                        {field.name ?? field.id}
                        {field.required ? (
                          <span className={styles.requiredMark} title={props.t('tool.transitions.required')}>
                            *
                          </span>
                        ) : null}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className={styles.note}>{props.t('tool.transitions.hint')}</div>
      </div>
    </CardShell>
  )
}

export function JiraVersionsCard(props: ToolCardProps): ReactNode {
  const icon = ICONS.versions
  const title = props.t('tool.title.getVersions')
  const pendingSummary = arg(props, 'project')
  if (props.phase !== 'result') {
    return <PendingCard view={props} icon={icon} title={title} summary={pendingSummary || undefined} />
  }
  const meta = asVersionsMeta(props.block.meta)
  if (props.block.isError || meta === null)
    return fallbackRow(props, icon, title, pendingSummary || undefined)
  return (
    <CardShell
      view={props}
      icon={icon}
      title={`${title} · ${meta.project}`}
      summary={props.t('tool.versions.count', { count: meta.versions.length })}
      expandable
    >
      <div className={styles.surface}>
        {meta.versions.length === 0 ? (
          <div className={styles.emptyText}>{props.t('tool.list.empty')}</div>
        ) : (
          <ul className={styles.resultList}>
            {meta.versions.map((version) => (
              <li key={version.id} className={styles.versionItem}>
                <span className={styles.itemStrong}>{version.name}</span>
                <Tag tone={version.released ? 'success' : 'neutral'}>
                  {version.released ? props.t('tool.versions.released') : props.t('tool.versions.unreleased')}
                </Tag>
                {version.archived === true ? (
                  <Tag tone="quiet">{props.t('tool.versions.archived')}</Tag>
                ) : null}
                {version.releaseDate === undefined ? null : (
                  <span className={styles.itemMeta}>
                    {props.t('tool.versions.releaseDate', { date: version.releaseDate })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </CardShell>
  )
}

// —— 写回执 / REST ——

function actionChrome(t: AtlassianT, action: ActionName): { icon: ReactNode; title: string } {
  switch (action) {
    case 'jira-request':
      return { icon: ICONS.api, title: t('tool.title.jiraRequest') }
    case 'confluence-request':
      return { icon: ICONS.api, title: t('tool.title.confRequest') }
    case 'jira-add-comment':
      return { icon: ICONS.comment, title: t('tool.title.addComment') }
    case 'jira-transition-issue':
      return { icon: ICONS.transitions, title: t('tool.title.transitionIssue') }
    case 'jira-update-issue':
      return { icon: ICONS.edit, title: t('tool.title.updateIssue') }
  }
}

function pendingActionSummary(view: ToolCallViewProps, action: ActionName): string | undefined {
  if (action === 'jira-request' || action === 'confluence-request') {
    const line = `${arg(view, 'method')} ${arg(view, 'path')}`.trim()
    return line === '' ? undefined : clip(line, 80)
  }
  const key = arg(view, 'key')
  if (key === '') return undefined
  if (action === 'jira-transition-issue') {
    const transition = arg(view, 'transition')
    return transition === '' ? key : clip(`${key} → ${transition}`, 80)
  }
  return key
}

function tagNodes(tags: ReactNode[]): ReactNode | undefined {
  return tags.length === 0 ? undefined : <>{tags}</>
}

function actionSuffix(meta: ActionMeta, t: AtlassianT): ReactNode | undefined {
  if (meta.state === 'dryRun') return <Tag tone="info">{t('tool.state.preview')}</Tag>
  if (meta.action === 'jira-request' || meta.action === 'confluence-request') {
    const tags: ReactNode[] = []
    if (meta.httpStatus !== undefined) {
      const ok = meta.httpStatus >= 200 && meta.httpStatus < 300
      tags.push(
        <Tag key="http" tone={ok ? 'success' : 'neutral'}>
          HTTP {meta.httpStatus}
        </Tag>,
      )
    }
    if (meta.responseTruncated) {
      tags.push(
        <Tag key="truncated" tone="warning">
          {t('tool.search.truncated')}
        </Tag>,
      )
    }
    return tagNodes(tags)
  }
  const tags: ReactNode[] = []
  if (meta.issue?.status !== undefined) {
    tags.push(
      <Tag key="status" tone="outline">
        {meta.issue.status}
      </Tag>,
    )
  }
  if (meta.verificationError !== undefined) {
    tags.push(
      <Tag key="unverified" tone="warning">
        {t('tool.state.unverified')}
      </Tag>,
    )
  }
  return tagNodes(tags)
}

function DryRunBody(props: { request: RequestMeta; confirmation?: string; t: AtlassianT }): ReactNode {
  const { request, confirmation, t } = props
  return (
    <>
      <div className={styles.kvRow}>
        <span className={styles.kvLabel}>{t('tool.request.url')}</span>
        <span className={styles.urlValue}>{request.url}</span>
      </div>
      <div className={styles.block}>
        <div className={styles.blockLabel}>{t('tool.request.body')}</div>
        {request.body === undefined ? (
          <div className={styles.itemMeta}>{t('tool.request.noBody')}</div>
        ) : (
          <pre className={styles.code}>{JSON.stringify(request.body, null, 2)}</pre>
        )}
      </div>
      {confirmation === undefined ? null : (
        <div className={styles.kvRow}>
          <span className={styles.kvLabel}>{t('tool.request.confirmation')}</span>
          <code className={styles.hash}>{confirmation}</code>
        </div>
      )}
      <div className={styles.note}>{t('tool.request.confirmHint')}</div>
    </>
  )
}

function ResponseBody(props: { meta: ActionMeta; t: AtlassianT }): ReactNode {
  const { meta, t } = props
  const status = meta.httpStatus
  return (
    <div className={styles.surface}>
      <div className={styles.stack}>
        <div className={styles.responseHead}>
          {status === undefined ? null : (
            <Tag tone={status >= 200 && status < 300 ? 'success' : 'neutral'}>HTTP {status}</Tag>
          )}
          {meta.contentType === undefined ? null : (
            <span className={styles.itemMeta}>{meta.contentType}</span>
          )}
          {meta.responseTruncated ? <Tag tone="warning">{t('tool.search.truncated')}</Tag> : null}
        </div>
        {meta.response !== undefined ? (
          <pre className={styles.code}>{JSON.stringify(meta.response, null, 2) ?? ''}</pre>
        ) : (
          <pre className={styles.code}>{meta.responseText ?? t('tool.request.emptyResponse')}</pre>
        )}
        {meta.responseTruncated ? <div className={styles.note}>{t('tool.request.truncatedHint')}</div> : null}
      </div>
    </div>
  )
}

function SnapshotView(props: { snapshot: IssueSnapshot; t: AtlassianT }): ReactNode {
  const { snapshot, t } = props
  const rows: [string, string | undefined][] = [
    [t('tool.field.status'), snapshot.status],
    [t('tool.field.resolution'), snapshot.resolution],
    [
      t('tool.field.fixVersions'),
      snapshot.fixVersions.length === 0 ? undefined : snapshot.fixVersions.join(', '),
    ],
    [t('tool.field.assignee'), snapshot.assignee],
    [t('tool.field.reporter'), snapshot.reporter],
    [t('tool.field.updated'), snapshot.updated],
  ]
  const present = rows.filter((row): row is [string, string] => row[1] !== undefined && row[1] !== '')
  return (
    <div className={styles.snapshot}>
      <div className={styles.blockLabel}>{t('tool.snapshot.title')}</div>
      <div className={styles.snapshotHead}>
        <a className={styles.itemLink} href={snapshot.url} target="_blank" rel="noopener noreferrer">
          {snapshot.key}
        </a>
        <span className={styles.itemMeta}>{snapshot.summary}</span>
      </div>
      {present.length === 0 ? null : (
        <dl className={styles.fields}>
          {present.map(([label, value]) => (
            <div key={label} className={styles.fieldRow}>
              <dt className={styles.fieldLabel}>{label}</dt>
              <dd className={styles.fieldValue}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

function VerificationNotice(props: { error: string; t: AtlassianT }): ReactNode {
  return (
    <div className={styles.warningBox}>
      <div className={styles.warningTitle}>{props.t('tool.verify.failed')}</div>
      <div className={styles.warningText}>{props.error}</div>
      <div className={styles.note}>{props.t('tool.verify.hint')}</div>
    </div>
  )
}

function ActionBody(props: { meta: ActionMeta; t: AtlassianT }): ReactNode {
  const { meta, t } = props
  if (meta.state === 'dryRun') {
    return (
      <div className={styles.surface}>
        <div className={styles.stack}>
          {meta.commentBody === undefined ? null : (
            <div className={styles.block}>
              <div className={styles.blockLabel}>{t('tool.comment.body')}</div>
              <pre className={styles.rawText}>{meta.commentBody}</pre>
            </div>
          )}
          {meta.request === undefined ? null : (
            <DryRunBody request={meta.request} confirmation={meta.confirmation} t={t} />
          )}
        </div>
      </div>
    )
  }
  if (meta.action === 'jira-request' || meta.action === 'confluence-request') {
    return <ResponseBody meta={meta} t={t} />
  }
  return (
    <div className={styles.surface}>
      <div className={styles.stack}>
        {meta.action === 'jira-add-comment' && meta.comment !== undefined ? (
          <div className={styles.infoLine}>
            {[t('tool.comment.created', { id: meta.comment.id }), meta.comment.author, meta.comment.created]
              .filter((item): item is string => item !== undefined && item !== '')
              .join(' · ')}
          </div>
        ) : null}
        {meta.action === 'jira-transition-issue' && meta.transition !== undefined ? (
          <div className={styles.infoLine}>
            {t('tool.transition.done', { name: meta.transition.name, id: meta.transition.id })}
          </div>
        ) : null}
        {meta.action === 'jira-update-issue' && meta.fieldNames.length > 0 ? (
          <div className={styles.infoLine}>
            {t('tool.update.fields', { fields: meta.fieldNames.join(', ') })}
          </div>
        ) : null}
        {meta.issue === undefined ? null : <SnapshotView snapshot={meta.issue} t={t} />}
        {meta.verificationError === undefined ? null : (
          <VerificationNotice error={meta.verificationError} t={t} />
        )}
      </div>
    </div>
  )
}

function ActionCard(props: ToolCardProps & { action: ActionName }): ReactNode {
  const { action, ...view } = props
  const chrome = actionChrome(view.t, action)
  if (view.phase !== 'result') {
    return (
      <PendingCard
        view={props}
        icon={chrome.icon}
        title={chrome.title}
        summary={pendingActionSummary(view, action)}
      />
    )
  }
  const meta = asActionMeta(view.block.meta, action)
  if (view.block.isError || meta === null) {
    return fallbackRow(props, chrome.icon, chrome.title, pendingActionSummary(view, action))
  }
  const isRequest = action === 'jira-request' || action === 'confluence-request'
  const title = isRequest || meta.key === undefined ? chrome.title : `${chrome.title} · ${meta.key}`
  const summary =
    isRequest && meta.request !== undefined
      ? clip(`${meta.request.method} ${meta.request.path}`, 80)
      : action === 'jira-transition-issue' && meta.transition !== undefined
        ? `→ ${meta.transition.name}`
        : action === 'jira-update-issue' && meta.fieldNames.length > 0
          ? meta.fieldNames.join(', ')
          : undefined
  const suffix = actionSuffix(meta, view.t)
  return (
    <CardShell
      view={props}
      icon={chrome.icon}
      title={title}
      summary={summary}
      suffix={suffix}
      link={isRequest ? undefined : meta.issue?.url}
      expandable
    >
      <ActionBody meta={meta} t={view.t} />
    </CardShell>
  )
}

export function JiraRequestCard(props: ToolCardProps): ReactNode {
  return <ActionCard {...props} action="jira-request" />
}

export function ConfRequestCard(props: ToolCardProps): ReactNode {
  return <ActionCard {...props} action="confluence-request" />
}

export function JiraAddCommentCard(props: ToolCardProps): ReactNode {
  return <ActionCard {...props} action="jira-add-comment" />
}

export function JiraTransitionIssueCard(props: ToolCardProps): ReactNode {
  return <ActionCard {...props} action="jira-transition-issue" />
}

export function JiraUpdateIssueCard(props: ToolCardProps): ReactNode {
  return <ActionCard {...props} action="jira-update-issue" />
}
