import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReposBody } from '../../src/client/ReposBody'
import { ConfigSection } from '../../src/client/ConfigSection'
import { DEFAULT_FILE_LAYOUT, getFileLayout, setFileLayout } from '../../src/client/fileLayout'
import { DEFAULT_HOVER_DELAY_MS, getHoverDelay, setHoverDelay } from '../../src/client/hoverDelay'
import { DEFAULT_PLACEMENT, getPlacement, setPlacement } from '../../src/client/placement'
import {
  FILES_PATH,
  LOG_PATH,
  REPOS_PATH,
  STATUS_PATH,
  type GitCommitFiles,
  type GitLog,
  type GitRepoScan,
  type GitWorkingTree,
} from '../../src/shared'
import { makeT } from '../i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: (props: ComponentProps<typeof import('@deepseek-ai/dsh-client-ui-primitives/client').Button>) => (
    <button {...props} />
  ),
  IconChevronDownOutlineRegular: () => null,
  IconChevronRightOutlineRegular: () => null,
  IconBranchOutlineRegular: () => null,
  IconSearchOutlineRegular: () => null,
  // MenuSelect 的 Menu 桩：锚点包在 className 可指定的根 span 里，open 时在锚点旁渲染行按钮，
  // 分隔线与分组标题按官方装饰条目渲染——与共享组件契约一致（真实根 span 为 inline-flex，
  // 是父级 flex 里的 flex 项）。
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
      | { id: string; label: ReactNode; disabled?: boolean }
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
  // 官方 Tag 的桩：镜像「data-tone + 文案」契约。
  Tag: ({ tone, children }: { tone?: string; children: ReactNode }) => (
    <span data-tone={tone}>{children}</span>
  ),
  FileTypeIcon: () => null,
  // 官方 Input 的桩：前导图标 + 原生 input 透传。
  Input: ({ icon, ...rest }: { icon?: ReactNode } & Omit<ComponentProps<'input'>, 'icon'>) => (
    <span>
      {icon}
      <input {...rest} />
    </span>
  ),
  // 官方 Switch 的桩：镜像「role=switch 按钮 + aria-checked」契约，点击按当前 checked 取反。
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
}))

const t = makeT()
const formatTime = (timestampMs: number): string => `T${timestampMs}`
const formatRelative = (timestampMs: number): string => `R${timestampMs}`

