import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReposBody } from '../../src/client/ReposBody'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { ConfigSection } from '../../src/client/ConfigSection'
import { DEFAULT_FILE_LAYOUT, getFileLayout, setFileLayout } from '../../src/client/fileLayout'
import { DEFAULT_GRAPH_SETTINGS, getGraphSettings, setGraphSettings } from '../../src/client/graphSettings'
import { DEFAULT_HOVER_DELAY_MS, getHoverDelay, setHoverDelay } from '../../src/client/hoverDelay'
import { ROW_HEIGHT } from '../../src/client/graph'
import { DEFAULT_PLACEMENT, getPlacement, setPlacement } from '../../src/client/placement'
import { notices } from '../../src/client/notices'
import { gitDiffAddress, parseGitDiffAddress } from '../../src/client/diffAddress'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import {
  ACTION_PATH,
  FILES_PATH,
  LOG_PATH,
  REPOS_PATH,
  STATUS_PATH,
  SYNC_PATH,
  type GitCommitFiles,
  type GitCommitInfo,
  type GitLog,
  type GitRepoScan,
  type GitWorkingTree,
} from '../../src/shared'
import { makeT } from '../i18n'

const clipboard = vi.hoisted(() => ({ write: vi.fn(async (_text: string) => true) }))
const sidebar = vi.hoisted(() => ({ openResource: vi.fn() }))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: (props: ComponentProps<typeof import('@deepseek-ai/dsh-client-ui-primitives/client').Button>) => (
    <button {...props} />
  ),
  IconChevronDownOutlineRegular: () => null,
  IconChevronRightOutlineRegular: () => null,
  IconBranchOutlineRegular: () => null,
  IconSearchOutlineRegular: () => null,
  IconCopyOutlineRegular: () => null,
  IconCheckOutlineRegular: () => null,
  IconFilesDiffOutlineRegular: () => null,
  IconInspectOutlineRegular: () => null,
  IconPlusOutlineRegular: () => null,
  IconTrashOutlineRegular: () => null,
  Checkbox: ({
    checked,
    onChange,
    label,
    disabled = false,
  }: {
    checked: boolean
    onChange: (next: boolean) => void
    label: string
    disabled?: boolean
  }) => (
    <label>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  ),
  // MenuSelect 与右键菜单共用的 Menu 桩：锚点包在 className 可指定的根 span 里，open 时在锚点旁渲染行按钮，
  // 分隔线与分组标题按官方装饰条目渲染——与共享组件契约一致。
  Menu: ({
    open,
    anchor,
    className,
    items,
    onSelect,
  }: {
    open: boolean
    anchor?: ReactNode
    className?: string
    items?: readonly (
      | { id: string; label: ReactNode; disabled?: boolean; danger?: boolean }
      | { type: 'separator'; id: string }
      | { type: 'label'; id: string; text: string }
    )[]
    onSelect?: (id: string) => void
  }) => (
    <span data-root="" className={className}>
      {anchor}
      {open ? (
        <div data-menu="">
          {items?.map((item) =>
            'type' in item ? (
              item.type === 'separator' ? (
                <div key={item.id} data-separator="" />
              ) : (
                <div key={item.id} data-label={item.text} />
              )
            ) : (
              <button
                key={item.id}
                data-item={item.id}
                disabled={item.disabled}
                data-danger={item.danger ? '' : undefined}
                onClick={() => onSelect?.(item.id)}
              >
                {item.label}
              </button>
            ),
          )}
        </div>
      ) : null}
    </span>
  ),
  // 官方 Modal 的桩：打开时渲染标题 / 说明 / 正文 / 页脚按钮组。
  Modal: ({
    open,
    title,
    description,
    footer,
    children,
  }: {
    open: boolean
    title: ReactNode
    description?: ReactNode
    footer?: ReactNode
    children?: ReactNode
  }) =>
    open ? (
      <div data-modal="" role="dialog">
        <p data-modal-title="">{title}</p>
        {description !== undefined && <p data-modal-description="">{description}</p>}
        {children}
        <div data-modal-footer="">{footer}</div>
      </div>
    ) : null,
  // 官方 Tooltip 的桩：把文案挂在 data-tooltip 上，不改变子元素文本。
  Tooltip: ({ label, children }: { label: string | (() => string); children: ReactNode }) => (
    <span data-tooltip={typeof label === 'function' ? label() : label}>{children}</span>
  ),
  FileTypeIcon: () => null,
  Input: ({ icon, ...rest }: { icon?: ReactNode } & Omit<ComponentProps<'input'>, 'icon'>) => (
    <span>
      {icon}
      <input {...rest} />
    </span>
  ),
  Switch: ({
    checked,
    onChange,
    label,
    disabled = false,
    title,
    describedBy,
  }: {
    checked: boolean
    onChange: (next: boolean) => void
    label: string
    disabled?: boolean
    title?: string | undefined
    describedBy?: string | undefined
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      title={title}
      aria-describedby={describedBy}
      onClick={() => {
        onChange(!checked)
      }}
    />
  ),
  // SettingsValueField 的桩：真实产物外置依赖过多无法整体加载，这里按官方 DOM
  // 契约镜像其结构——覆盖徽标 + 恢复默认同现、aria-invalid、说明与错误单槽互斥。
  SettingsValueField: (
    props: ComponentProps<typeof import('@deepseek-ai/dsh-client-ui-primitives/client').SettingsValueField>,
  ) => (
    <div>
      <div>
        <label htmlFor={props.id}>{props.label}</label>
        {props.overridden ? (
          <span>
            <span>{props.overriddenLabel}</span>
            <button type="button" disabled={props.disabled} onClick={props.onReset}>
              {props.resetLabel}
            </button>
          </span>
        ) : null}
      </div>
      <input
        id={props.id}
        value={props.text}
        disabled={props.disabled}
        {...(props.invalid ? { 'aria-invalid': true } : {})}
        onChange={(event) => props.onEdit(event.target.value)}
      />
      {props.invalid ? <p>{props.invalidLabel}</p> : props.hint !== undefined ? <p>{props.hint}</p> : null}
    </div>
  ),
  writeClipboard: clipboard.write,
  useClipboardCopy: (text: string) => ({ copied: false, onCopy: () => clipboard.write(text) }),
}))

const t = makeT()
const formatTime = (timestampMs: number): string => `T${timestampMs}`
const formatRelative = (timestampMs: number): string => `R${timestampMs}`

function fixedSource<T>(snapshot: T): { getSnapshot: () => T; subscribe: () => () => void } {
  return { getSnapshot: () => snapshot, subscribe: () => () => {} }
}

