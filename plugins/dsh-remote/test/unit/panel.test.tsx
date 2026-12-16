import { Children, createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { messageText, type PanelMessage } from '../../src/client/locales'
import { RemotePanelPage } from '../../src/client/RemotePanelPage'
import { RemoteStore } from '../../src/client/store'
import type { ConnRow, LocalRowsResponse, StateResponse } from '../../src/shared'
import { makeT } from '../i18n'

// 面板结构断言用最小替身：官方按钮 / Toast 只透出文本，共享组件透出关键字段。
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
  Toast: ({ text }: { text: string }) => <div>{text}</div>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  MenuSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SegmentedControl: ({ options }: { options: readonly { label: string }[] }) => (
    <div>{options.map((option) => option.label).join('/')}</div>
  ),
  Checkbox: ({ label }: { label: string }) => <label>{label}</label>,
  SettingsSecretField: ({ label, hint, stateLabel }: { label: string; hint: string; stateLabel: string }) => (
    <div>
      {label}|{hint}|{stateLabel}
    </div>
  ),
}))

vi.mock('@dsh-plugins/client-ui', () => ({
  // 页壳承载一级标题；Panel 无头部，只作内容列的纵向间距容器。
  PanelPage: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
  Panel: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  CardList: ({
    items,
    renderCard,
    empty,
    after,
  }: {
    items: readonly ConnRow[]
    renderCard: (row: ConnRow) => {
      title: string
      meta?: string
      note?: string
      pills?: { text: string }[]
      badge?: ReactNode
      actions?: ReactNode
      children?: ReactNode
      error?: string
      errorDetail?: { text: string; expandLabel: string }
      info?: readonly { label: string; value: ReactNode }[]
    }
    empty?: ReactNode
    after?: ReactNode
  }) => (
    <div>
      {items.map((row) => {
        const card = renderCard(row)
        return (
          <div key={row.id}>
            <span>{card.title}</span>
            {card.meta !== undefined ? <span>{card.meta}</span> : null}
            {card.pills?.map((pill, index) => (
              <span key={index}>{pill.text}</span>
            ))}
            {card.badge}
            {card.note !== undefined ? <span>{card.note}</span> : null}
            {card.error !== undefined ? <span>{card.error}</span> : null}
            {card.errorDetail !== undefined ? (
              <span>
                {card.errorDetail.expandLabel}|{card.errorDetail.text}
              </span>
            ) : null}
            {card.info?.map((item, index) => (
              <span key={index}>
                {item.label}:{item.value}
              </span>
            ))}
            {card.actions !== undefined ? (
              <div data-card-actions>{Children.toArray(card.actions)}</div>
            ) : null}
            {card.children}
          </div>
        )
      })}
      {empty}
      {after}
    </div>
  ),
  MenuButton: ({ label, items }: { label: string; items: readonly { label: string }[] }) => (
    <div>
      {label}|{items.map((item) => item.label).join(',')}
    </div>
  ),
  Dialog: ({
    title,
    description,
    actions,
    children,
  }: {
    title: string
    description?: string
    actions?: ReactNode
    children?: ReactNode
  }) => (
    <div>
      {title}
      {description}
      {children}
      {actions}
    </div>
  ),
  ConfirmDialog: ({
    title,
    body,
    confirmLabel,
    cancelLabel,
  }: {
    title: string
    body: string
    confirmLabel: string
    cancelLabel: string
  }) => (
    <div>
      {title}|{body}|{confirmLabel}|{cancelLabel}
    </div>
  ),
  Field: ({ label, children }: { label: ReactNode; children?: ReactNode }) => (
    <div>
      {label}
      {children}
    </div>
  ),
  TextField: ({ label }: { label: string }) => <label>{label}</label>,
  SearchBox: ({ label }: { label: string }) => <input aria-label={label} />,
  IssueList: () => null,
  PickList: () => null,
  MenuSelect: () => null,
  SelectField: () => null,
}))

const api = vi.hoisted(() => ({
  state: vi.fn(),
  localRows: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  sshHosts: vi.fn(),
  setSecret: vi.fn(),
  remoteInventory: vi.fn(),
  connect: vi.fn(),
  upgrade: vi.fn(),
  sync: vi.fn(),
}))

vi.mock('../../src/client/api', () => ({ remoteApi: api }))

