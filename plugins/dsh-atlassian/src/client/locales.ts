import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * 本插件的词典命名空间：经 `ctx.locale.register` 注册、`ctx.locale.bind` 取词，
 * 语言选择与回退由宿主 locale 服务统一裁决，插件不自建语言状态。
 */
export const NS = 'dsh-atlassian'

export type AtlassianT = TranslateNS<typeof NS>

/** zh 是键集的事实源；en 逐键补全，缺失键在编译期报错。 */
export const zh = {
  'action.new': '新建站点',
  'action.refresh': '刷新',
  'action.edit': '编辑',
  'action.test': '测试连接',
  'action.testing': '测试中…',
  'action.saving': '保存中…',

  'list.loading': '正在读取站点列表…',
  'list.empty': '还没有站点。点「新建站点」添加 Jira / Confluence 所在的 Atlassian 站点。',
  'problems.title': '以下配置行无效，已忽略（可在 cordis.patch.yml 修正）：',

  'tool.jira.hits': 'Jira 命中 {count} 条',
  'tool.jira.shown': 'Jira 返回 {count} 条（总数未知）',
  'tool.conf.hits': 'Confluence 命中 {count} 条',
  'tool.conf.shown': 'Confluence 返回 {count} 条（总数未知）',
  'tool.search.truncated': '已截断',
  'tool.search.truncatedHint': '结果未完全返回：可收窄查询条件或增大 limit 后重查。',
  'tool.search.empty': '没有命中结果',

  'tool.title.jiraSearch': '检索 Jira',
  'tool.title.confSearch': '检索知识库',
  'tool.title.getIssue': '读取工单',
  'tool.title.getAttachment': '下载附件',
  'tool.title.getPage': '读取页面',
  'tool.title.getTransitions': '可用流转',
  'tool.title.getVersions': '项目版本',
  'tool.title.jiraRequest': 'Jira REST',
  'tool.title.confRequest': 'Confluence REST',
  'tool.title.addComment': '添加评论',
  'tool.title.transitionIssue': '流转工单',
  'tool.title.updateIssue': '更新工单',
  'tool.openLink': '打开原链接',
  'tool.openFile': '打开文件',
  'tool.failed': '失败',
  'tool.inspect': '查看调用',
  'tool.list.empty': '暂无内容',

  'tool.field.status': '状态',
  'tool.field.resolution': '解决结果',
  'tool.field.fixVersions': '修复版本',
  'tool.field.assignee': '负责人',
  'tool.field.reporter': '报告人',
  'tool.field.updated': '更新时间',
  'tool.field.type': '类型',
  'tool.field.space': '空间',
  'tool.updatedAt': '更新于 {date}',

  'tool.state.preview': '预览',
  'tool.state.unverified': '已执行 · 未核对',
  'tool.snapshot.title': '工单快照',
  'tool.verify.failed': '写后核对失败',
  'tool.verify.hint': '写操作本身已成功，不要盲目重试；请用 jira_get_issue 重新核对。',

  'tool.transitions.hint': '屏幕字段只作提示：列表为空也不代表不能带 fields，最终由 Jira 裁决。',
  'tool.transitions.count': '{count} 项',
  'tool.transitions.fields': '{count} 个屏幕字段',
  'tool.transitions.required': '必填',
  'tool.versions.count': '{count} 个版本',
  'tool.versions.released': '已发布',
  'tool.versions.unreleased': '未发布',
  'tool.versions.archived': '已归档',
  'tool.versions.releaseDate': '发布日期 {date}',

  'tool.request.url': 'URL',
  'tool.request.body': '请求体',
  'tool.request.confirmation': '确认摘要',
  'tool.request.confirmHint': '确认后以相同参数重新调用并传 confirm；执行时会弹出宿主审批。',
  'tool.request.noBody': '（无）',
  'tool.request.truncatedHint': '响应已截断，仅显示前 32 KiB。',
  'tool.request.emptyResponse': '（无响应体）',
  'tool.comment.body': '评论正文',
  'tool.comment.created': '评论 #{id} 已创建',
  'tool.transition.done': '已执行流转：{name}（id={id}）',
  'tool.update.fields': '更新字段：{fields}',

  'tool.markdown.copy': '复制',
  'tool.markdown.copied': '已复制',
  'tool.markdown.code': '代码',
  'tool.markdown.wrap': '自动换行',
  'tool.markdown.unwrap': '取消换行',
  'tool.markdown.footnotes': '脚注',

  'site.kindCloud': 'Cloud',
  'site.kindServer': 'Server / DC',
  'site.defaultBadge': '默认',
  'site.writesBadge': '允许写入',
  'site.workspacesBadge': '工作区 ×{count}',
  'site.commentFilterBadge': '评论过滤 ×{count}',
  'site.tokenConfigured': 'token 已配置',
  'site.tokenMissing': 'token 未配置',
  'site.jiraTokenOk': 'Jira token 已配置',
  'site.jiraTokenMissing': 'Jira token 未配置',
  'site.confTokenOk': 'Confluence token 已配置',
  'site.confTokenMissing': 'Confluence token 未配置',
  'site.tokenSource': '来源：{source}',
  'site.tokenBroken': 'token 状态不可知：{reason}',

  'form.titleNew': '新建站点',
  'form.titleEdit': '编辑站点 {name}',
  'form.name': '站点名',
  'form.nameHint': '小写字母、数字、连字符；工具的 site 参数与命令按它寻址',
  'form.kind': '部署类型',
  'form.atlassianUrl': 'Atlassian 地址',
  'form.atlassianUrlHint': 'Cloud：Jira 与 Confluence 同域，如 https://acme.atlassian.net',
  'form.jiraUrl': 'Jira 地址',
  'form.jiraUrlHint': 'Server / DC：Jira 根地址（如 https://jira.example.com）',
  'form.confluenceUrl': 'Confluence 地址',
  'form.confluenceUrlHint': 'Server / DC 必填：Confluence 根地址（与 Jira 分开部署）',
  'form.email': '账号邮箱',
  'form.emailHint': 'Cloud：API token 所属账号的邮箱（Basic 认证用户名，两产品共用）',
  'form.projects': '项目 / 空间键',
  'form.projectsHint':
    '本站点的 Jira 项目键或 Confluence 空间键，逗号分隔（如 ACME, DEV）；调用未指明站点时按工单号 / 查询内容自动匹配到唯一站点',
  'form.workspaces': '关联工作区',
  'form.workspacesHint':
    '本站点关联的工作区目录绝对路径，逗号分隔（如 C:\\code\\acme, /home/me/acme）；当前会话的工作目录命中且唯一时自动选此站点',
  'form.commentFilter': '评论过滤',
  'form.commentFilterHint':
    '读取工单时排除的评论作者，displayName 子串匹配不区分大小写，逗号分隔（如 gitlab, ci-bot）；机器账号刷屏时保住真实用户的最近评论',
  'form.token': 'API token',
  'form.tokenHint': 'Cloud：一份 Atlassian API token 两产品共用；写入宿主凭据库，不回显；留空 = 保持已存值',
  'form.tokenStored': '已保存（不回显）；留空保持不变',
  'form.eraseToken': '清除已存',
  'form.tokenJira': 'Jira Token（PAT）',
  'form.tokenJiraHint': 'Server / DC：Jira 的个人访问令牌；保存后写入宿主凭据库，不回显；留空 = 保持已存值',
  'form.tokenJiraStored': '已保存（不回显）；留空保持不变',
  'form.tokenConfluence': 'Confluence Token（PAT）',
  'form.tokenConfluenceHint':
    'Server / DC：Confluence 的独立个人访问令牌（与 Jira 不通用）；留空 = 保持已存值',
  'form.tokenConfluenceStored': '已保存（不回显）；留空保持不变',
  'form.default': '设为默认站点',
  'form.defaultHint': '多站点时，工作区与项目键都未唯一命中的调用落到默认站点',
  'form.allowWrites': '允许写操作',
  'form.allowWritesHint':
    '默认关闭。开启后模型才能调用评论、流转、改字段与 REST 写请求；每次真实写入还会弹出宿主审批',

  'validate.name': '站点名需匹配 ^[a-z0-9][a-z0-9-]{0,31}$，如 acme',
  'validate.duplicate': '站点名「{name}」已存在',
  'validate.atlassianUrlRequired': 'Cloud 站点需要 Atlassian 地址',
  'validate.atlassianUrl': 'Atlassian 地址必须是 http(s) URL',
  'validate.jiraUrlRequired': 'Server / DC 站点需要 Jira 地址',
  'validate.jiraUrl': 'Jira 地址必须是 http(s) URL',
  'validate.confluenceRequired': 'Server / DC 站点需要单独的 Confluence 地址',
  'validate.confluenceUrl': 'Confluence 地址必须是 http(s) URL',
  'validate.email': 'Cloud 站点需要账号邮箱',
  'validate.projects': '项目键需为 2-10 位大写字母数字（保存时自动转大写）',

  'test.jiraOk': 'Jira 正常',
  'test.jiraFail': 'Jira 失败：{reason}',
  'test.confOk': 'Confluence 正常',
  'test.confFail': 'Confluence 失败：{reason}',

  'delete.title': '删除站点 {name}',
  'delete.bodyCloud':
    '将移除站点配置并清除该站点已保存的凭据（Cloud 两产品共用一份 token；环境变量不受影响）；进行中的调用会立即失败。',
  'delete.bodyServer':
    '将移除站点配置并清除 Jira 与 Confluence 两份凭据（环境变量不受影响）；进行中的调用会立即失败。',

  'notice.saved': '已保存站点 {name}',
  'notice.deleted': '已删除站点 {name}',
  'notice.tokenCleared': '已清除 {name} 的 token 凭据',
} as const

