import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountProviderWire, AccountWire, AuthSequencedEvent } from '../src/accounts/wire'
import { AddAccountDialog } from '../src/client/AddAccountDialog'
import { AccountsSection } from '../src/client/AccountsSection'
import type { AccountsSectionProps } from '../src/client/contract'
import { activePromptOf, selectValueOf } from '../src/client/contract'
import { messageText, providerName, type PanelMessage } from '../src/client/locales'
import { SignInDialog } from '../src/client/SignInDialog'
import type { AccountStore, AccountsState } from '../src/client/store'
import { makeT } from './i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, disabled }: { children?: React.ReactNode; disabled?: boolean }) => (
    <button disabled={disabled}>{children}</button>
  ),
  Input: (props: { value?: string; type?: string; placeholder?: string }) => (
    <input value={props.value} type={props.type} placeholder={props.placeholder} readOnly />
  ),
  StateDot: () => <span data-dot="" />,
}))

vi.mock('@dsh-plugins/client-ui', () => ({
  Panel: (props: {
    title: React.ReactNode
    subtitle?: React.ReactNode
    headerExtra?: React.ReactNode
    children?: React.ReactNode
  }) => (
    <section>
      <h2>{props.title}</h2>
      <p>{props.subtitle}</p>
      {props.headerExtra}
      {props.children}
    </section>
  ),
  // ExpandableCard 的桩：行头做成切换按钮，展开体只在 open 时渲染——与共享组件的契约一致。
  CardList: (props: {
    items: readonly unknown[]
    getKey(item: unknown): string
    renderCard(item: unknown): {
      open: boolean
      onToggle(): void
      title: string
      meta?: string
      pills: { text: string; title?: string }[]
      error?: string
      actions: React.ReactNode
      children?: React.ReactNode
    }
    empty?: React.ReactNode
  }) => (
    <div>
      {props.items.length === 0
        ? props.empty
        : props.items.map((item) => {
            const card = props.renderCard(item)
            return (
              <article key={props.getKey(item)} data-open={card.open ? 'true' : 'false'}>
                <h4>
                  <button type="button" data-toggle="" onClick={card.onToggle}>
                    {card.title}
                  </button>
                </h4>
                {card.meta}
                {card.pills.map((pill) => (
                  <span key={pill.text} title={pill.title}>
                    {pill.text}
                  </span>
                ))}
                {card.error}
                {card.actions}
                {card.open ? card.children : null}
              </article>
            )
          })}
    </div>
  ),
  ModelTable: (props: {
    rows: {
      name: string
      id: string
      ctx?: number
      out?: number
      input?: readonly string[]
      reasoning: string
    }[]
  }) => (
    <table>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.id}>
            <td>{row.name}</td>
            <td>{row.id}</td>
            <td>{row.ctx}</td>
            <td>{row.out}</td>
            <td>{row.input?.join('+')}</td>
            <td>{row.reasoning}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ),
  ConfirmDialog: (props: { title: string; body: React.ReactNode; confirmLabel: string }) => (
    <div role="alertdialog">
      <h3>{props.title}</h3>
      <p>{props.body}</p>
      {props.confirmLabel}
    </div>
  ),
  Dialog: (props: { title: React.ReactNode; children?: React.ReactNode; actions?: React.ReactNode }) => (
    <div role="dialog">
      <h3>{props.title}</h3>
      {props.children}
      {props.actions}
    </div>
  ),
  SelectField: (props: {
    label: React.ReactNode
    value: string
    options: { value: string; label: string }[]
  }) => (
    <label>
      {props.label}
      <select value={props.value}>
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ),
  TextField: (props: {
    label: React.ReactNode
    value: string
    hint?: React.ReactNode
    error?: React.ReactNode
  }) => (
    <label>
      {props.label}
      <input value={props.value} />
      {props.hint}
      {props.error}
    </label>
  ),
  fieldInputCls: () => '',
}))

