import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountProviderWire, AccountWire, AuthSequencedEvent } from '../src/accounts/wire'
import { AddAccountDialog } from '../src/client/AddAccountDialog'
import { AccountsContent, type AccountsContentProps } from '../src/client/AccountsContent'
import { AccountsPanelPage, type AccountsPanelPageProps } from '../src/client/AccountsPanelPage'
import { activePromptOf, selectValueOf } from '../src/client/contract'
import { messageText, type PanelMessage } from '../src/client/locales'
import { SignInDialog } from '../src/client/SignInDialog'
import type { AccountStore, AccountsState } from '../src/client/store'
import { makeT } from './i18n'

const clipboardCopies = vi.hoisted(() => ({ values: [] as string[] }))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: (props: {
    children?: React.ReactNode
    disabled?: boolean
    onClick?: () => void
    'aria-label'?: string
    variant?: string
    size?: string
    className?: string
    icon?: React.ReactNode
  }) => (
    <button disabled={props.disabled} onClick={props.onClick} aria-label={props['aria-label']}>
      {props.children}
    </button>
  ),
  Input: (props: { value?: string; type?: string; placeholder?: string }) => (
    <input value={props.value} type={props.type} placeholder={props.placeholder} readOnly />
  ),
  StateDot: () => <span data-dot="" />,
  IconCheckOutlineRegular: () => null,
  IconCopyOutlineRegular: () => null,
  IconGlobeOutlineRegular: () => null,
  IconLinkOutlineRegular: () => null,
  IconRightUpOutlineRegular: () => null,
  IconShieldOutlineRegular: () => null,
  useClipboardCopy: (text: string) => {
    clipboardCopies.values.push(text)
    return { copied: false, onCopy: vi.fn() }
  },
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
  PanelPage: (props: {
    title: React.ReactNode
    subtitle?: React.ReactNode
    actions?: React.ReactNode
    children?: React.ReactNode
  }) => (
    <div>
      <h1>{props.title}</h1>
      <p>{props.subtitle}</p>
      {props.actions}
      {props.children}
    </div>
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
      badge?: string
      action?: React.ReactNode
    }[]
  }) => (
    <table>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.id}>
            <td>
              {row.badge ? (
                <>
                  <span>{row.name}</span>
                  <span data-badge="">{row.badge}</span>
                </>
              ) : (
                row.name
              )}
            </td>
            <td>{row.id}</td>
            <td>{row.ctx}</td>
            <td>{row.out}</td>
            <td>{row.input?.join('+')}</td>
            <td>{row.reasoning}</td>
            {row.action ? <td>{row.action}</td> : null}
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
  // SignInDialog 的选择题走 MenuSelect：静态桩只渲染锚点按钮（回退显示当前项文案）。
  MenuSelect: (props: {
    label: string
    value: string
    options: readonly { value: string; label: string }[]
  }) => (
    <button type="button" aria-label={props.label} aria-haspopup="menu">
      {props.options.find((option) => option.value === props.value)?.label ?? props.value}
    </button>
  ),
  // SelectField 的 MenuSelect 桩：锚点显示当前项文案，选项行平铺——对齐共享组件
  // 的展开态契约（锚点带可访问名，行按钮以 data-item 标识）。
  SelectField: (props: { label: string; value: string; options: { value: string; label: string }[] }) => (
    <span>
      {props.label}
      <button type="button" aria-label={props.label} aria-haspopup="menu">
        {props.options.find((option) => option.value === props.value)?.label ?? props.value}
      </button>
      {props.options.map((option) => (
        <button key={option.value} data-item={option.value}>
          {option.label}
        </button>
      ))}
    </span>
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
  name: 'GitHub Copilot',
  usage: true,
}
const ZHIPU: AccountProviderWire = {
  id: 'zai-coding-cn',
  kind: 'zcode',
  name: '智谱 GLM Coding Plan',
  usage: true,
}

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
    displayName: 'GitHub Copilot',
    suffix: undefined,
    error: undefined,
    models: [MODEL, PLAIN_MODEL],
    degraded: undefined,
    hiddenModels: [],
    hiddenRevision: 0,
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
  hiddenBusy: null,
  error: null,
}