const PASSWORD_TARGET = {
  kind: 'direct',
  host: '10.0.0.5',
  port: null,
  user: null,
  auth: 'password',
  identityFile: null,
} as const

function connRow(
  state: Partial<ConnRow['state']> = {},
  extra: Partial<Pick<ConnRow, 'target' | 'secretState' | 'rememberSecret'>> = {},
): ConnRow {
  return {
    id: 'dev',
    label: '开发机 A',
    target: { kind: 'alias', alias: 'dev-box' },
    access: { bindAddress: null, accessHost: null },
    secretState: 'none',
    rememberSecret: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
    state: {
      phase: 'idle',
      op: null,
      progress: null,
      running: null,
      error: null,
      lastSync: { skills: null, mcp: null, plugins: null, prompts: null },
      ...state,
    },
  }
}

function stateResponse(env: { ssh?: boolean; tar?: boolean }, connections: ConnRow[]): StateResponse {
  return {
    env: { profileName: 'default', home: '/home', ssh: env.ssh ?? true, tar: env.tar ?? true },
    connections,
  }
}

function localRowsFixture(): LocalRowsResponse {
  return {
    available: true,
    skillRows: [],
    mcpRows: [],
    pluginRows: [],
    promptRow: { path: '/home/AGENTS.md', digest: null },
  }
}

// ui-layout 的类型合并给 root 槽位 props 增加了 usePanelInfo 全局 seat（运行时由框架注入）；SSR 直构组件时补桩
const usePanelInfo = (() => undefined) as unknown as UsePanelInfo
// 0.3.0 起渲染器把 useDocumentPortal / useDocumentViewport 并入标准 props（同样由框架注入），SSR 直构时补桩
const standardPropStubs = {
  useDocumentPortal: () => () => null,
  useDocumentViewport: () => ({ width: 1024, height: 768 }),
}
// 步骤时刻走注入格式化：确定性假格式断言注入链路，不依赖本地化细节
const formatTime = (at: string): string => `T${at}`

function renderPanel(store: RemoteStore): string {
  return renderToStaticMarkup(
    createElement(RemotePanelPage, { store, t: makeT(), formatTime, usePanelInfo, ...standardPropStubs }),
  )
}

/** SSR 不跑 effect（startPolling / loadLocalRows 都不发生），先经 refresh 灌入状态。 */
async function loadedStore(): Promise<RemoteStore> {
  const store = new RemoteStore()
  await store.refresh()
  return store
}