const COPILOT: AccountProviderWire = {
  id: 'github-copilot',
  kind: 'oauth',
  loginLabel: 'Sign in to GitHub Copilot',
}
const ZHIPU: AccountProviderWire = { id: 'zai-coding-cn', kind: 'zcode', loginLabel: 'Z.AI Coding CN' }

const MODEL = {
  id: 'mai-code-2',
  name: 'MAI Code 2',
  contextWindow: 1_050_000,
  maxTokens: 128_000,
  input: ['text', 'image'],
  levels: ['low', 'medium', 'high'],
}
const PLAIN_MODEL = {
  ...MODEL,
  id: 'gpt-6.2-sol',
  name: 'GPT-6.2 Sol',
  contextWindow: 1_050_000,
  maxTokens: 128_000,
  input: ['text'],
  levels: [],
}

function account(overrides: Partial<AccountWire> = {}): AccountWire {
  return {
    key: 'github-copilot',
    provider: 'github-copilot',
    label: undefined,
    error: undefined,
    models: [MODEL, PLAIN_MODEL],
    degraded: undefined,
    profile: undefined,
    ...overrides,
  }
}

const READY: AccountsState = {
  status: 'ready',
  runtime: { ok: true },
  providers: [COPILOT, ZHIPU],
  accounts: [],
  attempt: null,
  busyKey: null,
  error: null,
}

function sectionProps(state: AccountsState, active: 'zh' | 'en' = 'zh'): AccountsSectionProps {
  const names = new Map(
    state.accounts.map((entry) => [
      entry.key,
      entry.label === undefined ? 'GitHub Copilot' : `GitHub Copilot · ${entry.label}`,
    ]),
  )
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => state,
    displayNameOf: (key: string) => names.get(key),
    signIn: vi.fn(),
    refreshModels: vi.fn(),
    addAccount: vi.fn(),
    signOut: vi.fn(),
    answer: vi.fn(),
    decline: vi.fn(),
    cancelSignIn: vi.fn(),
  } as unknown as AccountStore
  return {
    t: makeT(active),
    store,
    locale: { getLocale: () => ({ active }) } as unknown as LocaleRuntime,
  } as AccountsSectionProps
}

function section(state: AccountsState, active: 'zh' | 'en' = 'zh') {
  return renderToStaticMarkup(<AccountsSection {...sectionProps(state, active)} />)
}

function signIn(
  events: readonly AuthSequencedEvent[],
  provider: AccountProviderWire | undefined = COPILOT,
  active: 'zh' | 'en' = 'zh',
) {
  return renderToStaticMarkup(
    <SignInDialog
      attempt={{ key: 'github-copilot', provider: provider?.id ?? '', events, running: true }}
      provider={provider}
      name="GitHub Copilot"
      t={makeT(active)}
      onAnswer={vi.fn()}
      onDecline={vi.fn()}
      onCancel={vi.fn()}
    />,
  )
}