function sectionProps(state: AccountsState, active: 'zh' | 'en' = 'zh'): AccountsContentProps {
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => state,
    displayNameOf: (key: string) => state.accounts.find((entry) => entry.key === key)?.displayName,
    signIn: vi.fn(),
    refreshModels: vi.fn(),
    addAccount: vi.fn(),
    signOut: vi.fn(),
    answer: vi.fn(),
    decline: vi.fn(),
    cancelSignIn: vi.fn(),
  } as unknown as AccountStore
  return { t: makeT(active), store, addOpen: false, onAddOpenChange: vi.fn() } as AccountsContentProps
}

function section(state: AccountsState, active: 'zh' | 'en' = 'zh') {
  return renderToStaticMarkup(<AccountsContent {...sectionProps(state, active)} />)
}

function panelPageProps(state: AccountsState, active: 'zh' | 'en' = 'zh'): AccountsPanelPageProps {
  return sectionProps(state, active) as unknown as AccountsPanelPageProps
}

describe('AccountsPanelPage', () => {
  it('全局面板页：页头标题、说明与添加入口；主体列出账号卡片', () => {
    const html = renderToStaticMarkup(
      <AccountsPanelPage {...panelPageProps({ ...READY, accounts: [account()] })} />,
    )
    expect(html).toContain('<h1>订阅账号</h1>')
    expect(html).toContain('<button>添加账号</button>')
    expect(html).toContain('<article')
  })

  it('运行时不可用：页头添加入口禁用，主体给出原因', () => {
    const html = renderToStaticMarkup(
      <AccountsPanelPage
        {...panelPageProps({ ...READY, runtime: { ok: false, reason: '宿主缺少 llm 服务' } })}
      />,
    )
    expect(html).toContain('宿主缺少 llm 服务')
    expect(html).toContain('disabled=""')
  })
})

function signIn(
  events: readonly AuthSequencedEvent[],
  provider: AccountProviderWire | undefined = COPILOT,
  active: 'zh' | 'en' = 'zh',
) {
  return renderToStaticMarkup(
    <SignInDialog
      attempt={{
        key: 'github-copilot',
        provider: provider?.id ?? '',
        name: 'GitHub Copilot',
        events,
        running: true,
      }}
      provider={provider}
      name="GitHub Copilot"
      t={makeT(active)}
      onAnswer={vi.fn()}
      onDecline={vi.fn()}
      onCancel={vi.fn()}
    />,
  )
}