/** 测试用工作区服务：给出会话归属与一个默认环境时，其资源目录参与扫描范围。 */
function fakeWorkspaces(resources?: readonly string[]): IWorkspaces {
  const owned = resources !== undefined
  const list = {
    phase: 'ready',
    state: 'idle',
    error: null,
    items: owned
      ? [
          {
            workspaceId: 'project',
            title: 'Project',
            path: resources[0] ?? '/workspace',
            defaultEnvironmentId: 'env',
            sessionIds: ['session'],
            createdAt: '',
            updatedAt: '',
          },
        ]
      : [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
  }
  const environments = owned
    ? [
        {
          environmentId: 'env',
          resources: resources.map((path) => ({ kind: 'dir', path })),
          createdAt: '',
          updatedAt: '',
        },
      ]
    : []
  return {
    list: fixedSource(list),
    environments: fixedSource(environments),
    unavailableDirectories: fixedSource(new Set<string>()),
  } as unknown as IWorkspaces
}

function renderBody(cwd: string | undefined, workspaces: IWorkspaces = fakeWorkspaces()): ReactTestRenderer {
  // 标签体挂载即监听窗口焦点（自动刷新入口）；node 环境没有 window，用 EventTarget 充当
  vi.stubGlobal('window', new EventTarget())
  const sessionsState = { byId: cwd === undefined ? {} : { session: { cwd } } }
  const props = {
    sessionId: 'session',
    useSessions: (selector: (state: typeof sessionsState) => unknown) => selector(sessionsState),
    t,
    formatTime,
    formatRelative,
    openResource: sidebar.openResource,
    workspaces,
  } as unknown as ComponentProps<typeof ReposBody>
  return create(<ReposBody {...props} />)
}

/** 节点下的完整文本（递归拼接字符串子节点）：文件路径由目录前缀、文件名等多个子节点拼成。 */
function textContent(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textContent(child))).join('')
}

function texts(tree: ReactTestRenderer | ReactTestInstance): string[] {
  const root = 'root' in tree ? tree.root : tree
  const found: string[] = []
  for (const node of root.findAll(() => true)) {
    for (const value of node.children) {
      if (typeof value === 'string') found.push(value)
    }
  }
  return found
}

const scanOf = (
  names: readonly string[],
  scanRoot = '/workspace',
  roots: readonly string[] = [scanRoot],
): GitRepoScan => ({
  root: '/workspace',
  roots: [...roots],
  truncated: false,
  repos: names.map((name, index) => ({
    root: `${scanRoot}/${name}`,
    name,
    scanRoot,
    relPath: name,
    kind: 'standard' as const,
    branch: index === 0 ? 'main' : undefined,
    head: index === 0 ? undefined : 'abc1234',
  })),
})

const HEAD_HASH = 'c3' + '0'.repeat(38)

const commit = (hash: string, overrides: Partial<GitCommitInfo> = {}): GitCommitInfo => ({
  hash,
  parents: [],
  authorName: 'Li Lei',
  authorEmail: 'lilei@example.com',
  timestamp: 1_700_000_000,
  subject: 'init',
  body: '',
  branches: [],
  remotes: [],
  tags: [],
  ...overrides,
})

const logOf = (commits: readonly GitCommitInfo[] = defaultCommits(), hasMore = false): GitLog => ({
  commits: [...commits],
  hasMore,
  head: HEAD_HASH,
  refs: { branches: ['main'], remotes: ['origin/main'], tags: ['v1.0.0'] },
})

function defaultCommits(): GitCommitInfo[] {
  return [
    commit(HEAD_HASH, {
      parents: ['c2' + '0'.repeat(38)],
      timestamp: 1_700_000_100,
      subject: 'merge feature',
      body: '合并 feature 分支',
      headBranch: 'main',
      branches: ['main'],
      remotes: ['origin/main'],
    }),
    commit('c2' + '0'.repeat(38), {
      parents: ['c1' + '0'.repeat(38)],
      authorName: 'Han Meimei',
      authorEmail: 'han@example.com',
      subject: 'add feature',
      tags: ['v1.0.0'],
    }),
    commit('c1' + '0'.repeat(38), { timestamp: 1_699_999_900, subject: 'init' }),
  ]
}

function filesOf(): GitCommitFiles {
  return {
    hash: HEAD_HASH,
    files: [
      { path: 'src/new.ts', status: 'added', added: 12, deleted: 0 },
      { path: 'src/gone.ts', status: 'deleted', deleted: 3 },
      { path: 'src/moved.ts', oldPath: 'src/origin.ts', status: 'renamed', added: 1, deleted: 0 },
      { path: 'src/binary.png', status: 'modified' },
    ],
  }
}

type Stub = {
  scan?: GitRepoScan
  log?: GitLog | ((body: Record<string, unknown>) => GitLog | { error: string })
  files?: GitCommitFiles | { error: string }
  sync?: GitCommitFiles | { error: string }
  status?: GitWorkingTree | { error: string }
  action?: (() => { ok: true } | { error: string }) | { ok: true } | { error: string }
}

function stubFetch(results: Stub = {}) {
  return vi.fn(async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    if (path === REPOS_PATH) return Response.json(results.scan ?? scanOf(['alpha', 'beta']))
    if (path === LOG_PATH) {
      const log = typeof results.log === 'function' ? results.log(body) : results.log
      if (log !== undefined && 'error' in log) return Response.json(log, { status: 400 })
      return Response.json(log ?? logOf())
    }
    if (path === FILES_PATH) {
      const files = results.files
      if (files !== undefined && 'error' in files) return Response.json(files, { status: 400 })
      return Response.json(files ?? filesOf())
    }
    if (path === SYNC_PATH) {
      const sync = results.sync
      if (sync !== undefined && 'error' in sync) return Response.json(sync, { status: 500 })
      return Response.json(sync ?? { hash: 'remote1', base: 'base1', files: filesOf().files })
    }
    if (path === STATUS_PATH) {
      const status = results.status
      if (status !== undefined && 'error' in status) return Response.json(status, { status: 500 })
      return Response.json(status ?? { upstream: 'origin/main', ahead: 0, behind: 0, files: [] })
    }
    if (path === ACTION_PATH) {
      const action = typeof results.action === 'function' ? results.action() : results.action
      if (action !== undefined && 'error' in action) return Response.json(action, { status: 500 })
      return Response.json(action ?? { ok: true })
    }
    throw new Error(`unexpected ${path}`)
  })
}