describe('AccountsSection', () => {
  it('运行时不可用：给出原因，添加入口禁用', () => {
    const html = section({ ...READY, runtime: { ok: false, reason: '宿主缺少 llm 服务' } })
    expect(html).toContain('账号运行时不可用：宿主缺少 llm 服务')
    expect(html).toMatch(/<button disabled="">添加账号<\/button>/)
  })

  it('加载中、空列表、接口不可达、操作失败各自有常驻文案', () => {
    expect(section({ ...READY, status: 'loading' })).toContain('正在读取账号…')
    expect(section(READY)).toContain('还没有登录任何账号')
    expect(section({ ...READY, status: 'error' })).toContain('账号接口不可达')
    expect(
      section({ ...READY, error: { key: 'notice.signOutFailed', params: { detail: 'record locked' } } }),
    ).toContain('退出登录失败：record locked')
    expect(section({ ...READY, error: { text: '账号「x」不存在' } })).toContain('账号「x」不存在')
    expect(section({ ...READY, runtime: { ok: false, reason: '' } })).toContain('账号运行时不可用</div>')
  })

  it('账号行：展示名、登录身份、模型数、冲突原因和三个操作；正常状态没有来源标签', () => {
    const html = section({
      ...READY,
      accounts: [
        account({ profile: { name: '张三' } }),
        account({ key: 'github-copilot-work', label: 'work', models: undefined }),
        account({ key: 'openrouter', provider: 'openrouter', models: [MODEL, PLAIN_MODEL, MODEL] }),
        account({
          key: 'zai-coding-cn',
          provider: 'zai-coding-cn',
          error: '路由键已被其他适配器占用（如同名的手填 Provider），请先删除或改名',
        }),
      ],
    })
    expect(html).toContain('<h4><button type="button" data-toggle="">GitHub Copilot</button></h4>')
    expect(html).toContain('已登录：张三')
    expect(html).toContain('<span>2 个模型</span>')
    expect(html).toContain('<h4><button type="button" data-toggle="">GitHub Copilot · work</button></h4>')
    expect(html).toContain('<span>正在加载模型…</span>')
    expect(html).toContain('<span>3 个模型</span>')
    expect(html).toContain('路由键已被其他适配器占用（如同名的手填 Provider），请先删除或改名')
    expect(html.match(/重新登录/g)).toHaveLength(4)
    expect(html).toContain('刷新模型')
    expect(html).toContain('退出登录')
    // 收起状态不渲染模型表。
    expect(html).not.toContain('<table')
    for (const label of ['实时清单', '内置目录', 'models.dev 目录不可用']) expect(html).not.toContain(label)
  })

  it('目录不可用时以警示胶囊说明，悬停给原因', () => {
    const degraded = section({
      ...READY,
      accounts: [
        account({ degraded: { code: 'catalog_unavailable', detail: 'models.dev 返回 HTTP 503' } }),
        account({ key: 'xai', provider: 'xai', degraded: { code: 'catalog_empty', detail: undefined } }),
      ],
    })
    expect(degraded).toContain(
      '<span title="models.dev 返回 HTTP 503">models.dev 目录不可用，暂用内置目录</span>',
    )
    expect(degraded).toContain('<span>models.dev 目录里没有可用的对话模型，暂用内置目录</span>')
    expect(
      section(
        {
          ...READY,
          accounts: [
            account({ degraded: { code: 'catalog_unavailable', detail: 'models.dev 返回 HTTP 503' } }),
          ],
        },
        'en',
      ),
    ).toContain(
      '<span title="models.dev 返回 HTTP 503">models.dev catalog unavailable; showing the built-in catalog</span>',
    )
  })

  it('英文词典跟随宿主语言', () => {
    const html = section({ ...READY, accounts: [account()] }, 'en')
    expect(html).toContain('Subscription accounts')
    expect(html).toContain('2 models')
  })

  describe('展开', () => {
    let renderer: ReactTestRenderer | undefined
    afterEach(() => {
      act(() => renderer?.unmount())
      renderer = undefined
    })

    const toggles = () =>
      renderer?.root.findAll((node) => node.type === 'button' && node.props['data-toggle'] === '') ?? []
    const articles = () => renderer?.root.findAllByType('article') ?? []
    const cells = (row: ReactTestInstance) => row.findAllByType('td').map((cell) => cell.props.children)
    const rows = () => renderer?.root.findAllByType('tr').map(cells) ?? []

    it('点击行头展开模型表、再点收起；每个模型的名称 / ID / 容量 / 输入 / 推理档位各占一格', () => {
      act(() => {
        renderer = create(<AccountsSection {...sectionProps({ ...READY, accounts: [account()] })} />)
      })
      expect(toggles().map((button) => button.props.children)).toEqual(['GitHub Copilot'])
      expect(rows()).toEqual([])
      act(() => toggles()[0]?.props.onClick())
      expect(articles()[0]?.props['data-open']).toBe('true')
      expect(rows()).toEqual([
        ['MAI Code 2', 'mai-code-2', 1_050_000, 128_000, 'text+image', 'low / medium / high'],
        ['GPT-6.2 Sol', 'gpt-6.2-sol', 1_050_000, 128_000, 'text', '—'],
      ])
      act(() => toggles()[0]?.props.onClick())
      expect(articles()[0]?.props['data-open']).toBe('false')
      expect(rows()).toEqual([])
    })

    it('各账号的展开状态互相独立，目录刷新后保持；清单未加载的展开体是加载提示', () => {
      const state: AccountsState = {
        ...READY,
        accounts: [account(), account({ key: 'github-copilot-work', label: 'work', models: undefined })],
      }
      act(() => {
        renderer = create(<AccountsSection {...sectionProps(state)} />)
      })
      act(() => toggles()[1]?.props.onClick())
      expect(articles().map((article) => article.props['data-open'])).toEqual(['false', 'true'])
      expect(
        articles()[1]
          ?.findAllByType('div')
          .map((div) => div.props.children),
      ).toEqual(['正在加载模型…'])
      // 刷新目录后行序颠倒：work 仍展开，首个账号仍收起。
      act(() => {
        renderer?.update(
          <AccountsSection
            {...sectionProps({ ...state, accounts: [state.accounts[1], state.accounts[0]] })}
          />,
        )
      })
      expect(articles().map((article) => article.props['data-open'])).toEqual(['true', 'false'])
      expect(toggles().map((button) => button.props.children)).toEqual([
        'GitHub Copilot · work',
        'GitHub Copilot',
      ])
    })
  })
})