describe('远程开发面板渲染', () => {
  it('运行中的连接卡片展示阶段 pill、常驻动作与同步菜单', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:18730',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 18730,
            pid: 42,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
            instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
            drift: null,
            localDsh: '0.1.7-rc.2',
            health: null,
          },
          lastSync: {
            skills: { at: '2026-01-02T03:04:05.000Z', pushed: 2 },
            mcp: null,
            plugins: null,
            prompts: null,
          },
        }),
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('<h1>远程开发</h1>')
    expect(html).toContain('新建')
    expect(html).toContain('刷新')
    expect(html).toContain('运行中')
    expect(html).toContain('打开')
    // 无断开操作：健康运行中动作只有「打开」——「重新连接」仅在心跳有异常结论时出现
    expect(html).not.toContain('断开')
    expect(html).not.toContain('重新连接')
    expect(html).toContain('同步 ▾|同步 Skills,同步 MCP,同步插件,同步全局指令')
    expect(html).toContain('实例地址 http://192.168.1.5:18730')
    expect(html).not.toContain('远端 profile')
    // 行上展示心跳查询到的事实（机器 trio + 实例自报身份），不再显示打开用的 token URL
    expect(html).toContain('node')
    expect(html).toContain('v22.19.0')
    expect(html).toContain('npm')
    expect(html).toContain('10.8.2')
    expect(html).toContain('dsh')
    expect(html).toContain('0.1.7-rc.2')
    expect(html).toContain('插件')
    expect(html).toContain('0.1.0')
    expect(html).not.toContain('http://127.0.0.1:18731')
    expect(html).not.toContain('token=')
    expect(html).toContain('上次 Skills 同步：推送 2（')
    expect(html).toContain('显示名')
    expect(html).toContain('SSH 别名')
    expect(html).toContain('取消')
    expect(html).toContain('保存')
    store.stopPolling()
  })

  it('版本漂移徽标与升级入口：远端可升级有「升级远端」按钮，本机落后只提示', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:18730',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 18730,
            pid: 42,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
            instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
            drift: 'remote-behind',
            localDsh: '0.2.0',
            health: null,
          },
        }),
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)
    expect(html).toContain('远端可升级')
    expect(html).toContain('升级远端')
    store.stopPolling()

    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:18730',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 18730,
            pid: 42,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.3.0' },
            instance: { dsh: '0.3.0', plugin: '0.1.0' },
            drift: 'local-behind',
            localDsh: '0.2.0',
            health: null,
          },
        }),
      ]),
    )
    const behind = await loadedStore()
    const behindHtml = renderPanel(behind)
    expect(behindHtml).toContain('本机版本落后')
    // 本机落后不强制：没有升级入口
    expect(behindHtml).not.toContain('升级远端')
    behind.stopPolling()
  })

  it('升级确认弹窗：展示两侧版本与重启影响（确认动作在 store.upgrade）', async () => {
    const row = connRow({
      phase: 'running',
      running: {
        accessUrl: 'http://192.168.1.5:18730',
        bindAddress: '192.168.1.5',
        accessHost: null,
        port: 18730,
        pid: 42,
        since: '2026-01-01T00:00:00.000Z',
        machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
        instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
        drift: 'remote-behind',
        localDsh: '0.2.0',
        health: null,
      },
    })
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    store.askUpgrade(row)
    const html = renderPanel(store)
    expect(html).toContain('升级远端 dsh')
    expect(html).toContain('远端 dsh 将从 0.1.7-rc.2 升级到本机版本 0.2.0')
    expect(html).toContain('远端实例会重启')
    expect(html).toContain('取消')
    store.stopPolling()
  })

  it('重启实例按钮常驻于运行中卡片，确认弹窗明示重启影响（确认动作在 store.restart）', async () => {
    const row = connRow({
      phase: 'running',
      running: {
        accessUrl: 'http://192.168.1.5:18730',
        bindAddress: '192.168.1.5',
        accessHost: null,
        port: 18730,
        pid: 42,
        since: '2026-01-01T00:00:00.000Z',
        machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.2.0' },
        instance: { dsh: '0.2.0', plugin: '0.1.0' },
        drift: null,
        localDsh: '0.2.0',
        health: null,
      },
    })
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)
    // 常驻：无漂移、健康正常也可见（升级远端只在漂移时出现，重启不做条件）
    expect(html).toContain('重启实例')
    store.askRestart(row)
    const confirmHtml = renderPanel(store)
    expect(confirmHtml).toContain('重启远端实例')
    expect(confirmHtml).toContain('重启让已同步的插件内容立即生效')
    expect(confirmHtml).toContain('取消')
    store.stopPolling()
  })

  it('心跳结论替代阶段 pill：异常时不与「运行中」并列，出现「重新连接」', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:18730',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 18730,
            pid: 42,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
            instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
            drift: null,
            localDsh: '0.1.7-rc.2',
            health: {
              state: 'unresponsive',
              at: '2026-01-02T03:04:05.000Z',
              detail: 'systemd：active/running\nFATAL',
            },
          },
        }),
        {
          ...connRow({
            phase: 'running',
            running: {
              accessUrl: 'http://192.168.1.5:18740',
              bindAddress: '192.168.1.5',
              accessHost: null,
              port: 18740,
              pid: 43,
              since: '2026-01-01T00:00:00.000Z',
              machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
              instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
              drift: null,
              localDsh: '0.1.7-rc.2',
              health: { state: 'restarting', at: '2026-01-02T03:04:05.000Z' },
            },
          }),
          id: 'dev2',
          label: '第二台',
        },
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    // 两行都有异常结论：「运行中」被替代而非并列（两个状态同时显示自相矛盾）；
    // 结论徽标是「重新连接」入口的出现条件
    expect(html).not.toContain('运行中')
    expect(html).toContain('实例无响应')
    expect(html).toContain('实例重启中')
    expect(html).toContain('重新连接')
    store.stopPolling()
  })

  it('空闲连接只提供「连接」动作（测试按钮在表单里）', async () => {
    api.state.mockReturnValue(stateResponse({}, [connRow()]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('空闲')
    const actions = /data-card-actions[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
    expect(actions).toContain('连接')
    expect(actions).not.toContain('测试')
    // 卡片元信息显示连接目标摘要
    expect(html).toContain('dev-box')
    expect(html).not.toContain('实例地址')
    expect(html).not.toContain('探针')
    store.stopPolling()
  })

  it('本机缺 ssh 时置顶阻断告警（tar 提示不叠加）', async () => {
    api.state.mockReturnValue(stateResponse({ ssh: false }, [connRow()]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('本机未找到 ssh 可执行文件')
    expect(html).not.toContain('本机未找到 tar')
    store.stopPolling()
  })

  it('本机缺 tar 时提示 Skills 同步不可用', async () => {
    api.state.mockReturnValue(stateResponse({ tar: false }, [connRow()]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('本机未找到 tar：Skills 同步不可用')
    store.stopPolling()
  })

  it('删除确认弹窗走 ConfirmDialog 新契约（确认 / 取消词由调用方传入）', async () => {
    const row = connRow()
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    store.askDelete(row)
    const html = renderPanel(store)

    expect(html).toContain('删除连接|')
    expect(html).toContain('确认删除「开发机 A」（dev-box）？只清除本机记录与已保存的口令')
    expect(html).toContain('|删除|取消')
    store.stopPolling()
  })

  it('未连接时点「同步插件」的引导弹窗展示连接确认文案', async () => {
    const row = connRow()
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    store.askConnect(row)
    const html = renderPanel(store)

    expect(html).toContain('连接远端')
    expect(html).toContain('同步插件需要远端已连接。现在连接「开发机 A」（dev-box）？')
    store.stopPolling()
  })

  it('同步失败（连接仍在 running）：错误摘要行带 detail 时透出「查看完整」', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:19998',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 19998,
            pid: 4242,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
            instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
            drift: null,
            localDsh: '0.1.7-rc.2',
            health: null,
          },
          error: {
            message: '远端安装失败：ENOENT …',
            kind: 'remote-cmd-failed',
            detail: 'line-a\nline-b\nline-c',
          },
        }),
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('远端安装失败：ENOENT …')
    expect(html).toContain('查看完整|line-a')
    expect(html).toContain('line-c')
    store.stopPolling()
  })

  it('操作进行中：文字进度 pill 让位 spinner（hover 浮层为交互态，SSR 不渲染）', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'deploying',
          op: { kind: 'connect' },
          progress: {
            kind: 'connect',
            steps: [
              { step: 'probe', detail: 'node / npm / pnpm / dsh', at: '2026-01-01T00:00:01.000Z' },
              { step: 'install-dsh', detail: '0.1.7-rc.2', at: '2026-01-01T00:00:02.000Z' },
            ],
          },
        }),
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    // 阶段文字 pill 不再出现（spinner 表进行中）；浮层只在 hover 后挂载
    expect(html).not.toContain('部署中')
    expect(html).toContain('data-state-dot="ongoing"')
    expect(html).not.toContain('node / npm / pnpm / dsh')
    store.stopPolling()
  })

  it('连接失败：badge 显示「连接失败」，详情弹窗含错误摘要、时间线与全文', async () => {
    const row = connRow({
      phase: 'error',
      error: {
        message: '远端安装 @deepseek-ai/dsh 失败：ENOENT …',
        kind: 'remote-cmd-failed',
        detail: 'line-a\nline-b',
      },
      progress: {
        kind: 'connect',
        steps: [{ step: 'probe', detail: 'node / npm / pnpm / dsh', at: '2026-01-01T00:00:01.000Z' }],
      },
    })
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    // 失败入口在 badge 位；错误摘要行不出现（收敛进弹窗）
    expect(html).toContain('>连接失败</button>')
    expect(html).not.toContain('查看完整')
    expect(html).not.toContain('远端安装 @deepseek-ai/dsh 失败：ENOENT …')

    store.askFailedDetail(row)
    const dialog = renderPanel(store)
    expect(dialog).toContain('远端安装 @deepseek-ai/dsh 失败：ENOENT …')
    expect(dialog).toContain('操作过程')
    expect(dialog).toContain('probe')
    // 时间线时刻由注入的 formatTime 渲染（假格式 T<at>），不再走环境缺省 locale
    expect(dialog).toContain('T2026-01-01T00:00:01.000Z')
    expect(dialog).toContain('node / npm / pnpm / dsh')
    expect(dialog).toContain('line-a')
    expect(dialog).toContain('line-b')
    store.stopPolling()
  })

  it('编辑表单展示三种登录方式、目标字段与口令状态', async () => {
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({}, { target: PASSWORD_TARGET, secretState: 'saved', rememberSecret: true }),
      ]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderPanel(store)

    expect(html).toContain('登录方式')
    expect(html).toContain('SSH 别名/密码/密钥文件')
    expect(html).toContain('地址')
    expect(html).toContain('端口')
    expect(html).toContain('用户')
    expect(html).toContain('已保存到本机')
    expect(html).toContain('记住口令（保存到本机）')
    expect(html).toContain('清除已保存的口令')
    // 测试入口移入表单（卡片动作区不再有）
    expect(html).toContain('测试')
    store.stopPolling()
  })

  it('密码连接缺可用口令时，「连接」先弹补录框', async () => {
    const row = connRow({}, { target: PASSWORD_TARGET, secretState: 'none' })
    api.state.mockReturnValue(stateResponse({}, [row]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    await store.connect('dev')
    const html = renderPanel(store)

    expect(html).toContain('需要登录密码')
    expect(html).toContain('连接「开发机 A」（10.0.0.5）没有可用的密码')
    expect(html).toContain('使用此密码')
    store.stopPolling()
  })

  it('表单测试结果行内常驻在表单，不写卡片', async () => {
    api.state.mockReturnValue(stateResponse({}, [connRow()]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    api.test.mockResolvedValueOnce({
      ok: true,
      nodeVersion: 'v22.19.0',
      npmVersion: '10.8.2',
      dshVersion: '0.1.7-rc.2',
      bindAddresses: [],
      error: null,
    })
    await store.testDraft({ target: { kind: 'alias', alias: 'dev-box' } })
    const html = renderPanel(store)

    // 结果在表单区行内呈现（不进动作区、不占卡片状态位）
    expect(html).toContain('测试通过：node v22.19.0，npm 10.8.2，dsh 0.1.7-rc.2')
    const actions = /data-card-actions[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
    expect(actions).not.toContain('测试通过')
    expect(html).not.toContain('探针')
    store.stopPolling()
  })

  it('事件 toast（自动恢复）经 store.toasts 投递，面板内不渲染', async () => {
    api.state.mockReturnValueOnce(
      stateResponse({}, [connRow({ phase: 'starting', op: { kind: 'recover' } })]),
    )
    api.localRows.mockReturnValue(localRowsFixture())
    const store = new RemoteStore()
    const seen: PanelMessage[] = []
    store.toasts.subscribe((message) => seen.push(message))
    await store.refresh()
    api.state.mockReturnValue(
      stateResponse({}, [
        connRow({
          phase: 'running',
          running: {
            accessUrl: 'http://192.168.1.5:18730',
            bindAddress: '192.168.1.5',
            accessHost: null,
            port: 18730,
            pid: 42,
            since: '2026-01-01T00:00:00.000Z',
            machine: { node: 'v22.19.0', npm: '10.8.2', dsh: '0.1.7-rc.2' },
            instance: { dsh: '0.1.7-rc.2', plugin: '0.1.0' },
            drift: null,
            localDsh: '0.1.7-rc.2',
            health: null,
          },
        }),
      ]),
    )
    await store.refresh()

    // 壳层显示点订阅 store.toasts（与常驻渲染同一订阅路径）；面板内不渲染 toast
    expect(seen).toHaveLength(1)
    expect(messageText(seen[0]!, makeT())).toBe('远端实例曾停止，已自动恢复「开发机 A」——点「打开」重新进入')
    expect(renderPanel(store)).not.toContain('已自动恢复')
    store.stopPolling()
  })

  it('面板文案随宿主语言整体切换', async () => {
    api.state.mockReturnValue(stateResponse({}, [connRow()]))
    api.localRows.mockReturnValue(localRowsFixture())
    const store = await loadedStore()
    const html = renderToStaticMarkup(
      createElement(RemotePanelPage, {
        store,
        t: makeT('en'),
        formatTime,
        usePanelInfo,
        ...standardPropStubs,
      }),
    )
    expect(html).toContain('<h1>Remote development</h1>')
    expect(html).toContain('New')
    expect(html).not.toContain('新建')
    store.stopPolling()
  })
})