const bodies = (fetchMock: ReturnType<typeof vi.fn>, path: string): Record<string, unknown>[] =>
  fetchMock.mock.calls
    .filter(([called]: readonly unknown[]) => called === path)
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  clipboard.write.mockClear()
  sidebar.openResource.mockClear()
  setFileLayout(DEFAULT_FILE_LAYOUT)
  setGraphSettings(DEFAULT_GRAPH_SETTINGS)
  setHoverDelay(DEFAULT_HOVER_DELAY_MS)
})

/** 提交节点行：data-hash 标记的 li（工作区 / 传入 / 传出节点没有哈希，按 data-kind 找）。 */
function nodes(tree: ReactTestRenderer): ReactTestInstance[] {
  return tree.root.findAll(
    (node: ReactTestInstance) => node.type === 'li' && node.props['data-detail-node'] === '',
  )
}

function nodeOf(tree: ReactTestRenderer, kind: string): ReactTestInstance {
  return tree.root.findByProps({ 'data-kind': kind })
}

/** 文件行文案（Tooltip 锚点下的完整文本）：完整路径、重命名 旧 → 新，按渲染顺序。 */
function filePaths(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAll((node: ReactTestInstance) => node.props['data-tooltip'] !== undefined)
    .map((node) => textContent(node))
    .filter((text) => text.length > 0)
}