describe('SignInDialog', () => {
  it('智谱登录：固定提示 + 授权链接，不显示 Host 的中文说明', () => {
    const html = signIn(
      [
        {
          kind: 'notice',
          message: '打开此页面完成智谱授权',
          url: 'https://zcode.z.ai/oauth/authorize?state=s',
          seq: 1,
        },
      ],
      ZHIPU,
    )
    expect(html).toContain('在浏览器里登录智谱并完成授权，完成后此窗口自动关闭。')
    expect(html).not.toContain('打开此页面完成智谱授权')
    expect(html).toContain('href="https://zcode.z.ai/oauth/authorize?state=s"')
    expect(html).toContain('取消登录')
  })

  it('OAuth 登录：等待提示 + Provider 自带说明原样展示', () => {
    const html = signIn([
      {
        kind: 'notice',
        message: 'Open github.com/login/device',
        url: 'https://github.com/login/device',
        seq: 1,
      },
    ])
    expect(html).toContain('正在等待浏览器中完成授权…')
    expect(html).toContain('Open github.com/login/device')
  })

  it('Host 补的默认提示按词典渲染：打开链接、输入设备码', () => {
    const html = signIn([
      { kind: 'notice', message: '打开此页面完成登录', url: 'https://a.test', hint: 'openLink', seq: 1 },
      {
        kind: 'notice',
        message: '在验证页面输入此设备码完成登录',
        url: 'https://d.test',
        code: 'ABCD-1234',
        hint: 'enterCode',
        seq: 2,
      },
    ])
    expect(html).toContain('没有自动打开时，请手动打开：')
    expect(html).toContain('在验证页面输入此设备码：')
    expect(html).not.toContain('打开此页面完成登录')
    expect(html).toMatch(/<code[^>]*>ABCD-1234<\/code>/)
    expect(
      signIn(
        [{ kind: 'notice', message: 'x', url: 'https://a.test', hint: 'openLink', seq: 1 }],
        COPILOT,
        'en',
      ),
    ).toMatch(/open this link:/)
  })

  it('待应答的问题：文本 / 密码 / 选择三种输入，应答后消失', () => {
    const text = signIn([
      {
        kind: 'prompt',
        promptId: 1,
        prompt: { kind: 'text', message: '粘贴授权码', placeholder: 'code' },
        seq: 1,
      },
    ])
    expect(text).toMatch(/<div[^>]*>粘贴授权码<\/div>/)
    expect(text).toContain('type="text"')
    expect(text).toContain('placeholder="code"')
    expect(text).toContain('<button>提交</button><button>拒绝</button>')
    expect(
      signIn([{ kind: 'prompt', promptId: 1, prompt: { kind: 'secret', message: '输入密钥' }, seq: 1 }]),
    ).toContain('type="password"')
    const select = signIn([
      {
        kind: 'prompt',
        promptId: 1,
        prompt: {
          kind: 'select',
          message: '选账号',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
        },
        seq: 1,
      },
    ])
    expect(select).toMatch(/<option[^>]*value="a"[^>]*>A<\/option><option[^>]*value="b"[^>]*>B<\/option>/)
    expect(
      signIn([
        { kind: 'prompt', promptId: 1, prompt: { kind: 'text', message: 'x' }, seq: 1 },
        { kind: 'answered', promptId: 1, seq: 2 },
      ]),
    ).not.toMatch(/<div[^>]*>x<\/div>/)
  })
})