function renderBody(cwd: string | undefined): ReactTestRenderer {
  // 标签体挂载即监听窗口焦点（自动刷新入口）；node 环境没有 window，用 EventTarget 充当
  vi.stubGlobal('window', new EventTarget())
  const sessionsState = { byId: cwd === undefined ? {} : { session: { cwd } } }
  const props = {
    sessionId: 'session',
    useSessions: (selector: (state: typeof sessionsState) => unknown) => selector(sessionsState),
    t,
    formatTime,
    formatRelative,
  } as ComponentProps<typeof ReposBody>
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

const scanOf = (roots: readonly string[]): GitRepoScan => ({
  root: '/workspace',
  truncated: false,
  repos: roots.map((name, index) => ({
    root: `/workspace/${name}`,
    name,
    relPath: name,
    kind: 'standard' as const,
    branch: index === 0 ? 'main' : undefined,
    head: index === 0 ? undefined : 'abc1234',
  })),
})

const logOf = (): GitLog => ({
  truncated: false,
  commits: [
    {
      hash: 'c3' + '0'.repeat(38),
      parents: ['c2' + '0'.repeat(38)],
      authorName: 'Li Lei',
      authorEmail: 'lilei@example.com',
      timestamp: 1_700_000_100,
      subject: 'merge feature',
      body: '合并 feature 分支',
      headBranch: 'main',
      branches: ['main'],
      remotes: ['origin/main'],
      tags: [],
    },
    {
      hash: 'c2' + '0'.repeat(38),
      parents: ['c1' + '0'.repeat(38)],
      authorName: 'Han Meimei',
      authorEmail: 'han@example.com',
      timestamp: 1_700_000_000,
      subject: 'add feature',
      body: '',
      branches: [],
      remotes: [],
      tags: ['v1.0.0'],
    },
    {
      hash: 'c1' + '0'.repeat(38),
      parents: [],
      authorName: 'Li Lei',
      authorEmail: 'lilei@example.com',
      timestamp: 1_699_999_900,
      subject: 'init',
      body: '',
      branches: [],
      remotes: [],
      tags: [],
    },
  ],
})

const HEAD_HASH = 'c3' + '0'.repeat(38)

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

function stubFetch(
  results: {
    scan?: GitRepoScan
    log?: GitLog | { error: string }
    files?: GitCommitFiles | { error: string }
    status?: GitWorkingTree | { error: string }
  } = {},
) {
  return vi.fn(async (path: string, _init: RequestInit) => {
    if (path === REPOS_PATH) return Response.json(results.scan ?? scanOf(['alpha', 'beta']))
    if (path === LOG_PATH) {
      const log = results.log
      if (log !== undefined && 'error' in log) return Response.json(log, { status: 400 })
      return Response.json(log ?? logOf())
    }
    if (path === FILES_PATH) {
      const files = results.files
      if (files !== undefined && 'error' in files) return Response.json(files, { status: 400 })
      return Response.json(files ?? filesOf())
    }
    if (path === STATUS_PATH) {
      const status = results.status
      if (status !== undefined && 'error' in status) return Response.json(status, { status: 500 })
      return Response.json(status ?? { upstream: 'origin/main', ahead: 0, behind: 0, files: [] })
    }
    throw new Error(`unexpected ${path}`)
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  setFileLayout(DEFAULT_FILE_LAYOUT)
})

describe('Git 仓库标签体', () => {
  it('扫描后默认选中首个仓库；工具行有仓库选择器与引用选择器（锚点显示当前分支），行内有相对时间与短哈希，refs 芯片在展开详情', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(fetchMock).toHaveBeenCalledWith(
      REPOS_PATH,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ cwd: '/workspace' }) }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      LOG_PATH,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ repo: '/workspace/alpha', limit: 500 }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      STATUS_PATH,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ repo: '/workspace/alpha' }) }),
    )
    // 仓库选择器（MenuSelect）展开后列出全部仓库；收起后锚点不参与行查询
    // （行查询统一要求 onMouseEnter：锚点按钮只有 aria-expanded，不携带行悬停）。
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    expect(
      tree.root.findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined),
    ).toHaveLength(2)
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    const collapsed = () =>
      tree.root.findAll(
        (node: ReactTestInstance) =>
          node.props['aria-expanded'] === false && typeof node.props.onMouseEnter === 'function',
      )
    // 工具行：引用选择器锚点显示扫描信息里的当前分支（未筛选）；工作区节点常驻（干净时一行说明）。
    // 布局类挂在 Menu 的锚点包裹层而非按钮上——挂按钮会让百分比相对包裹层求值、把文案压没（共享
    // MenuSelect 单测覆盖 rootClassName 的落点）
    const visible = texts(tree)
    expect(visible).toContain('main')
    const refAnchor = tree.root.findByProps({ 'aria-label': t('filter.refLabel') })
    expect(texts(refAnchor)).toEqual(['main'])
    // 根节点声明接管 composer 覆盖层（轨迹 / 统计视图同款）：会话视图里宿主隐藏聊天宽拖拽带，
    // 视图区固定高度全幅、输入框浮在底部
    expect(tree.root.findByProps({ 'data-conversation-composer-overlay': '' }).type).toBe('div')
    expect(visible).toContain(t('wt.clean'))
    expect(visible).not.toContain('HEAD → main')
    // 概览小字（提交数 / 贡献者 / 标签 / 时间跨度）已去掉
    expect(visible).not.toContain(`${formatTime(1_699_999_900 * 1000)} – ${formatTime(1_700_000_100 * 1000)}`)
    // 行内：主题、作者列、相对时间与短哈希；绝对时间与路径不在行内
    expect(visible).toContain('merge feature')
    expect(visible).toContain('Li Lei')
    expect(visible).not.toContain(formatTime(1_700_000_100 * 1000))
    expect(visible).toContain(formatRelative(1_700_000_100 * 1000))
    expect(visible).toContain(HEAD_HASH.slice(0, 7))
    expect(visible).toContain(t('log.count', { count: 3 }))
    expect(visible).toContain('alpha（alpha）')
    expect(visible).not.toContain('/workspace/alpha')
    // 不再有日期分组分隔带
    expect(tree.root.findAllByProps({ role: 'separator' })).toHaveLength(0)
    // 展开顶部提交：refs 芯片进详情（提交号 / 邮箱只在悬停卡片）
    await act(async () => {
      collapsed()[0]!.props.onClick({})
    })
    const head = texts(tree)
    expect(head).toContain('HEAD → main')
    expect(head).toContain('origin/main')
    // 展开第二个提交：标签芯片显示
    await act(async () => {
      collapsed()[0]!.props.onClick({})
    })
    expect(texts(tree)).toContain('v1.0.0')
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
    const calls = fetchMock.mock.calls.filter(([path]: readonly unknown[]) => path === LOG_PATH)
    expect(calls).toHaveLength(2)
    expect(JSON.parse(String(calls[1]![1].body))).toEqual({ repo: '/workspace/beta', limit: 500 })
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
        logCalls++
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
    // 没有手动刷新按钮：切回窗口（focus）即重读
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    const visible = texts(tree)
    expect(visible).toContain('merge feature')
    expect(visible).not.toContain('git 不可用')
  })

  it('自动刷新：每 30 秒轮询；刷新期间保留已显示的提交图不闪「正在读取」，读到结果后原位替换', async () => {
    vi.useFakeTimers()
    // 第二轮扫描与读提交挂起，用来观察「刷新中」的中间态
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = stubFetch()
    let scans = 0
    const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
      if (path === REPOS_PATH) scans += 1
      // 第二轮的扫描与读提交挂起（扫描链路先于提交图链路调用，以扫描计数判定轮次）
      if (scans === 2 && (path === REPOS_PATH || path === LOG_PATH)) {
        await pending
        if (path === LOG_PATH) {
          const commits = logOf().commits
          return Response.json({
            truncated: false,
            commits: [
              {
                ...commits[0]!,
                hash: 'd4' + '0'.repeat(38),
                parents: [commits[0]!.hash],
                subject: 'new commit',
              },
              ...commits,
            ],
          })
        }
      }
      return base(path, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const rows = () =>
      tree.root.findAll(
        (node: ReactTestInstance) =>
          node.props['data-hash'] !== undefined && node.props['aria-expanded'] !== undefined,
      )
    expect(rows()).toHaveLength(3)
    const before = fetchMock.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    // 扫描、提交图、工作区三条链路各重读一次
    expect(fetchMock.mock.calls.length).toBe(before + 3)
    // 扫描与读提交仍在途：已显示的提交图原样保留，不闪「正在扫描 / 正在读取」
    expect(rows()).toHaveLength(3)
    expect(texts(tree)).not.toContain(t('scan.loading'))
    expect(texts(tree)).not.toContain(t('log.loading'))
    await act(async () => {
      release()
    })
    expect(rows()).toHaveLength(4)
    expect(texts(tree)).toContain('new commit')
    vi.useRealTimers()
  })

  it('整行点击展开 refs 芯片与文件变更清单；详情区点击不收起；缓存后重开不再请求', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const collapsedRows = () =>
      tree.root.findAll(
        (node: ReactTestInstance) =>
          node.props['aria-expanded'] === false && typeof node.props.onMouseEnter === 'function',
      )
    const rows = collapsedRows()
    expect(rows).toHaveLength(3)
    await act(async () => {
      rows[0]!.props.onClick({})
    })
    // 文件变更按需读取
    const filesCalls = fetchMock.mock.calls.filter(([path]: readonly unknown[]) => path === FILES_PATH)
    expect(filesCalls).toHaveLength(1)
    expect(JSON.parse(String(filesCalls[0]![1].body))).toEqual({ repo: '/workspace/alpha', hash: HEAD_HASH })
    const expanded = texts(tree)
    expect(expanded).toContain('HEAD → main')
    expect(expanded).toContain('origin/main')
    // 默认平铺：一行一个文件、完整路径（目录部分淡色），重命名显示 旧路径 → 新路径
    const pathOf = (path: string) => textContent(tree.root.findByProps({ title: path }))
    expect(pathOf('src/new.ts')).toBe('src/new.ts')
    expect(pathOf('src/moved.ts')).toBe('src/origin.ts → src/moved.ts')
    expect(pathOf('src/binary.png')).toBe('src/binary.png')
    // 平铺顺序：VS Code 资源管理器同款自然排序（大小写不敏感、数字感知、同前缀目录在前）
    expect(
      tree.root
        .findAll((node: ReactTestInstance) => String(node.props.title ?? '').startsWith('src/'))
        .map((node) => node.props.title),
    ).toEqual(['src/binary.png', 'src/gone.ts', 'src/moved.ts', 'src/new.ts'])
    expect(expanded).toContain('+12')
    expect(expanded).toContain('-3')
    // 插件设置切到树状（store 即时同步到面板）：目录行可折叠，文件挂在目录下只显示文件名
    await act(async () => {
      setFileLayout('tree')
    })
    const dirRow = (name: string) =>
      tree.root.findAllByType('button').find((node) => textContent(node) === name)!
    expect(dirRow('src').props['aria-expanded']).toBe(true)
    expect(pathOf('src/new.ts')).toBe('new.ts')
    expect(pathOf('src/moved.ts')).toBe('origin.ts → moved.ts')
    // 折叠 src 目录：其下文件隐藏；再点开恢复；切回平铺又是完整路径
    await act(async () => {
      dirRow('src').props.onClick()
    })
    expect(dirRow('src').props['aria-expanded']).toBe(false)
    expect(tree.root.findAllByProps({ title: 'src/new.ts' })).toHaveLength(0)
    await act(async () => {
      dirRow('src').props.onClick()
    })
    expect(pathOf('src/new.ts')).toBe('new.ts')
    await act(async () => {
      setFileLayout('flat')
    })
    expect(pathOf('src/new.ts')).toBe('src/new.ts')
    // 提交号、邮箱与变更计数只在悬停卡片，不在展开详情
    expect(expanded).not.toContain(HEAD_HASH)
    expect(expanded).not.toContain('<lilei@example.com>')
    expect(expanded).not.toContain(t('log.summary', { count: 4, added: 13, deleted: 3 }))
    // 详情区（refs / 文件清单）点击完全不参与切换，展开保持
    await act(async () => {
      tree.root.findByProps({ 'aria-expanded': true }).props.onClick({ target: { closest: () => ({}) } })
    })
    expect(texts(tree)).toContain('new.ts')
    // 键盘收起
    await act(async () => {
      tree.root
        .findByProps({ 'aria-expanded': true })
        .props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
    })
    expect(texts(tree)).not.toContain('new.ts')
    // 重开命中缓存，不再发文件请求
    await act(async () => {
      rows[0]!.props.onClick({})
    })
    expect(fetchMock.mock.calls.filter(([path]: readonly unknown[]) => path === FILES_PATH)).toHaveLength(1)
    expect(texts(tree)).toContain('new.ts')
    // 紧凑行点击收起
    await act(async () => {
      tree.root.findByProps({ 'aria-expanded': true }).props.onClick({})
    })
    expect(collapsedRows()).toHaveLength(3)
  })

  it('悬停驻留弹出提交卡片，离开立即隐藏，移向卡片不隐藏；展开行同样弹出', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    try {
      let tree!: ReactTestRenderer
      await act(async () => {
        tree = renderBody('/workspace')
      })
      const row = () =>
        tree.root.findAll(
          (node: ReactTestInstance) =>
            node.props['aria-expanded'] !== undefined && typeof node.props.onMouseEnter === 'function',
        )[0]!
      const enter = () =>
        row().props.onMouseEnter({
          currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) },
          clientX: 100,
        })
      await act(async () => {
        enter()
      })
      // 延时未到不弹卡片
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 悬停期间移动指针：卡片弹在最新指针位置（定位几何由 placeCard 单测覆盖）
      await act(async () => {
        row().props.onMouseMove({
          currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) },
          clientX: 300,
        })
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      const card = texts(tree)
      expect(card).toContain('Li Lei')
      expect(card).toContain(formatRelative(1_700_000_100 * 1000))
      expect(card).toContain(formatTime(1_700_000_100 * 1000))
      expect(card).toContain('merge feature')
      expect(card).toContain('合并 feature 分支')
      expect(card).toContain(HEAD_HASH.slice(0, 7))
      expect(card).toContain(t('log.summary', { count: 4, added: 13, deleted: 3 }))
      // 离开行立即隐藏，无宽限定时
      await act(async () => {
        row().props.onMouseLeave({ relatedTarget: null })
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 行移向卡片不隐藏：卡片可移入停留选中复制
      await act(async () => {
        enter()
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
      await act(async () => {
        row().props.onMouseLeave({ relatedTarget: { closest: () => ({}) } })
      })
      expect(texts(tree)).toContain('合并 feature 分支')
      // 从卡片离开到别处：立即隐藏
      await act(async () => {
        tree.root.findByProps({ role: 'tooltip' }).props.onMouseLeave({ relatedTarget: null })
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 从卡片移回本行：原样保留，无需重新驻留
      await act(async () => {
        enter()
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      await act(async () => {
        tree.root
          .findByProps({ role: 'tooltip' })
          .props.onMouseLeave({ relatedTarget: { closest: () => ({}) } })
      })
      expect(texts(tree)).toContain('合并 feature 分支')
      // 展开行同样挂悬停入口：驻留后弹出卡片（用户已确认）
      await act(async () => {
        row().props.onClick({})
      })
      await act(async () => {
        enter()
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
    } finally {
      vi.useRealTimers()
    }
  })

  it('卡片只属于一次驻留：换行立即收起并重新计时', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    try {
      let tree!: ReactTestRenderer
      await act(async () => {
        tree = renderBody('/workspace')
      })
      const rows = () =>
        tree.root.findAll(
          (node: ReactTestInstance) =>
            node.props['aria-expanded'] !== undefined && typeof node.props.onMouseEnter === 'function',
        )
      const enter = (index: number) =>
        rows()[index]!.props.onMouseEnter({
          currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) },
          clientX: 100,
        })
      await act(async () => {
        enter(0)
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
      // 换到另一行：立即收起旧卡片，而不是给它续命
      await act(async () => {
        rows()[0]!.props.onMouseLeave({ relatedTarget: null })
        enter(1)
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 新行重新驻留：满 500ms 才弹出新行内容，不因旧卡片在场而提前
      await act(async () => {
        vi.advanceTimersByTime(120)
      })
      // 绝对时间只在悬停卡片（行内是相对时间），以此判定卡片是否弹出
      expect(texts(tree)).not.toContain('T1700000000000')
      await act(async () => {
        vi.advanceTimersByTime(380)
      })
      expect(texts(tree)).toContain('T1700000000000')
    } finally {
      vi.useRealTimers()
    }
  })

  it('展开详情不属于行驻留：移入即收起，从相邻行直入不驻留，移回紧凑行重新驻留', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    try {
      let tree!: ReactTestRenderer
      await act(async () => {
        tree = renderBody('/workspace')
      })
      const row = () =>
        tree.root.findAll(
          (node: ReactTestInstance) =>
            node.props['aria-expanded'] !== undefined && typeof node.props.onMouseEnter === 'function',
        )[0]!
      // 展开行远高于紧凑行，验证锚点与驻留判定都只认紧凑行部分
      const rect = { top: 40, bottom: 300 }
      const enter = (target?: unknown) =>
        row().props.onMouseEnter({
          currentTarget: { getBoundingClientRect: () => rect },
          clientX: 100,
          target,
        })
      const move = (clientX: number, target?: unknown) =>
        row().props.onMouseMove({ currentTarget: { getBoundingClientRect: () => rect }, clientX, target })
      const detailTarget = { closest: (selector: string) => (selector === '[data-detail]' ? {} : null) }
      await act(async () => {
        row().props.onClick({})
      })
      // 从相邻行直接进入展开详情：不算进入行，不驻留
      await act(async () => {
        enter(detailTarget)
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 进入紧凑行驻留弹出后，移入详情等同离开：立即收起
      await act(async () => {
        enter()
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
      await act(async () => {
        move(120, detailTarget)
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      // 移回紧凑行重新驻留：不满延时不弹，满延时再弹
      await act(async () => {
        move(130)
      })
      await act(async () => {
        vi.advanceTimersByTime(120)
      })
      expect(texts(tree)).not.toContain('合并 feature 分支')
      await act(async () => {
        vi.advanceTimersByTime(380)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
    } finally {
      vi.useRealTimers()
    }
  })

  it('悬停弹出延时可在插件详情页配置，改动即时生效', async () => {
    vi.stubGlobal('fetch', stubFetch())
    vi.useFakeTimers()
    try {
      setHoverDelay(1000)
      let tree!: ReactTestRenderer
      await act(async () => {
        tree = renderBody('/workspace')
      })
      const row = () =>
        tree.root.findAll(
          (node: ReactTestInstance) =>
            node.props['aria-expanded'] !== undefined && typeof node.props.onMouseEnter === 'function',
        )[0]!
      await act(async () => {
        row().props.onMouseEnter({
          currentTarget: { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) },
          clientX: 100,
        })
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      // 默认 500ms 已过，配置的 1000ms 未到：不弹
      expect(texts(tree)).not.toContain('合并 feature 分支')
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(texts(tree)).toContain('合并 feature 分支')
    } finally {
      vi.useRealTimers()
      setHoverDelay(DEFAULT_HOVER_DELAY_MS)
    }
  })

  it('插件详情页配置面板：编辑后经保存写入共享 store，覆盖徽标与恢复默认，非法输入禁用保存', async () => {
    let tree!: ReactTestRenderer
    try {
      await act(async () => {
        tree = create(<ConfigSection {...({} as ComponentProps<typeof ConfigSection>)} t={t} />)
      })
      // id 同时出现在外层 SettingsValueField 与内层 input 上，须按元素类型过滤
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
      expect(texts(tree)).not.toContain(t('config.overridden'))
      // 编辑为 300（与默认不同）：保存前不落库，右上出现覆盖徽标与恢复默认
      await act(async () => {
        input().props.onChange({ target: { value: '300' } })
      })
      expect(getHoverDelay()).toBe(DEFAULT_HOVER_DELAY_MS)
      expect(texts(tree)).toContain(t('config.overridden'))
      expect(save().props.disabled).toBe(false)
      // 恢复默认：只暂存回默认值，保存禁用、徽标消失，store 未动
      await act(async () => {
        buttonWith(t('config.resetDefault')).props.onClick()
      })
      expect(input().props.value).toBe(String(DEFAULT_HOVER_DELAY_MS))
      expect(getHoverDelay()).toBe(DEFAULT_HOVER_DELAY_MS)
      expect(save().props.disabled).toBe(true)
      expect(texts(tree)).not.toContain(t('config.overridden'))
      // 重新编辑并保存：写入 store 并回显，已存值 ≠ 默认 → 徽标常驻
      await act(async () => {
        input().props.onChange({ target: { value: '300' } })
      })
      await act(async () => {
        save().props.onClick()
      })
      expect(getHoverDelay()).toBe(300)
      expect(input().props.value).toBe('300')
      expect(save().props.disabled).toBe(true)
      expect(texts(tree)).toContain(t('config.overridden'))
      // 越界输入：下方说明行换成错误信息（不额外加行），输入框标红，保存禁用，徽标消失
      await act(async () => {
        input().props.onChange({ target: { value: '9999' } })
      })
      expect(input().props['aria-invalid']).toBe(true)
      expect(texts(tree)).toContain(t('config.invalid'))
      expect(texts(tree)).not.toContain(t('config.hoverDelayHint'))
      expect(texts(tree)).not.toContain(t('config.overridden'))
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
      // 默认：会话视图开、右侧栏关；会话视图是唯一开启处 → 禁用并说明原因
      expect(switchWith(t('config.placementViewTab')).props['aria-checked']).toBe(true)
      expect(switchWith(t('config.placementViewTab')).props.disabled).toBe(true)
      expect(switchWith(t('config.placementViewTab')).props.title).toBe(t('config.placementKeepOne'))
      expect(switchWith(t('config.placementSidebar')).props['aria-checked']).toBe(false)
      expect(switchWith(t('config.placementSidebar')).props.disabled).toBe(false)
      expect(switchWith(t('config.placementSidebar')).props.title).toBeUndefined()
      // 打开右侧栏：即时写入 store，两处都开后会话视图开关解锁
      await act(async () => {
        switchWith(t('config.placementSidebar')).props.onClick()
      })
      expect(getPlacement()).toEqual({ sidebar: true, viewTab: true })
      expect(switchWith(t('config.placementViewTab')).props.disabled).toBe(false)
      expect(switchWith(t('config.placementViewTab')).props.title).toBeUndefined()
      // 关闭会话视图：右侧栏成为唯一开启处 → 右侧栏开关禁用并说明原因
      await act(async () => {
        switchWith(t('config.placementViewTab')).props.onClick()
      })
      expect(getPlacement()).toEqual({ sidebar: true, viewTab: false })
      expect(switchWith(t('config.placementSidebar')).props.disabled).toBe(true)
      expect(switchWith(t('config.placementSidebar')).props.title).toBe(t('config.placementKeepOne'))
      expect(switchWith(t('config.placementViewTab')).props.disabled).toBe(false)
    } finally {
      setPlacement(DEFAULT_PLACEMENT)
    }
  })

  it('插件详情页配置面板：「文件清单」下拉默认平铺，选树状即时落库', async () => {
    setFileLayout(DEFAULT_FILE_LAYOUT)
    let tree!: ReactTestRenderer
    try {
      await act(async () => {
        tree = create(<ConfigSection {...({} as ComponentProps<typeof ConfigSection>)} t={t} />)
      })
      const select = () => tree.root.findByProps({ 'aria-label': t('config.fileLayout') })
      expect(getFileLayout()).toBe('flat')
      expect(texts(select())).toEqual([t('config.fileLayoutFlat')])
      await act(async () => {
        select().props.onClick()
      })
      expect(
        tree.root
          .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
          .map((node) => node.props['data-item']),
      ).toEqual(['flat', 'tree'])
      await act(async () => {
        tree.root.findByProps({ 'data-item': 'tree' }).props.onClick()
      })
      expect(getFileLayout()).toBe('tree')
      expect(texts(select())).toEqual([t('config.fileLayoutTree')])
    } finally {
      setFileLayout(DEFAULT_FILE_LAYOUT)
    }
  })

  it('conventional 主题出类型徽标（feat 蓝、fix 绿），非规范主题不出；合并提交带合并图标', async () => {
    const commit = (hash: string, subject: string, parents: string[]): GitLog['commits'][number] => ({
      hash,
      parents,
      authorName: 'Li Lei',
      authorEmail: 'lilei@example.com',
      timestamp: 1_700_000_000,
      subject,
      body: '',
      branches: [],
      remotes: [],
      tags: [],
    })
    vi.stubGlobal(
      'fetch',
      stubFetch({
        log: {
          truncated: false,
          commits: [
            commit('d' + '0'.repeat(39), 'feat: add panel', ['c' + '0'.repeat(39), 'b' + '0'.repeat(39)]),
            commit('c' + '0'.repeat(39), 'fix(git): parse status', ['a' + '0'.repeat(39)]),
            commit('b' + '0'.repeat(39), 'plain subject', ['a' + '0'.repeat(39)]),
            commit('a' + '0'.repeat(39), 'init', []),
          ],
        },
      }),
    )
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const badges = tree.root.findAll(
      (node: ReactTestInstance) =>
        node.props['data-tone'] !== undefined && node.props['aria-hidden'] === undefined,
    )
    expect(badges.map((node) => [texts(node)[0], node.props['data-tone']])).toEqual([
      ['feat', 'info'],
      ['fix', 'success'],
    ])
    // 唯一二父提交带合并图标
    expect(tree.root.findAll((node: ReactTestInstance) => node.props.viewBox === '0 0 16 16')).toHaveLength(1)
  })

  it('工作区节点：有变更时列出文件数、冲突与领先落后，展开后按两列状态字母显示；HEAD 行接入纵线', async () => {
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
    // 展开工作区节点：平铺完整路径 + 两列状态字母
    const node = tree.root.findByProps({ 'data-working-tree': '' })
    expect(node.props.role).toBe('button')
    await act(async () => {
      node.props.onClick({})
    })
    const expanded = texts(tree)
    expect(textContent(tree.root.findByProps({ title: 'src/a.ts' }))).toBe('src/a.ts')
    expect(textContent(tree.root.findByProps({ title: 'renamed.txt' }))).toBe('old.txt → renamed.txt')
    expect(expanded).toContain(' M')
    expect(expanded).toContain('??')
    expect(expanded).toContain('UU')
    expect(expanded).toContain('R ')
    // 首个提交行多一条从行顶进入的竖线：strip 内路径数 = 穿越线 + 进线 + 出线 + 1（提交点不计）
    const headRow = tree.root.findByProps({ 'data-hash': HEAD_HASH })
    const strip = headRow.findByType('svg')
    const paths = strip.findAll((n: ReactTestInstance) => n.type === 'path')
    // 夹具首行：无穿越、无进线、一条出线（首父）→ 加上接入纵线共 2 条
    expect(paths).toHaveLength(2)
  })

  it('搜索输入即时回显、停顿 200ms 后才按主题 / 作者 / 哈希过滤；引用选择器按引用过滤且换仓即失效；页脚标出匹配数；可一键清除', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', stubFetch())
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const rows = () =>
      tree.root.findAll(
        (node: ReactTestInstance) =>
          node.props['data-hash'] !== undefined && node.props['aria-expanded'] !== undefined,
      )
    const search = () => tree.root.findByProps({ 'aria-label': t('search.placeholder') })
    const refSelect = () => tree.root.findByProps({ 'aria-label': t('filter.refLabel') })
    const items = () =>
      tree.root
        .findAll((node: ReactTestInstance) => node.props['data-item'] !== undefined)
        .map((node) => node.props['data-item'])
    // 输入（渲染后防抖计时器才排上）再推进过防抖窗口
    const type = async (value: string) => {
      await act(async () => {
        search().props.onChange({ target: { value } })
      })
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
    }
    const pick = async (id: string) => {
      await act(async () => {
        refSelect().props.onClick()
      })
      await act(async () => {
        tree.root.findByProps({ 'data-item': id }).props.onClick()
      })
    }
    expect(rows()).toHaveLength(3)
    // 输入即时回显，但过滤等停顿满 200ms
    await act(async () => {
      search().props.onChange({ target: { value: 'Han' } })
    })
    expect(search().props.value).toBe('Han')
    expect(rows()).toHaveLength(3)
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(rows()).toHaveLength(1)
    expect(texts(tree)).toContain('add feature')
    expect(texts(tree)).toContain(t('log.filtered', { shown: 1, total: 3 }))
    // 连续输入只按最后一次的值过滤：中途改值重新计时，旧值的计时器被取消
    await act(async () => {
      search().props.onChange({ target: { value: HEAD_HASH.slice(0, 5) } })
    })
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    await act(async () => {
      search().props.onChange({ target: { value: 'init' } })
    })
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    // 旧计时器已取消、新计时器未到：仍是上一次的过滤结果
    expect(rows()).toHaveLength(1)
    expect(texts(tree)).toContain('add feature')
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(rows()).toHaveLength(1)
    expect(texts(tree)).toContain('init')
    expect(texts(tree)).not.toContain('add feature')
    await type('')
    expect(rows()).toHaveLength(3)
    // 引用选择器：未筛选时锚点显示当前分支；菜单首项「全部提交」，其后分「分支」（本地在前、当前分支
    // 置顶带「当前」标记；远端在后）与「标签」两组，组前各一条分隔线
    expect(texts(refSelect())).toEqual(['main'])
    await act(async () => {
      refSelect().props.onClick()
    })
    expect(items()).toEqual(['', 'branch/main', 'remote/origin/main', 'tag/v1.0.0'])
    const menuEntries = (tree.root.findByProps({ 'data-menu': '' }).children as ReactTestInstance[]).map(
      (node) => node.props['data-item'] ?? node.props['data-label'] ?? 'sep',
    )
    expect(menuEntries).toEqual([
      '',
      'sep',
      t('filter.groupBranches'),
      'branch/main',
      'remote/origin/main',
      'sep',
      t('filter.groupTags'),
      'tag/v1.0.0',
    ])
    expect(texts(tree.root.findByProps({ 'data-item': 'branch/main' }))).toEqual([
      `main · ${t('branch.current')}`,
    ])
    await act(async () => {
      tree.root.findByProps({ 'data-item': 'branch/main' }).props.onClick()
    })
    expect(rows()).toHaveLength(1)
    expect(texts(tree)).toContain('merge feature')
    // 选标签：锚点显示所选引用；选回「全部提交」恢复
    await pick('tag/v1.0.0')
    expect(texts(refSelect())).toEqual(['v1.0.0'])
    expect(rows()).toHaveLength(1)
    expect(texts(tree)).toContain('add feature')
    await pick('')
    expect(rows()).toHaveLength(3)
    expect(texts(refSelect())).toEqual(['main'])
    // 换仓：引用筛选随仓失效（锚点显示新仓库的 detached 身份），搜索词保留
    await type('feature')
    await pick('tag/v1.0.0')
    expect(rows()).toHaveLength(1)
    await act(async () => {
      tree.root.findByProps({ 'aria-label': t('repo.select') }).props.onClick()
    })
    await act(async () => {
      tree.root.findByProps({ 'data-item': '/workspace/beta' }).props.onClick()
    })
    expect(texts(refSelect())).toEqual([t('branch.detached', { hash: 'abc1234' })])
    expect(rows()).toHaveLength(2)
    // 无匹配：提示 + 清除筛选（清除同样经防抖）
    await type('zzz')
    expect(rows()).toHaveLength(0)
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
    expect(rows()).toHaveLength(3)
    vi.useRealTimers()
  })

  it('工作区状态读取失败只提示，不影响提交图', async () => {
    vi.stubGlobal('fetch', stubFetch({ status: { error: 'git 不可用' } }))
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    expect(texts(tree)).toContain(t('wt.failed', { error: 'git 不可用' }))
    expect(texts(tree)).toContain('merge feature')
  })

  it('扫描截断与空提交分别给出提示', async () => {
    vi.stubGlobal(
      'fetch',
      stubFetch({ scan: { ...scanOf(['alpha']), truncated: true }, log: { commits: [], truncated: true } }),
    )
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = renderBody('/workspace')
    })
    const visible = texts(tree)
    expect(visible).toContain(t('scan.truncated'))
    expect(visible).toContain(t('log.empty'))
  })
})