export type AtlassianKey = keyof typeof zh

export const en: { [Key in AtlassianKey]: string } = {
  'action.new': 'New site',
  'action.refresh': 'Refresh',
  'action.edit': 'Edit',
  'action.test': 'Test connection',
  'action.testing': 'Testing…',
  'action.saving': 'Saving…',

  'list.loading': 'Reading sites…',
  'list.empty': 'No sites yet. Click "New site" to add the Atlassian site hosting your Jira / Confluence.',
  'problems.title': 'These config lines are invalid and ignored (fix them in cordis.patch.yml):',

  'tool.jira.hits': '{count} Jira results',
  'tool.jira.shown': '{count} Jira results returned (total unknown)',
  'tool.conf.hits': '{count} Confluence results',
  'tool.conf.shown': '{count} Confluence results returned (total unknown)',
  'tool.search.truncated': 'truncated',
  'tool.search.truncatedHint': 'Results were truncated: narrow the query or raise limit and search again.',
  'tool.search.empty': 'No matches',

  'tool.title.jiraSearch': 'Search Jira',
  'tool.title.confSearch': 'Search knowledge base',
  'tool.title.getIssue': 'Read issue',
  'tool.title.getAttachment': 'Download attachment',
  'tool.title.getPage': 'Read page',
  'tool.title.getTransitions': 'Available transitions',
  'tool.title.getVersions': 'Project versions',
  'tool.title.jiraRequest': 'Jira REST',
  'tool.title.confRequest': 'Confluence REST',
  'tool.title.addComment': 'Add comment',
  'tool.title.transitionIssue': 'Transition issue',
  'tool.title.updateIssue': 'Update issue',
  'tool.openLink': 'Open original link',
  'tool.openFile': 'Open file',
  'tool.failed': 'Failed',
  'tool.inspect': 'Inspect call',
  'tool.list.empty': 'Nothing to show',

  'tool.field.status': 'Status',
  'tool.field.resolution': 'Resolution',
  'tool.field.fixVersions': 'Fix versions',
  'tool.field.assignee': 'Assignee',
  'tool.field.reporter': 'Reporter',
  'tool.field.updated': 'Updated',
  'tool.field.type': 'Type',
  'tool.field.space': 'Space',
  'tool.updatedAt': 'Updated {date}',

  'tool.state.preview': 'Preview',
  'tool.state.unverified': 'Executed · unverified',
  'tool.snapshot.title': 'Issue snapshot',
  'tool.verify.failed': 'Post-write verification failed',
  'tool.verify.hint': 'The write itself succeeded; do not retry blindly. Re-check with jira_get_issue.',

  'tool.transitions.hint':
    'Screen fields are hints only: an empty list does not forbid fields; Jira decides.',
  'tool.transitions.count': '{count} items',
  'tool.transitions.fields': '{count} screen fields',
  'tool.transitions.required': 'Required',
  'tool.versions.count': '{count} versions',
  'tool.versions.released': 'Released',
  'tool.versions.unreleased': 'Unreleased',
  'tool.versions.archived': 'Archived',
  'tool.versions.releaseDate': 'Release date {date}',

  'tool.request.url': 'URL',
  'tool.request.body': 'Request body',
  'tool.request.confirmation': 'Confirmation',
  'tool.request.confirmHint':
    'Re-call with the same arguments plus confirm to execute; the host asks for approval.',
  'tool.request.noBody': '(none)',
  'tool.request.truncatedHint': 'Response truncated to the first 32 KiB.',
  'tool.request.emptyResponse': '(no response body)',
  'tool.comment.body': 'Comment body',
  'tool.comment.created': 'Comment #{id} created',
  'tool.transition.done': 'Transition executed: {name} (id={id})',
  'tool.update.fields': 'Updated fields: {fields}',

  'tool.markdown.copy': 'Copy',
  'tool.markdown.copied': 'Copied',
  'tool.markdown.code': 'Code',
  'tool.markdown.wrap': 'Wrap lines',
  'tool.markdown.unwrap': 'No wrap',
  'tool.markdown.footnotes': 'Footnotes',

  'site.kindCloud': 'Cloud',
  'site.kindServer': 'Server / DC',
  'site.defaultBadge': 'Default',
  'site.writesBadge': 'Writes enabled',
  'site.workspacesBadge': '{count} workspace(s)',
  'site.commentFilterBadge': '{count} filter(s)',
  'site.tokenConfigured': 'token configured',
  'site.tokenMissing': 'token missing',
  'site.jiraTokenOk': 'Jira token configured',
  'site.jiraTokenMissing': 'Jira token missing',
  'site.confTokenOk': 'Confluence token configured',
  'site.confTokenMissing': 'Confluence token missing',
  'site.tokenSource': 'source: {source}',
  'site.tokenBroken': 'token state unknown: {reason}',

  'form.titleNew': 'New site',
  'form.titleEdit': 'Edit site {name}',
  'form.name': 'Site name',
  'form.nameHint': 'Lowercase letters, digits, hyphens; tools address it via the site argument',
  'form.kind': 'Deployment',
  'form.atlassianUrl': 'Atlassian URL',
  'form.atlassianUrlHint': 'Cloud: Jira and Confluence share the domain, e.g. https://acme.atlassian.net',
  'form.jiraUrl': 'Jira URL',
  'form.jiraUrlHint': 'Server / DC: the Jira root address (e.g. https://jira.example.com)',
  'form.confluenceUrl': 'Confluence URL',
  'form.confluenceUrlHint':
    'Required for Server / DC: the Confluence root address (deployed separately from Jira)',
  'form.email': 'Account email',
  'form.emailHint':
    'Cloud: email of the account owning the API token (Basic-auth username, shared by both products)',
  'form.projects': 'Project / space keys',
  'form.projectsHint':
    'Jira project keys or Confluence space keys of this site, comma-separated (e.g. ACME, DEV); calls without a site auto-match when exactly one site declares a mentioned key',
  'form.workspaces': 'Linked workspaces',
  'form.workspacesHint':
    'Absolute workspace directories linked to this site, comma-separated (e.g. C:\\code\\acme, /home/me/acme); the site is auto-selected when the current session directory matches it uniquely',
  'form.commentFilter': 'Comment filter',
  'form.commentFilterHint':
    'Comment authors to exclude when reading issues; displayName substring match, case-insensitive, comma-separated (e.g. gitlab, ci-bot); keeps recent comments from real users visible when bots flood issues',
  'form.token': 'API token',
  'form.tokenHint':
    'Cloud: one Atlassian API token serves both products; stored in the host credential store on save, never echoed; leave empty to keep',
  'form.tokenStored': 'Stored (not echoed); leave empty to keep',
  'form.eraseToken': 'Clear stored',
  'form.tokenJira': 'Jira token (PAT)',
  'form.tokenJiraHint':
    'Server / DC: the Jira personal access token; stored in the host credential store on save, never echoed; leave empty to keep',
  'form.tokenJiraStored': 'Stored (not echoed); leave empty to keep',
  'form.tokenConfluence': 'Confluence token (PAT)',
  'form.tokenConfluenceHint':
    'Server / DC: the separate Confluence personal access token (not valid for Jira); leave empty to keep',
  'form.tokenConfluenceStored': 'Stored (not echoed); leave empty to keep',
  'form.default': 'Set as default site',
  'form.defaultHint': 'Calls matching no workspace and no project key land here in multi-site setups',
  'form.allowWrites': 'Allow writes',
  'form.allowWritesHint':
    'Off by default. Enables comments, transitions, field updates and REST writes for this site; every real write also requires host approval',

  'validate.name': 'Site name must match ^[a-z0-9][a-z0-9-]{0,31}$, e.g. acme',
  'validate.duplicate': 'Site name "{name}" already exists',
  'validate.atlassianUrlRequired': 'Cloud sites need an Atlassian URL',
  'validate.atlassianUrl': 'Atlassian URL must be an http(s) URL',
  'validate.jiraUrlRequired': 'Server / DC sites need a Jira URL',
  'validate.jiraUrl': 'Jira URL must be an http(s) URL',
  'validate.confluenceRequired': 'Server / DC sites need a separate Confluence URL',
  'validate.confluenceUrl': 'Confluence URL must be an http(s) URL',
  'validate.email': 'Cloud sites need an account email',
  'validate.projects': 'Keys must be 2-10 uppercase letters/digits (uppercased on save)',

  'test.jiraOk': 'Jira OK',
  'test.jiraFail': 'Jira failed: {reason}',
  'test.confOk': 'Confluence OK',
  'test.confFail': 'Confluence failed: {reason}',

  'delete.title': 'Delete site {name}',
  'delete.bodyCloud':
    "Removes the site configuration and clears the site's stored credential (Cloud shares one token across both products; environment variables unaffected); in-flight calls fail immediately.",
  'delete.bodyServer':
    'Removes the site configuration and clears both stored credentials, Jira and Confluence (environment variables unaffected); in-flight calls fail immediately.',

  'notice.saved': 'Site {name} saved',
  'notice.deleted': 'Site {name} deleted',
  'notice.tokenCleared': 'Token credential cleared for {name}',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-atlassian': AtlassianKey
  }
}