describe('Git 仓库标签体', () => {
  it('会话所在工作区的环境目录并入扫描范围，额外根的仓库在选项中标注根路径', async () => {
    const scan: GitRepoScan = {
      root: '/workspace',
      roots: ['/workspace', '/other'],
      truncated: false,
      repos: [
        {
          root: '/workspace/alpha',
          name: 'alpha',
          scanRoot: '/workspace',
          relPath: 'alpha',
          kind: 'standard',
          branch: 'main',
        },
        {
          root: '/other/gamma',
          name: 'gamma',
          scanRoot: '/other',
          relPath: '.',
          kind: 'standard',
        },
      ],
    }
    const fetchMock = stubFetch({ scan })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace', fakeWorkspaces(['/workspace', '/other']))
    })
    expect(bodies(fetchMock, REPOS_PATH)[0]).toEqual({
      cwd: '/workspace',
      roots: ['/workspace', '/other'],
    })
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    const visible = texts(tree)
    expect(visible).toContain('alpha（alpha）')
    expect(visible).toContain('gamma — /other')
    expect(visible).not.toContain('alpha（alpha） — /workspace')
  })

  it('首屏：默认选中首个仓库，分页请求带 skip / limit；行内主题 + 作者 + 引用徽标，时间与哈希只在悬停卡片；展开为子行', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(bodies(fetchMock, REPOS_PATH)[0]).toEqual({ cwd: '/workspace' })
    expect(bodies(fetchMock, LOG_PATH)).toEqual([{ repo: '/workspace/alpha', skip: 0, limit: 50, query: '' }])
    expect(bodies(fetchMock, STATUS_PATH)).toEqual([{ repo: '/workspace/alpha' }])
    // 仓库选择器展开后列出全部仓库
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    expect(
      tree.root.findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined),
    ).toHaveLength(2)
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    const visible = texts(tree)
    expect(visible).toContain('alpha（alpha）')
    expect(visible).not.toContain('/workspace/alpha')
    // 会话视图按消息列占满剩余高度，不再使用已移除的 composer 覆盖层标记
    expect(
      tree.root.findAll((node: ReactTestInstance) => 'data-conversation-composer-overlay' in node.props),
    ).toHaveLength(0)
    // 工具行：引用选择器锚点显示扫描信息里的当前分支
    expect(texts(tree.root.findByProps({ 'aria-label': t('filter.refLabel') }))).toEqual(['main'])
    // 节点顺序：工作区伪节点（干净时一行说明）→ HEAD 行（双圈、主题加粗）→ 其余提交
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual([
      'working-tree',
      'head',
      'commit',
      'commit',
    ])
    expect(visible).toContain(t('wt.clean'))
    expect(visible).toContain('merge feature')
    expect(visible).toContain('Li Lei')
    expect(visible).toContain('Han Meimei')
    // 行内没有相对时间 / 短哈希 / 类型徽标 / 日期分隔带
    expect(visible).not.toContain(formatRelative(1_700_000_100 * 1000))
    expect(visible).not.toContain(HEAD_HASH.slice(0, 7))
    expect(tree.root.findAllByProps({ role: 'separator' })).toHaveLength(0)
    // 引用徽标（仅着色模式）：HEAD 分支出完整徽标，上游分支出一个远端计数徽标；标签不着色不显示
    const head = nodeOf(tree, 'head')
    expect(texts(head)).toContain('main')
    expect(texts(head)).not.toContain('v1.0.0')
    expect(
      head.findAll(
        (node: ReactTestInstance) =>
          node.props['aria-label'] === t('badge.group', { count: 1, kind: t('badge.kindRemote') }),
      ),
    ).toHaveLength(1)
    // 工作区行只有一条下半段竖线，HEAD 行上下两段
    const lanePaths = (node: ReactTestInstance) =>
      node.findByProps({ height: ROW_HEIGHT }).findAll((n: ReactTestInstance) => n.type === 'path')
    expect(lanePaths(nodeOf(tree, 'working-tree'))).toHaveLength(1)
    expect(lanePaths(head)).toHaveLength(2)
    // 展开 HEAD：文件变更按需读取，作为子行缩进到图宽；行内只有路径与状态字母，增删数字移到悬停
    await act(async () => {
      head.props.onClick({})
    })
    expect(bodies(fetchMock, FILES_PATH)).toEqual([{ repo: '/workspace/alpha', hash: HEAD_HASH }])
    expect(head.props['aria-expanded']).toBe(true)
    // 文件行文案：完整路径、重命名 旧 → 新；顺序是 VS Code 资源管理器同款自然排序
    expect(filePaths(tree)).toEqual([
      'src/binary.png',
      'src/gone.ts',
      'src/origin.ts → src/moved.ts',
      'src/new.ts',
    ])
    expect(texts(tree)).toContain('A')
    expect(texts(tree)).toContain('D')
    expect(texts(tree)).toContain('R')
    expect(texts(tree)).not.toContain('+12')
    expect(
      tree.root.findByProps({
        'data-tooltip': `${t('file.insertions', { count: 12 })}，${t('file.deletions', { count: 0 })}`,
      }),
    ).toBeDefined()
    expect(tree.root.findByProps({ 'data-tooltip': t('file.binary') })).toBeDefined()
    // 插件设置切到树状：目录行可折叠，文件挂在目录下只显示文件名
    await act(async () => {
      setFileLayout('tree')
    })
    const dirRow = (name: string) =>
      tree.root.findAllByType('button').find((node) => textContent(node) === name)!
    expect(dirRow('src').props['aria-expanded']).toBe(true)
    expect(filePaths(tree)).toEqual(['binary.png', 'gone.ts', 'origin.ts → moved.ts', 'new.ts'])
    await act(async () => {
      dirRow('src').props.onClick()
    })
    expect(filePaths(tree)).toEqual([])
    await act(async () => {
      setFileLayout('flat')
    })
    expect(filePaths(tree)).toEqual([
      'src/binary.png',
      'src/gone.ts',
      'src/origin.ts → src/moved.ts',
      'src/new.ts',
    ])
    // 收起后重开命中缓存，不再发文件请求
    await act(async () => {
      head.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
    })
    expect(filePaths(tree)).toEqual([])
    await act(async () => {
      head.props.onClick({})
    })
    expect(bodies(fetchMock, FILES_PATH)).toHaveLength(1)
    expect(filePaths(tree)).toHaveLength(4)
  })

  it('文件行两个动作：在侧边栏打开工作区文件，或打开该提交的文件差异标签', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    await act(async () => {
      nodeOf(tree, 'head').props.onClick({})
    })
    const actions = (label: string) =>
      tree.root.findAll(
        (node: ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === label,
      )
    expect(actions(t('file.openInSidebar'))).toHaveLength(4)
    expect(actions(t('file.openDiff'))).toHaveLength(4)
    await act(async () => {
      actions(t('file.openInSidebar'))[0]!.props.onClick()
    })
    expect(sidebar.openResource).toHaveBeenLastCalledWith(
      fileAddressFor('session', '/workspace', '/workspace/alpha/src/binary.png'),
    )
    // 第三行是重命名文件：差异地址同时带旧路径与提交来源
    await act(async () => {
      actions(t('file.openDiff'))[2]!.props.onClick()
    })
    expect(parseGitDiffAddress(sidebar.openResource.mock.calls.at(-1)![0] as string)).toEqual({
      repo: '/workspace/alpha',
      path: 'src/moved.ts',
      oldPath: 'src/origin.ts',
      source: { kind: 'commit', hash: HEAD_HASH },
    })
    expect(sidebar.openResource).toHaveBeenLastCalledWith(
      gitDiffAddress({
        repo: '/workspace/alpha',
        path: 'src/moved.ts',
        oldPath: 'src/origin.ts',
        source: { kind: 'commit', hash: HEAD_HASH },
      }),
    )
  })

  it('工作区与传出节点的文件动作：来源分别为工作区和带合并基的提交', async () => {
    const fetchMock = stubFetch({
      status: {
        upstream: 'origin/main',
        ahead: 1,
        behind: 0,
        files: [{ path: 'src/w.ts', staged: null, unstaged: 'M', untracked: false }],
      },
      sync: {
        hash: 'local-head',
        base: 'merge-base',
        files: [{ path: 'src/out.ts', status: 'modified', added: 1 }],
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    await act(async () => {
      nodeOf(tree, 'working-tree').props.onClick({})
    })
    await act(async () => {
      nodeOf(tree, 'outgoing').props.onClick({})
    })
    const diffButton = (rawText: string) =>
      tree.root
        .findAll(
          (node: ReactTestInstance) =>
            node.type === 'li' && node.props['data-detail'] === '' && textContent(node).includes(rawText),
        )[0]!
        .findAll(
          (node: ReactTestInstance) =>
            node.type === 'button' && node.props['aria-label'] === t('file.openDiff'),
        )[0]!
    await act(async () => {
      diffButton('w.ts').props.onClick()
    })
    expect(parseGitDiffAddress(sidebar.openResource.mock.calls.at(-1)![0] as string)).toEqual({
      repo: '/workspace/alpha',
      path: 'src/w.ts',
      source: { kind: 'working' },
    })
    await act(async () => {
      diffButton('out.ts').props.onClick()
    })
    expect(parseGitDiffAddress(sidebar.openResource.mock.calls.at(-1)![0] as string)).toEqual({
      repo: '/workspace/alpha',
      path: 'src/out.ts',
      source: { kind: 'commit', hash: 'local-head', base: 'merge-base' },
    })
  })

  it('展开读取不闪「读取中」：按下即预取；数据未到时行先高亮，说明行 200ms 后才出现，读到即换成文件行', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = stubFetch()
    let hold = false
    const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
      if (path === FILES_PATH && hold) await pending
      return base(path, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const head = nodeOf(tree, 'head')
    hold = true
    // 按下即预取：还没松开，文件清单已在请求（松开后展开不再重复请求）
    await act(async () => {
      head.props.onMouseDown({ button: 0 })
    })
    expect(bodies(fetchMock, FILES_PATH)).toEqual([{ repo: '/workspace/alpha', hash: HEAD_HASH }])
    expect(head.props['aria-expanded']).toBe(false)
    // 展开：行立刻高亮，但说明行不出现；200ms 后仍未读到才出现
    await act(async () => {
      head.props.onClick({})
    })
    expect(head.props['aria-expanded']).toBe(true)
    expect(texts(tree)).not.toContain(t('log.filesLoading'))
    await act(async () => {
      vi.advanceTimersByTime(199)
    })
    expect(texts(tree)).not.toContain(t('log.filesLoading'))
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(texts(tree)).toContain(t('log.filesLoading'))
    expect(bodies(fetchMock, FILES_PATH)).toHaveLength(1)
    // 读到即换成文件行
    await act(async () => {
      release()
    })
    expect(texts(tree)).not.toContain(t('log.filesLoading'))
    expect(filePaths(tree)).toHaveLength(4)
  })

  it('切换仓库下拉即改读对应仓库的提交', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': '/workspace/beta' }).props.onClick()
    })
    expect(bodies(fetchMock, LOG_PATH).map((body) => body.repo)).toEqual([
      '/workspace/alpha',
      '/workspace/beta',
    ])
    expect(texts(tree)).toContain('merge feature')
  })

  it('会话没有 cwd 时不发请求，显示原因', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody(undefined)
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(texts(tree)).toContain(t('scan.noCwd'))
  })

  it('扫描失败与读提交失败均行内常驻；窗口重新获得焦点即重读，成功后展示结果', async () => {
    let logCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path === REPOS_PATH) return Response.json(scanOf(['alpha']))
        if (path === STATUS_PATH) return Response.json({ files: [] })
        logCalls += 1
        return logCalls === 1
          ? Response.json({ error: 'git 不可用：PATH 中未找到 git 可执行文件' }, { status: 400 })
          : Response.json(logOf())
      }),
    )
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(texts(tree)).toContain('git 不可用：PATH 中未找到 git 可执行文件')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(texts(tree)).toContain('merge feature')
    expect(texts(tree)).not.toContain('git 不可用')
  })

  it('自动刷新：每 30 秒轮询三条链路，提交图按已加载条数重读；在途时保留已显示的图不闪「正在读取」，读到后原位替换', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = stubFetch()
    let scans = 0
    const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
      if (path === REPOS_PATH) scans += 1
      if (scans === 2 && (path === REPOS_PATH || path === LOG_PATH)) {
        await pending
        if (path === LOG_PATH) {
          const commits = defaultCommits()
          return Response.json(
            logOf([
              {
                ...commits[0]!,
                hash: 'd4' + '0'.repeat(38),
                parents: [commits[0]!.hash],
                subject: 'new commit',
                headBranch: undefined,
                branches: [],
              },
              ...commits,
            ]),
          )
        }
      }
      return base(path, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(nodes(tree)).toHaveLength(4)
    const before = fetchMock.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    expect(fetchMock.mock.calls.length).toBe(before + 3)
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: '',
    })
    expect(nodes(tree)).toHaveLength(4)
    expect(texts(tree)).not.toContain(t('log.loading'))
    await act(async () => {
      release()
    })
    expect(nodes(tree)).toHaveLength(5)
    expect(texts(tree)).toContain('new commit')
  })

  it('分页：滚到底自动加载下一页并追加（按哈希去重），加载中显示说明；刷新按已加载条数重读', async () => {
    vi.useFakeTimers()
    const commits = defaultCommits()
    const fourth = commit('c0' + '0'.repeat(38), { parents: ['c1' + '0'.repeat(38)], subject: 'older' })
    const fetchMock = stubFetch({
      log: (body) => {
        const skip = Number(body.skip)
        return skip === 0 ? logOf(commits, true) : logOf([commits[0]!, fourth], false)
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(nodes(tree)).toHaveLength(4)
    const list = tree.root.findByType('ul')
    await act(async () => {
      list.props.onScroll({ currentTarget: { scrollTop: 500, clientHeight: 200, scrollHeight: 680 } })
    })
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 3,
      limit: 50,
      query: '',
    })
    expect(texts(tree)).toContain('older')
    expect(texts(tree)).not.toContain(t('log.loadingMore'))
    // 已加载 4 条：刷新按 4 条重读（不低于每页条数 50）
    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: '',
    })
  })

  it('搜索输入即时回显、停顿 200ms 后带 query 向服务端查询；引用选择器按引用查询且换仓即失效；无匹配可一键清除', async () => {
    vi.useFakeTimers()
    const fetchMock = stubFetch({
      log: (body) =>
        body.query === 'zzz' ? logOf([]) : body.ref !== undefined ? logOf([defaultCommits()[1]!]) : logOf(),
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const search = () => tree.root.findByProps({ 'aria-label': t('search.placeholder') })
    const refSelect = () => tree.root.findByProps({ 'aria-label': t('filter.refLabel') })
    const type = async (value: string) => {
      await act(async () => {
        search().props.onChange({ target: { value } })
      })
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
    }
    // 输入即时回显，查询等停顿满 200ms；中途改值重新计时
    await act(async () => {
      search().props.onChange({ target: { value: 'Han' } })
    })
    expect(search().props.value).toBe('Han')
    expect(bodies(fetchMock, LOG_PATH)).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    await act(async () => {
      search().props.onChange({ target: { value: 'feature' } })
    })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: 'feature',
    })
    await type('')
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: '',
    })
    // 引用选择器：菜单首项「全部提交」，其后分「分支」（当前分支置顶带「当前」标记）与「标签」两组
    expect(texts(refSelect())).toEqual(['main'])
    await act(async () => {
      refSelect().props.onClick()
    })
    expect(
      tree.root
        .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
        .map((node) => node.props['data-item']),
    ).toEqual(['', 'branch/main', 'remote/origin/main', 'tag/v1.0.0'])
    expect(texts(tree.root.findByProps({ 'data-item': 'branch/main' }))).toEqual([
      `main · ${t('branch.current')}`,
    ])
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'branch/main' }).props.onClick()
    })
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: '',
      ref: 'branch/main',
    })
    await act(async () => {
      refSelect().props.onClick()
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'tag/v1.0.0' }).props.onClick()
    })
    expect(texts(refSelect())).toEqual(['v1.0.0'])
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      skip: 0,
      limit: 50,
      query: '',
      ref: 'tag/v1.0.0',
    })
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual(['commit'])
    // 换仓：引用筛选随仓失效（锚点显示新仓库的 detached 身份）
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': '/workspace/beta' }).props.onClick()
    })
    expect(texts(refSelect())).toEqual([t('branch.detached', { hash: 'abc1234' })])
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/beta',
      skip: 0,
      limit: 50,
      query: '',
    })
    // 无匹配：提示 + 清除筛选（清除同样经防抖）
    await type('zzz')
    expect(nodes(tree)).toHaveLength(0)
    expect(texts(tree)).toContain(t('log.noMatch'))
    const clear = tree.root
      .findAll((node: ReactTestInstance) => node.type === 'button')
      .find((node) => node.props.children === t('log.clearFilters'))!
    await act(async () => {
      clear.props.onClick()
    })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(search().props.value).toBe('')
    expect(bodies(fetchMock, LOG_PATH).at(-1)).toEqual({
      repo: '/workspace/beta',
      skip: 0,
      limit: 50,
      query: '',
    })
  })

  it('空仓库无筛选时给出空态提示；扫描截断给出提示', async () => {
    vi.stubGlobal('fetch', stubFetch({ scan: { ...scanOf(['alpha']), truncated: true }, log: logOf([]) }))
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(texts(tree)).toContain(t('scan.truncated'))
    expect(texts(tree)).toContain(t('log.empty'))
  })

  it('悬停驻留弹出提交卡片：引用药丸、作者、相对（绝对）时间、主题、正文、变更统计与提交号复制；离开立即隐藏，移向卡片不隐藏', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    vi.useFakeTimers()
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const head = nodeOf(tree, 'head')
    const enter = (clientX = 100) =>
      head.props.onMouseEnter({
        currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 22 }) },
        clientX,
      })
    await act(async () => {
      enter()
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
    // 悬停期间移动指针：卡片弹在最新指针位置（定位几何由 placeCard 单测覆盖）
    await act(async () => {
      head.props.onMouseMove({
        currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 22 }) },
        clientX: 300,
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    const card = texts(tree.root.findByProps({ role: 'tooltip' }))
    expect(card).toContain('main')
    expect(card).toContain('origin/main')
    expect(card).toContain('Li Lei')
    expect(card).toContain(formatRelative(1_700_000_100 * 1000))
    expect(card).toContain(formatTime(1_700_000_100 * 1000))
    expect(card).toContain('merge feature')
    expect(card).toContain('合并 feature 分支')
    expect(card).toContain(t('log.summary', { count: 4, added: 13, deleted: 3 }))
    expect(card).toContain(HEAD_HASH.slice(0, 7))
    // 复制提交号写入剪贴板
    const copy = tree.root
      .findAll((node: ReactTestInstance) => node.type === 'button')
      .find((node) => textContent(node).includes(t('card.copyHash')))!
    await act(async () => {
      copy.props.onClick()
    })
    expect(clipboard.write).toHaveBeenCalledWith(HEAD_HASH)
    // 离开行立即隐藏，无宽限定时；行移向卡片不隐藏；从卡片离开到别处立即隐藏
    await act(async () => {
      head.props.onMouseLeave({ relatedTarget: null })
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
    await act(async () => {
      enter()
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    await act(async () => {
      head.props.onMouseLeave({ relatedTarget: { closest: () => ({}) } })
    })
    expect(texts(tree)).toContain('合并 feature 分支')
    await act(async () => {
      tree.root.findByProps({ role: 'tooltip' }).props.onMouseLeave({ relatedTarget: null })
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
  })

  it('卡片只属于一次驻留：换行立即收起并重新计时；子行不属于行驻留', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const [wt, head] = nodes(tree)
    const enter = (node: ReactTestInstance) =>
      node.props.onMouseEnter({
        currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 22 }) },
        clientX: 100,
      })
    await act(async () => {
      enter(head!)
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(texts(tree)).toContain('合并 feature 分支')
    // 工作区节点不是提交：不驻留、不弹卡片
    await act(async () => {
      head!.props.onMouseLeave({ relatedTarget: null })
      enter(wt!)
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
    // 展开后移入子行等同离开（子行没有悬停入口）
    await act(async () => {
      enter(head!)
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(texts(tree)).toContain('合并 feature 分支')
    await act(async () => {
      head!.props.onClick({})
      head!.props.onMouseLeave({ relatedTarget: null })
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
  })

  it('悬停弹出延时可在插件详情页配置，改动即时生效', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    setHoverDelay(1000)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const head = nodeOf(tree, 'head')
    await act(async () => {
      head.props.onMouseEnter({
        currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 22 }) },
        clientX: 100,
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(texts(tree)).not.toContain('合并 feature 分支')
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(texts(tree)).toContain('合并 feature 分支')
  })

  it('工作区节点：有变更时列出文件数、冲突与领先落后，展开后按两列状态字母显示', async () => {
    vi.stubGlobal(
      'fetch',
      stubFetch({
        status: {
          upstream: 'origin/dev',
          ahead: 1,
          behind: 2,
          files: [
            { path: 'src/a.ts', staged: null, unstaged: 'M', untracked: false },
            { path: 'new.txt', staged: null, unstaged: null, untracked: true },
            { path: 'src/c.ts', staged: 'U', unstaged: 'U', untracked: false },
            { path: 'renamed.txt', oldPath: 'old.txt', staged: 'R', unstaged: null, untracked: false },
          ],
        },
      }),
    )
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const visible = texts(tree)
    expect(visible).toContain(t('wt.title'))
    expect(visible).toContain(t('wt.files', { count: 4 }))
    expect(visible).toContain(t('wt.conflicts', { count: 1 }))
    expect(visible).toContain('↑1')
    expect(visible).toContain('↓2')
    expect(visible).toContain('origin/dev')
    expect(visible).not.toContain('a.ts')
    // 领先 1 → HEAD 上方多一个传出节点
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual([
      'working-tree',
      'outgoing',
      'head',
      'commit',
      'commit',
    ])
    expect(texts(nodeOf(tree, 'outgoing'))).toContain(t('node.outgoing'))
    expect(texts(nodeOf(tree, 'outgoing'))).toContain(t('node.commitCount', { count: 1 }))
    const node = nodeOf(tree, 'working-tree')
    expect(node.props.role).toBe('button')
    await act(async () => {
      node.props.onClick({})
    })
    const expanded = texts(tree)
    expect(filePaths(tree)).toEqual(['src/a.ts', 'src/c.ts', 'new.txt', 'old.txt → renamed.txt'])
    expect(expanded).toContain('new.txt')
    expect(expanded).toContain(' M')
    expect(expanded).toContain('??')
    expect(expanded).toContain('UU')
    expect(expanded).toContain('R ')
  })
  it('传出 / 传入节点：展开读同步差异；开关关闭时不出现', async () => {
    const fetchMock = stubFetch({ status: { upstream: 'origin/main', ahead: 2, behind: 1, files: [] } })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual([
      'working-tree',
      'outgoing',
      'incoming',
      'head',
      'commit',
      'commit',
    ])
    await act(async () => {
      nodeOf(tree, 'outgoing').props.onClick({})
    })
    expect(bodies(fetchMock, SYNC_PATH)).toEqual([
      { repo: '/workspace/alpha', direction: 'outgoing', upstream: 'origin/main' },
    ])
    expect(filePaths(tree)).toContain('src/new.ts')
    await act(async () => {
      nodeOf(tree, 'incoming').props.onClick({})
    })
    expect(bodies(fetchMock, SYNC_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      direction: 'incoming',
      upstream: 'origin/main',
    })
    // 关闭两个开关（配置面板即时生效）：节点消失
    await act(async () => {
      setGraphSettings({ ...getGraphSettings(), showIncoming: false, showOutgoing: false })
    })
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual([
      'working-tree',
      'head',
      'commit',
      'commit',
    ])
  })

  it('引用徽标模式：全部显示标签与未着色分支的计数徽标，关闭不显示', async () => {
    vi.stubGlobal('fetch', stubFetch())
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const tagged = nodes(tree)[2]!
    expect(texts(tagged)).not.toContain('v1.0.0')
    await act(async () => {
      setGraphSettings({ ...getGraphSettings(), badges: 'all' })
    })
    // 未着色引用只出「计数 + 图标」徽标（名字在悬停）：标签有一个
    expect(
      nodes(tree)[2]!.findAll(
        (node: ReactTestInstance) =>
          node.props['aria-label'] === t('badge.group', { count: 1, kind: t('badge.kindTag') }),
      ),
    ).toHaveLength(1)
    await act(async () => {
      setGraphSettings({ ...getGraphSettings(), badges: 'off' })
    })
    expect(texts(nodeOf(tree, 'head'))).not.toContain('origin/main')
  })

  it('右键菜单：复制提交号 / 信息走剪贴板；检出与摘取直接执行并刷新；失败原因经通知通道反馈', async () => {
    const emitted: string[] = []
    const unsubscribe = notices.subscribe((text) => emitted.push(text))
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const head = nodeOf(tree, 'head')
    const openMenu = async () => {
      await act(async () => {
        head.props.onContextMenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
      })
    }
    const pick = async (id: string) => {
      await act(async () => {
        tree.root.findByProps({ 'data-item': id }).props.onClick()
      })
    }
    await openMenu()
    expect(
      tree.root
        .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
        .map((node) => node.props['data-item']),
    ).toEqual(['checkoutDetached', 'createBranch', 'createTag', 'cherryPick', 'copyHash', 'copySubject'])
    await pick('copyHash')
    expect(clipboard.write).toHaveBeenLastCalledWith(HEAD_HASH)
    await openMenu()
    await pick('copySubject')
    expect(clipboard.write).toHaveBeenLastCalledWith('merge feature\n\n合并 feature 分支')
    await openMenu()
    await pick('checkoutDetached')
    expect(bodies(fetchMock, ACTION_PATH)).toEqual([
      { repo: '/workspace/alpha', action: { type: 'checkoutDetached', hash: HEAD_HASH } },
    ])
    expect(emitted).toEqual([t('toast.checkedOut', { target: HEAD_HASH.slice(0, 7) })])
    // 执行后刷新：提交图 / 扫描 / 工作区各重读一次
    expect(bodies(fetchMock, LOG_PATH)).toHaveLength(2)
    await openMenu()
    await pick('cherryPick')
    expect(bodies(fetchMock, ACTION_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      action: { type: 'cherryPick', hash: HEAD_HASH },
    })
    unsubscribe()
  })

  it('创建分支 / 标签走名称弹窗：空名行内提示、服务端拒绝行内显示、成功后关闭并通知', async () => {
    const emitted: string[] = []
    const unsubscribe = notices.subscribe((text) => emitted.push(text))
    let reject = true
    const fetchMock = stubFetch({
      action: () => (reject ? { error: "fatal: 'bad' is not a valid tag name" } : { ok: true }),
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const head = nodes(tree)[1]!
    await act(async () => {
      head.props.onContextMenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'createTag' }).props.onClick()
    })
    expect(texts(tree.root.findByProps({ 'data-modal-title': '' }))).toEqual([t('dialog.createTagTitle')])
    expect(texts(tree.root.findByProps({ 'data-modal-description': '' }))).toEqual([
      t('dialog.createTagHint', { hash: HEAD_HASH.slice(0, 7) }),
    ])
    const input = () =>
      tree.root.findAll(
        (node: ReactTestInstance) =>
          node.type === 'input' && node.props['aria-label'] === t('dialog.tagName'),
      )[0]!
    const create = () =>
      tree.root
        .findAll((node: ReactTestInstance) => node.type === 'button')
        .find((node) => node.props.children === t('dialog.create'))!
    // 空名：创建按钮禁用
    expect(create().props.disabled).toBe(true)
    await act(async () => {
      input().props.onChange({ target: { value: 'v2' } })
    })
    expect(create().props.disabled).toBe(false)
    // 服务端拒绝（名称不合规则）：原因行内显示，弹窗保持打开
    await act(async () => {
      await create().props.onClick()
    })
    expect(bodies(fetchMock, ACTION_PATH)).toEqual([
      { repo: '/workspace/alpha', action: { type: 'createTag', name: 'v2', hash: HEAD_HASH } },
    ])
    expect(texts(tree.root.findByProps({ 'data-modal': '' }))).toContain(
      "fatal: 'bad' is not a valid tag name",
    )
    expect(input().props['aria-invalid']).toBe(true)
    // 成功：弹窗关闭、通知、刷新
    reject = false
    await act(async () => {
      create().props.onClick()
    })
    expect(tree.root.findAllByProps({ 'data-modal': '' })).toHaveLength(0)
    expect(emitted).toEqual([t('toast.tagCreated', { name: 'v2' })])
    expect(bodies(fetchMock, LOG_PATH)).toHaveLength(2)
    // 创建分支走同一弹窗的分支文案
    await act(async () => {
      head.props.onContextMenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'createBranch' }).props.onClick()
    })
    expect(texts(tree.root.findByProps({ 'data-modal-title': '' }))).toEqual([t('dialog.createBranchTitle')])
    unsubscribe()
  })

  it('引用徽标右键：检出 / 删除；删除经确认弹窗，本地分支可勾选强制删除，失败原因行内显示', async () => {
    const emitted: string[] = []
    const unsubscribe = notices.subscribe((text) => emitted.push(text))
    let fail = true
    const fetchMock = stubFetch({
      action: () => (fail ? { error: "error: the branch 'main' is not fully merged" } : { ok: true }),
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const badge = tree.root.findAll((node: ReactTestInstance) => node.props['aria-label'] === 'main')[0]!
    await act(async () => {
      badge.props.onContextMenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
    })
    expect(
      tree.root
        .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
        .map((node) => node.props['data-item']),
    ).toEqual(['checkoutRef', 'deleteRef'])
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'deleteRef' }).props.onClick()
    })
    expect(texts(tree.root.findByProps({ 'data-modal-title': '' }))).toEqual([t('confirm.deleteBranchTitle')])
    const remove = () =>
      tree.root
        .findAll((node: ReactTestInstance) => node.type === 'button')
        .find((node) => node.props.children === t('confirm.delete'))!
    await act(async () => {
      await remove().props.onClick()
    })
    expect(bodies(fetchMock, ACTION_PATH)).toEqual([
      { repo: '/workspace/alpha', action: { type: 'deleteRef', ref: 'branch/main', force: false } },
    ])
    expect(texts(tree.root.findByProps({ 'data-modal': '' }))).toContain(
      "error: the branch 'main' is not fully merged",
    )
    // 勾选强制删除后重试成功：关闭、通知
    fail = false
    await act(async () => {
      tree.root
        .findByProps({ 'data-modal': '' })
        .findByType('input')
        .props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      await remove().props.onClick()
    })
    expect(bodies(fetchMock, ACTION_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      action: { type: 'deleteRef', ref: 'branch/main', force: true },
    })
    expect(tree.root.findAllByProps({ 'data-modal': '' })).toHaveLength(0)
    expect(emitted).toEqual([t('toast.deleted', { name: 'main' })])
    // 检出引用直接执行
    await act(async () => {
      badge.props.onContextMenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'checkoutRef' }).props.onClick()
    })
    expect(bodies(fetchMock, ACTION_PATH).at(-1)).toEqual({
      repo: '/workspace/alpha',
      action: { type: 'checkoutRef', ref: 'branch/main' },
    })
    unsubscribe()
  })

  it('插件详情页配置面板：编辑后经保存写入共享 store，覆盖徽标与恢复默认，非法输入禁用保存', async () => {
    let tree!: ReactTestRenderer
    try {
      await act(async () => {
        tree = create(<ConfigSection {...({} as ComponentProps<typeof ConfigSection>)} t={t} />)
      })
      const input = () =>
        tree.root.findAll(
          (node: ReactTestInstance) => node.type === 'input' && node.props['id'] === 'dsh-git-hover-delay',
        )[0]!
      const buttonWith = (label: string) =>
        tree.root
          .findAll((node: ReactTestInstance) => node.type === 'button')
          .find((node) => node.props.children === label)!
      const save = () => buttonWith(t('config.save'))
      expect(input().props.value).toBe(String(DEFAULT_HOVER_DELAY_MS))
      expect(save().props.disabled).toBe(true)
      await act(async () => {
        input().props.onChange({ target: { value: '300' } })
      })
      expect(getHoverDelay()).toBe(DEFAULT_HOVER_DELAY_MS)
      expect(texts(tree)).toContain(t('config.overridden'))
      expect(save().props.disabled).toBe(false)
      await act(async () => {
        buttonWith(t('config.resetDefault')).props.onClick()
      })
      expect(save().props.disabled).toBe(true)
      await act(async () => {
        input().props.onChange({ target: { value: '300' } })
      })
      await act(async () => {
        save().props.onClick()
      })
      expect(getHoverDelay()).toBe(300)
      expect(texts(tree)).toContain(t('config.overridden'))
      await act(async () => {
        input().props.onChange({ target: { value: '9999' } })
      })
      expect(input().props['aria-invalid']).toBe(true)
      expect(texts(tree)).toContain(t('config.invalid'))
      expect(texts(tree)).not.toContain(t('config.hoverDelayHint'))
      expect(save().props.disabled).toBe(true)
    } finally {
      setHoverDelay(DEFAULT_HOVER_DELAY_MS)
    }
  })

  it('插件详情页配置面板：显示位置开关即时落库，仅剩一处的开关禁用并说明原因', async () => {
    setPlacement(DEFAULT_PLACEMENT)
    let tree!: ReactTestRenderer
    try {
      await act(async () => {
        tree = create(<ConfigSection {...({} as ComponentProps<typeof ConfigSection>)} t={t} />)
      })
      const switchWith = (label: string) =>
        tree.root
          .findAll((node: ReactTestInstance) => node.props.role === 'switch')
          .find((node) => node.props['aria-label'] === label)!
      expect(switchWith(t('config.placementViewTab')).props['aria-checked']).toBe(true)
      expect(switchWith(t('config.placementViewTab')).props.disabled).toBe(true)
      expect(switchWith(t('config.placementViewTab')).props.title).toBe(t('config.placementKeepOne'))
      await act(async () => {
        switchWith(t('config.placementSidebar')).props.onClick()
      })
      expect(getPlacement()).toEqual({ sidebar: true, viewTab: true })
      expect(switchWith(t('config.placementViewTab')).props.disabled).toBe(false)
      await act(async () => {
        switchWith(t('config.placementViewTab')).props.onClick()
      })
      expect(switchWith(t('config.placementSidebar')).props.disabled).toBe(true)
    } finally {
      setPlacement(DEFAULT_PLACEMENT)
    }
  })

  it('插件详情页配置面板：「文件清单」与「引用徽标」「每页提交数」下拉、传入 / 传出开关即时落库', async () => {
    setFileLayout(DEFAULT_FILE_LAYOUT)
    let tree!: ReactTestRenderer
    try {
      await act(async () => {
        tree = create(<ConfigSection {...({} as ComponentProps<typeof ConfigSection>)} t={t} />)
      })
      const select = (label: string) => tree.root.findByProps({ 'aria-label': label })
      const items = () =>
        tree.root
          .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
          .map((node) => node.props['data-item'])
      expect(getFileLayout()).toBe('flat')
      await act(async () => {
        select(t('config.fileLayout')).props.onClick()
      })
      expect(items()).toEqual(['flat', 'tree'])
      await act(async () => {
        tree.root.findByProps({ 'data-item': 'tree' }).props.onClick()
      })
      expect(getFileLayout()).toBe('tree')
      expect(texts(select(t('config.fileLayout')))).toEqual([t('config.fileLayoutTree')])
      // 引用徽标：全部 / 仅着色 / 关闭
      expect(texts(select(t('config.badges')))).toEqual([t('config.badgesFilter')])
      await act(async () => {
        select(t('config.badges')).props.onClick()
      })
      expect(items()).toEqual(['all', 'filter', 'off'])
      await act(async () => {
        tree.root.findByProps({ 'data-item': 'all' }).props.onClick()
      })
      expect(getGraphSettings().badges).toBe('all')
      // 每页提交数：档位下拉
      expect(texts(select(t('config.pageSize')))).toEqual(['50'])
      await act(async () => {
        select(t('config.pageSize')).props.onClick()
      })
      expect(items()).toEqual(['50', '100', '200', '500'])
      await act(async () => {
        tree.root.findByProps({ 'data-item': '200' }).props.onClick()
      })
      expect(getGraphSettings().pageSize).toBe(200)
      // 传入 / 传出开关
      const switchWith = (label: string) =>
        tree.root
          .findAll((node: ReactTestInstance) => node.props.role === 'switch')
          .find((node) => node.props['aria-label'] === label)!
      expect(switchWith(t('config.showIncoming')).props['aria-checked']).toBe(true)
      await act(async () => {
        switchWith(t('config.showIncoming')).props.onClick()
      })
      expect(getGraphSettings().showIncoming).toBe(false)
      expect(switchWith(t('config.showOutgoing')).props['aria-checked']).toBe(true)
    } finally {
      setFileLayout(DEFAULT_FILE_LAYOUT)
    }
  })

  it('工作区状态读取失败只提示，不影响提交图', async () => {
    vi.stubGlobal('fetch', stubFetch({ status: { error: 'git 不可用' } }))
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(texts(tree)).toContain(t('wt.failed', { error: 'git 不可用' }))
    expect(texts(tree)).toContain('merge feature')
    // 工作区状态未读到：不插工作区节点
    expect(nodes(tree).map((node) => node.props['data-kind'])).toEqual(['head', 'commit', 'commit'])
  })
})