describe('AddAccountDialog', () => {
  it('Provider 名称按宿主语言，登录说明按账号来源', () => {
    const render = (active: 'zh' | 'en') =>
      renderToStaticMarkup(
        <AddAccountDialog
          providers={[ZHIPU, COPILOT]}
          active={active}
          t={makeT(active)}
          onAdd={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    const zh = render('zh')
    expect(zh).toContain('智谱 GLM Coding Plan')
    expect(zh).toContain('GitHub Copilot')
    expect(zh).toContain('将打开浏览器完成智谱授权，授权后自动回到这里。')
    expect(render('en')).toContain('Zhipu GLM Coding Plan')
  })
})

describe('contract', () => {
  const prompt = (promptId: number, seq: number): AuthSequencedEvent => ({
    kind: 'prompt',
    promptId,
    prompt: { kind: 'text', message: 'x' },
    seq,
  })

  it('未应答问题 = 最后一条 prompt 之后没有同 id 的 answered / withdrawn', () => {
    expect(activePromptOf([prompt(1, 1)])).toMatchObject({ promptId: 1 })
    expect(activePromptOf([prompt(1, 1), { kind: 'answered', promptId: 1, seq: 2 }])).toBeUndefined()
    expect(activePromptOf([prompt(1, 1), { kind: 'withdrawn', promptId: 1, seq: 2 }])).toBeUndefined()
    expect(
      activePromptOf([prompt(1, 1), { kind: 'answered', promptId: 1, seq: 2 }, prompt(2, 3)]),
    ).toMatchObject({ promptId: 2 })
    expect(activePromptOf([])).toBeUndefined()
  })

  it('选择题草稿回退到首项', () => {
    const options = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]
    expect(selectValueOf({ kind: 'select', message: '?', options }, 'b')).toBe('b')
    expect(selectValueOf({ kind: 'select', message: '?', options }, 'zzz')).toBe('a')
    expect(selectValueOf({ kind: 'select', message: '?' }, '')).toBe('')
  })
})

describe('词典', () => {
  it('Provider 展示名：已收录的按宿主语言，其余回退 Host 给的名称', () => {
    expect(providerName('zai-coding-cn', 'fallback', 'ZH')).toBe('智谱 GLM Coding Plan')
    expect(providerName('anthropic', 'fallback', 'en')).toBe('Claude Pro/Max')
    expect(providerName('nope', 'Fallback', 'zh')).toBe('Fallback')
  })

  it('消息描述子：key 走词典插值，text 原样', () => {
    const t = makeT('zh')
    const keyed: PanelMessage = { key: 'notice.modelsRefreshed', params: { name: 'Copilot' } }
    expect(messageText(keyed, t)).toBe('已刷新 Copilot 的模型清单')
    expect(messageText({ text: 'raw' }, t)).toBe('raw')
  })
})