describe('AccountsContent', () => {
  it('运行时不可用：主体给出原因', () => {
    const html = section({ ...READY, runtime: { ok: false, reason: '宿主缺少 llm 服务' } })
    expect(html).toContain('账号运行时不可用：宿主缺少 llm 服务')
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

  it('账号行：路由名带登录用户名或键后缀、模型数、冲突原因和三个操作；正常状态没有来源标签', () => {
    const html = section({
      ...READY,
      accounts: [
        account(),
        account({
          key: 'github-copilot-2',
          displayName: 'GitHub Copilot (2)',
          suffix: '2',
          models: undefined,
        }),
        account({ key: 'openrouter', provider: 'openrouter', models: [MODEL, PLAIN_MODEL, MODEL] }),
        account({
          key: 'zai-coding-cn',
          provider: 'zai-coding-cn',
          displayName: '智谱 GLM Coding Plan (张三)',
          suffix: '张三',
          error: '路由键已被其他适配器占用（如同名的手填 Provider），请先删除或改名',
        }),
      ],
    })
    expect(html).toContain('<h4><button type="button" data-toggle="">GitHub Copilot</button></h4>')
    expect(html).toContain(
      '<h4><button type="button" data-toggle="">智谱 GLM Coding Plan (张三)</button></h4>',
    )
    // 登录身份已经在路由名里，不再单独渲染一行。
    expect(html).not.toContain('已登录')
    expect(html).toContain('<span>2 个模型</span>')
    expect(html).toContain('<h4><button type="button" data-toggle="">GitHub Copilot (2)</button></h4>')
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
    expect(html).toContain('Refresh models')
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
    const cells = (row: ReactTestInstance) =>
      row
        .findAllByType('td')
        .slice(0, 6)
        .map((cell) => cell.props.children)
    const rows = () => renderer?.root.findAllByType('tr').map(cells) ?? []

    it('点击行头展开模型表、再点收起；每个模型的名称 / ID / 容量 / 输入 / 推理档位各占一格', () => {
      act(() => {
        renderer = create(<AccountsContent {...sectionProps({ ...READY, accounts: [account()] })} />)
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
        accounts: [
          account(),
          account({
            key: 'github-copilot-2',
            displayName: 'GitHub Copilot (2)',
            suffix: '2',
            models: undefined,
          }),
        ],
      }
      act(() => {
        renderer = create(<AccountsContent {...sectionProps(state)} />)
      })
      act(() => toggles()[1]?.props.onClick())
      expect(articles().map((article) => article.props['data-open'])).toEqual(['false', 'true'])
      expect(
        articles()[1]
          ?.findAllByType('div')
          .map((div) => div.props.children),
      ).toEqual(['正在加载模型…'])
      // 刷新目录后行序颠倒：第二个账号仍展开，首个账号仍收起。
      act(() => {
        renderer?.update(
          <AccountsContent
            {...sectionProps({ ...state, accounts: [state.accounts[1], state.accounts[0]] })}
          />,
        )
      })
      expect(articles().map((article) => article.props['data-open'])).toEqual(['true', 'false'])
      expect(toggles().map((button) => button.props.children)).toEqual([
        'GitHub Copilot (2)',
        'GitHub Copilot',
      ])
    })

    it('模型表提供隐藏与取消隐藏、已隐藏标签和全部显示；点击即调用 store', () => {
      const state: AccountsState = {
        ...READY,
        accounts: [account({ hiddenModels: ['mai-code-2'], hiddenRevision: 2 })],
      }
      const store = {
        subscribe: () => () => {},
        getSnapshot: () => state,
        setModelHidden: vi.fn(async () => {}),
        clearHiddenModels: vi.fn(async () => {}),
      } as unknown as AccountStore
      expect(section(state)).toContain('已隐藏 1 个模型')
      act(() => {
        renderer = create(
          <AccountsContent
            {...({ t: makeT('zh'), store, addOpen: false, onAddOpenChange: vi.fn() } as AccountsContentProps)}
          />,
        )
      })
      act(() => toggles()[0]?.props.onClick())
      const buttons = () => renderer?.root.findAllByType('button') ?? []
      const button = (label: string) => buttons().find((node) => node.props.children === label)
      expect(button('隐藏')?.props['aria-label']).toBe('隐藏 GPT-6.2 Sol')
      expect(button('取消隐藏')?.props['aria-label']).toBe('取消隐藏 MAI Code 2')
      expect(
        renderer?.root.findAll((node) => node.props['data-badge'] === '').map((node) => node.props.children),
      ).toEqual(['已隐藏'])
      const markup = JSON.stringify(renderer?.toJSON())
      expect(markup).toContain('隐藏后，该模型不会出现在聊天的模型选择中')
      expect(markup).toContain('全部显示')
      act(() => button('取消隐藏')?.props.onClick())
      expect(store.setModelHidden).toHaveBeenCalledWith('github-copilot', 'mai-code-2', false)
      act(() => button('隐藏')?.props.onClick())
      expect(store.setModelHidden).toHaveBeenCalledWith('github-copilot', 'gpt-6.2-sol', true)
      act(() => button('全部显示')?.props.onClick())
      expect(store.clearHiddenModels).toHaveBeenCalledWith('github-copilot')
    })
  })
})

describe('SignInDialog', () => {
  it('智谱登录：生成授权操作卡，只显示主机名和打开 / 复制入口，不渲染 Host 的原始长文案', () => {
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
    expect(html).toContain('在浏览器中完成授权')
    expect(html).toContain('打开授权页面')
    expect(html).toContain('复制链接')
    expect(html).toContain('>zcode.z.ai</span>')
    expect(html).not.toContain('>https://zcode.z.ai/oauth/authorize?state=s</span>')
    expect(html).toContain('取消登录')
  })

  it('OAuth 登录：等待状态与浏览器授权卡分层，Provider 的冗长英文说明不再直接铺进正文', () => {
    const html = signIn([
      {
        kind: 'notice',
        message: 'Open github.com/login/device',
        url: 'https://github.com/login/device',
        seq: 1,
      },
    ])
    expect(html).toContain('等待完成授权')
    expect(html).toContain('授权完成后会自动继续，请保持此窗口打开。')
    expect(html).toContain('在浏览器中完成授权')
    expect(html).toContain('点击下方按钮打开授权页面，登录完成后会自动继续。')
    expect(html).toContain('打开授权页面')
    expect(html).toContain('复制链接')
    expect(html).toContain('>github.com</span>')
    expect(html).not.toContain('Open github.com/login/device')
  })

  it('浏览器回调：长链接只出现在 href 与复制值中，不在可见正文里横向撑开；输入提示按语义本地化', () => {
    const url =
      'https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&agent_name_hint=DeepSeek+Harness&ext_agent_host_id=urn%3Auuid%3A' +
      'a'.repeat(120) +
      '&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback'
    clipboardCopies.values.length = 0
    const html = signIn([
      { kind: 'notice', message: '打开此页面完成登录', url: 'https://a.test', hint: 'openLink', seq: 1 },
    ])
    expect(html).toContain('>a.test</span>')
    expect(html).toContain('打开授权页面')
    expect(html).not.toContain('打开此页面完成登录')

    const callback = signIn([
      {
        kind: 'notice',
        message:
          'Complete sign-in in your browser. If the callback does not complete, paste the final redirect URL here.',
        url,
        seq: 1,
      },
      {
        kind: 'prompt',
        promptId: 1,
        prompt: {
          kind: 'text',
          message: 'Complete login in your browser, or paste the final redirect URL here:',
          placeholder: 'http://127.0.0.1:1455/auth/callback',
        },
        seq: 2,
      },
    ])
    expect(callback).toContain('>auth.openai.com</span>')
    expect(callback).not.toContain(`>${url}<`)
    expect(callback).not.toContain('Complete sign-in')
    expect(callback).not.toContain('Complete login')
    expect(callback).toContain('粘贴回调地址')
    expect(callback).toContain('粘贴浏览器最终跳转后的完整地址，我们会自动提取授权信息并继续。')
    expect(callback).toContain('placeholder="http://127.0.0.1:1455/auth/callback"')
    expect(callback).toContain('href="https://auth.openai.com/api/accounts/authorize?client_id=')
    expect(clipboardCopies.values).toContain(url)
  })

  it('设备码：突出大写设备码并提供打开验证页、复制链接与复制设备码', () => {
    clipboardCopies.values.length = 0
    const html = signIn(
      [
        {
          kind: 'notice',
          message: '在验证页面输入此设备码完成登录',
          url: 'https://d.test/device',
          code: 'ABCD-1234',
          hint: 'enterCode',
          seq: 1,
        },
      ],
      COPILOT,
      'zh',
    )
    expect(html).toContain('等待完成授权')
    expect(html).toContain('使用设备码授权')
    expect(html).toContain('打开验证页面，输入下方设备码并确认授权。')
    expect(html).toContain('打开验证页面')
    expect(html).toContain('复制设备码')
    expect(html).toContain('复制链接')
    expect(html).not.toContain('打开此页面完成登录')
    expect(html).toMatch(/<code[^>]*>ABCD-1234<\/code>/)
    expect(html).toContain('>d.test</span>')
    expect(clipboardCopies.values).toContain('ABCD-1234')
    expect(clipboardCopies.values).toContain('https://d.test/device')
    const en = signIn(
      [{ kind: 'notice', message: 'x', url: 'https://d.test/device', code: 'WXYZ-9876', seq: 1 }],
      COPILOT,
      'en',
    )
    expect(en).toContain('Waiting for authorization')
    expect(en).toContain('Authorize with a device code')
    expect(en).toContain('Open verification page')
    expect(en).toContain('Copy code')
  })

  it('授权码输入：按语义显示本地化标题和说明，保留 Provider 给出的占位提示', () => {
    const html = signIn([
      {
        kind: 'prompt',
        promptId: 1,
        prompt: {
          kind: 'text',
          message: 'Paste the code Anthropic shows after you sign in:',
          placeholder: 'code#state',
        },
        seq: 1,
      },
    ])
    expect(html).toContain('等待你的输入')
    expect(html).toContain('粘贴授权码')
    expect(html).toContain('粘贴授权页面显示的完整授权码。')
    expect(html).not.toContain('Paste the code Anthropic shows after you sign in:')
    expect(html).toContain('placeholder="code#state"')
  })

  it('完成后进入收尾状态，不再保留已失效的授权卡', () => {
    const html = signIn([
      { kind: 'notice', message: 'Open link', url: 'https://a.test/auth', seq: 1 },
      {
        kind: 'prompt',
        promptId: 1,
        prompt: { kind: 'text', message: 'Paste URL', placeholder: 'https://a.test/cb' },
        seq: 2,
      },
      { kind: 'answered', promptId: 1, seq: 3 },
      { kind: 'notice', message: 'Exchanging authorization code for tokens...', seq: 4 },
    ])
    expect(html).toContain('正在完成登录…')
    expect(html).toContain('正在验证授权并保存账号，请稍候。')
    expect(html).not.toContain('打开授权页面')
    expect(html).not.toContain('粘贴回调地址')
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
    expect(text).toMatch(/<label[^>]*>粘贴授权码<\/label>/)
    expect(text).toContain('type="text"')
    expect(text).toContain('placeholder="code"')
    expect(text).toContain('<button>拒绝</button><button>提交</button>')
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
    expect(select).toContain('aria-label="选账号"')
    expect(select).toMatch(/<button[^>]*>A</)
    expect(
      signIn([
        { kind: 'prompt', promptId: 1, prompt: { kind: 'text', message: 'x' }, seq: 1 },
        { kind: 'answered', promptId: 1, seq: 2 },
      ]),
    ).not.toMatch(/<div[^>]*>x<\/div>/)
  })
})

describe('AddAccountDialog', () => {
  it('只选 Provider、不起名；Provider 名称取 Host 下发的界面语言名，登录说明按账号来源', () => {
    const render = (active: 'zh' | 'en', zhipu: string) =>
      renderToStaticMarkup(
        <AddAccountDialog
          providers={[{ ...ZHIPU, name: zhipu }, COPILOT]}
          t={makeT(active)}
          onAdd={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    const zh = render('zh', '智谱 GLM Coding Plan')
    expect(zh).not.toContain('账号标识')
    expect(zh).toContain('智谱 GLM Coding Plan')
    expect(zh).toContain('GitHub Copilot')
    expect(zh).toContain('将打开浏览器完成智谱授权，授权后自动回到这里。')
    expect(render('en', 'Zhipu GLM Coding Plan')).toContain('Zhipu GLM Coding Plan')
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
  it('消息描述子：key 走词典插值，text 原样', () => {
    const t = makeT('zh')
    const keyed: PanelMessage = { key: 'notice.modelsRefreshed', params: { name: 'Copilot' } }
    expect(messageText(keyed, t)).toBe('已刷新 Copilot 的模型清单')
    expect(messageText({ text: 'raw' }, t)).toBe('raw')
  })
})
