import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { zh } from '../../src/client/locales'
import {
  ConfPageCard,
  ConfRequestCard,
  ConfSearchCard,
  JiraAddCommentCard,
  JiraAttachmentCard,
  JiraIssueCard,
  JiraRequestCard,
  JiraSearchCard,
  JiraTransitionIssueCard,
  JiraTransitionsCard,
  JiraUpdateIssueCard,
  JiraVersionsCard,
} from '../../src/client/tool-cards'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const Icon = (): null => null
  return {
    DisclosureRow: (props: {
      title: string
      open: boolean
      expandable: boolean
      running?: boolean
      collapsedContent?: ReactNode
      headerAccessory?: ReactNode
      children?: ReactNode
    }) => (
      <div
        data-disclosure
        data-open={props.open ? 'true' : 'false'}
        data-expandable={props.expandable ? 'true' : 'false'}
        data-running={props.running === true ? 'true' : 'false'}
      >
        <span data-title>{props.title}</span>
        {props.collapsedContent}
        {props.headerAccessory}
        {props.open ? props.children : null}
      </div>
    ),
    InspectButton: (props: { label: string }) => <button data-inspect>{props.label}</button>,
    MarkdownText: (props: { text: string }) => <div data-markdown>{props.text}</div>,
    Tag: (props: { tone?: string; children?: ReactNode }) => (
      <span data-tag={props.tone}>{props.children}</span>
    ),
    IconApiOutlineRegular: Icon,
    IconBranchOutlineRegular: Icon,
    IconBrowseOutlineRegular: Icon,
    IconDeliverDocRegular: Icon,
    IconEditOutlineRegular: Icon,
    IconLayersOutlineRegular: Icon,
    IconListPenOutlineRegular: Icon,
    IconPaperclipOutlineRegular: Icon,
    IconRightUpOutlineRegular: Icon,
    IconSearchOutlineRegular: Icon,
  }
})

type Translate = (key: string, params?: Record<string, unknown>) => string

const t: Translate = (key, params) => {
  let text: string = (zh as Record<string, string>)[key] ?? key
  if (params !== undefined) {
    for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}

function view(
  args: Record<string, unknown>,
  meta: unknown,
  text: string,
  extra: { isError?: boolean; expanded?: boolean } = {},
): Record<string, unknown> {
  return {
    phase: 'result',
    block: {
      kind: 'tool-result',
      content: text === '' ? [] : [{ type: 'text', text }],
      isError: extra.isError === true,
      meta,
      args: { text: (key: string) => args[key] as string | undefined },
    },
    useDisclosure: () => ({ expanded: extra.expanded !== false, toggle: () => {} }),
    openFile: () => {},
    inspect: () => {},
    t,
  }
}

function pending(args: Record<string, unknown>): Record<string, unknown> {
  return {
    phase: 'preparing',
    block: { phase: 'preparing', args: { text: (key: string) => args[key] } },
    useDisclosure: () => ({ expanded: false, toggle: () => {} }),
    openFile: () => {},
    inspect: () => {},
    t,
  }
}

function render(component: (props: never) => ReactNode, props: Record<string, unknown>): string {
  const Card = component as unknown as (input: Record<string, unknown>) => ReactNode
  return renderToStaticMarkup(<Card {...props} />)
}

describe('tool-cards 原生行与展开视图', () => {
  it('检索卡：收起只显示查询与命中数，展开才逐条列结果', () => {
    const meta = {
      kind: 'jira-search',
      jql: 'project = P',
      total: 2,
      truncated: true,
      issues: [
        { key: 'P-1', summary: '第一单', status: 'Open', assignee: '张三', url: 'https://x/browse/P-1' },
        { key: 'P-2', summary: '第二单', url: 'https://x/browse/P-2' },
      ],
    }
    const collapsed = render(JiraSearchCard, view({}, meta, '模型原文', { expanded: false }))
    expect(collapsed).toContain('检索 Jira')
    expect(collapsed).toContain('project = P')
    expect(collapsed).toContain('Jira 命中 2 条')
    expect(collapsed).toContain('已截断')
    expect(collapsed).not.toContain('第一单')
    expect(collapsed).toContain('data-running="false"')

    const expanded = render(JiraSearchCard, view({}, meta, '模型原文'))
    expect(expanded).toContain('第一单')
    expect(expanded).toContain('负责人: 张三')
    expect(expanded).toContain('https://x/browse/P-2')
    expect(expanded).toContain('结果未完全返回')
    expect(expanded).toContain('查看调用')
  })

  it('实体卡：工单/页面标题、状态尾注、外链与 Markdown 展开', () => {
    const issue = render(
      JiraIssueCard,
      view(
        {},
        {
          kind: 'jira-issue',
          key: 'P-9',
          summary: '简述',
          status: 'In Progress',
          url: 'https://x/browse/P-9',
        },
        '## 描述\n正文',
      ),
    )
    expect(issue).toContain('P-9 · 简述')
    expect(issue).toContain('In Progress')
    expect(issue).toContain('href="https://x/browse/P-9"')
    expect(issue).toContain('## 描述')

    const page = render(
      ConfPageCard,
      view(
        {},
        {
          kind: 'confluence-page',
          id: '7',
          title: '开发环境',
          space: 'SmartDDI-NG',
          url: 'https://confluence.yamu.com/pages/7',
        },
        '# 标题\n正文',
      ),
    )
    expect(page).toContain('开发环境')
    expect(page).toContain('SmartDDI-NG')
    expect(page).toContain('href="https://confluence.yamu.com/pages/7"')
    expect(page).toContain('# 标题')
  })

  it('附件卡：文件名 + 站点，展开给出本地路径与大小/MIME', () => {
    const html = render(
      JiraAttachmentCard,
      view(
        {},
        {
          kind: 'jira-attachment',
          id: '100',
          filename: '截图.png',
          site: 'acme',
          path: '/cache/100-截图.png',
          size: 2048,
          mimeType: 'image/png',
        },
        '已下载',
      ),
    )
    expect(html).toContain('截图.png')
    expect(html).toContain('acme')
    expect(html).toContain('/cache/100-截图.png')
    expect(html).toContain('2 KB')
    expect(html).toContain('image/png')
  })

  it('列表卡：流转与版本的结构化展开', () => {
    const transitions = render(
      JiraTransitionsCard,
      view(
        {},
        {
          kind: 'jira-transitions',
          key: 'P-1',
          url: 'https://x/browse/P-1',
          transitions: [
            {
              id: '5',
              name: '解决问题',
              to: { id: '6', name: '已处理' },
              hasFieldScreen: true,
              screenFields: [{ id: 'resolution', name: '解决结果', required: true }],
            },
          ],
        },
        '原文',
      ),
    )
    expect(transitions).toContain('可用流转 · P-1')
    expect(transitions).toContain('1 项')
    expect(transitions).toContain('#5')
    expect(transitions).toContain('解决问题')
    expect(transitions).toContain('已处理')
    expect(transitions).toContain('1 个屏幕字段')
    expect(transitions).toContain('解决结果')
    expect(transitions).toContain('最终由 Jira 裁决')

    const versions = render(
      JiraVersionsCard,
      view(
        {},
        {
          kind: 'jira-versions',
          project: 'P',
          versions: [
            { id: '12', name: '3.6.10-RC7', released: false },
            { id: '13', name: '3.6.9', released: true, releaseDate: '2026-01-01', archived: true },
          ],
        },
        '原文',
      ),
    )
    expect(versions).toContain('项目版本 · P')
    expect(versions).toContain('2 个版本')
    expect(versions).toContain('3.6.10-RC7')
    expect(versions).toContain('未发布')
    expect(versions).toContain('已发布')
    expect(versions).toContain('已归档')
    expect(versions).toContain('发布日期 2026-01-01')
  })

  it('写回执 / REST 卡：预览、响应与核对失败各有结构化展开', () => {
    const dryRun = render(
      JiraRequestCard,
      view(
        {},
        {
          kind: 'atlassian-action',
          action: 'jira-request',
          state: 'dryRun',
          request: {
            method: 'POST',
            path: '/rest/api/3/x',
            url: 'https://acme.atlassian.net/rest/api/3/x',
            body: { a: 1 },
          },
          confirmation: 'abc123',
        },
        '原文',
      ),
    )
    expect(dryRun).toContain('Jira REST')
    expect(dryRun).toContain('POST /rest/api/3/x')
    expect(dryRun).toContain('预览')
    expect(dryRun).toContain('https://acme.atlassian.net/rest/api/3/x')
    expect(dryRun).toContain('&quot;a&quot;: 1')
    expect(dryRun).toContain('abc123')
    expect(dryRun).toContain('确认后以相同参数重新调用并传 confirm')

    const response = render(
      ConfRequestCard,
      view(
        {},
        {
          kind: 'atlassian-action',
          action: 'confluence-request',
          state: 'done',
          request: { method: 'GET', path: '/rest/api/content/7', url: 'https://x/wiki/rest/api/content/7' },
          httpStatus: 200,
          contentType: 'application/json',
          response: { ok: true },
          responseTruncated: false,
        },
        '原文',
      ),
    )
    expect(response).toContain('Confluence REST')
    expect(response).toContain('GET /rest/api/content/7')
    expect(response).toContain('HTTP 200')
    expect(response).toContain('&quot;ok&quot;: true')

    const transition = render(
      JiraTransitionIssueCard,
      view(
        {},
        {
          kind: 'atlassian-action',
          action: 'jira-transition-issue',
          state: 'done',
          key: 'P-1',
          transition: { id: '5', name: '解决问题' },
          issue: {
            key: 'P-1',
            summary: '摘要',
            status: '已处理',
            fixVersions: ['3.6.10-RC7'],
            url: 'https://x/browse/P-1',
          },
          verificationError: 'HTTP 403',
        },
        '原文',
      ),
    )
    expect(transition).toContain('流转工单 · P-1')
    expect(transition).toContain('→ 解决问题')
    expect(transition).toContain('已处理')
    expect(transition).toContain('已执行 · 未核对')
    expect(transition).toContain('工单快照')
    expect(transition).toContain('3.6.10-RC7')
    expect(transition).toContain('写后核对失败')
    expect(transition).toContain('HTTP 403')

    const comment = render(
      JiraAddCommentCard,
      view(
        { key: 'P-1', body: '**粗体**' },
        {
          kind: 'atlassian-action',
          action: 'jira-add-comment',
          state: 'dryRun',
          key: 'P-1',
          request: {
            method: 'POST',
            path: '/rest/api/3/issue/P-1/comment',
            url: 'https://acme.atlassian.net/rest/api/3/issue/P-1/comment',
            body: { body: { type: 'doc' } },
          },
          confirmation: 'abc',
          commentBody: '**粗体**',
        },
        '原文',
      ),
    )
    expect(comment).toContain('添加评论 · P-1')
    expect(comment).toContain('评论正文')
    expect(comment).toContain('**粗体**')
    expect(comment).toContain('确认摘要')

    const update = render(
      JiraUpdateIssueCard,
      view(
        { key: 'P-1', fields: { resolution: '已解决', labels: ['a'] } },
        {
          kind: 'atlassian-action',
          action: 'jira-update-issue',
          state: 'done',
          key: 'P-1',
          fieldNames: ['resolution', 'labels'],
          issue: {
            key: 'P-1',
            summary: '摘要',
            status: '已处理',
            fixVersions: [],
            url: 'https://x/browse/P-1',
          },
        },
        '原文',
      ),
    )
    expect(update).toContain('更新工单 · P-1')
    expect(update).toContain('resolution, labels')
    expect(update).toContain('更新字段：resolution, labels')
  })

  it('进行中走 shimmer 摘要；失败态红点 + 错误首行；旧 meta 回落原文', () => {
    const running = render(JiraIssueCard, pending({ key: 'P-1' }))
    expect(running).toContain('data-running="true"')
    expect(running).toContain('data-expandable="false"')
    expect(running).toContain('读取工单')
    expect(running).toContain('P-1')

    const failed = render(
      JiraIssueCard,
      view({ key: 'P-1' }, undefined, 'HTTP 401：凭据无效\n详细堆栈', { isError: true }),
    )
    expect(failed).toContain('HTTP 401：凭据无效')
    expect(failed).toContain('详细堆栈')
    expect(failed).toContain('data-inspect="true"')

    const legacy = render(JiraSearchCard, view({ jql: 'x' }, { kind: 'jira-search' }, '原文内容'))
    expect(legacy).toContain('检索 Jira')
    expect(legacy).toContain('原文内容')
    expect(legacy).not.toContain('Jira 命中')
  })
})
