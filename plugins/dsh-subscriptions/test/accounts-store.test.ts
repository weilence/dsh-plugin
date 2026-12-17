import type { AccountWire, AccountsDirectoryWire, AuthSequencedEvent } from '../src/accounts/wire'
import type { PanelMessage } from '../src/client/locales'
import type { AccountsOperations } from '../src/client/operations'
import { AccountStore } from '../src/client/store'
import type { StoreContext } from '../src/client/store'
import { afterEach, describe, expect, it, vi } from 'vitest'

const PROVIDER = { id: 'github-copilot', kind: 'oauth', name: 'GitHub Copilot', usage: true } as const
const ACCOUNT: AccountWire = {
  key: 'github-copilot',
  provider: 'github-copilot',
  displayName: 'GitHub Copilot',
  suffix: undefined,
  error: undefined,
  models: [
    {
      id: 'github-copilot-m1',
      name: 'M1',
      contextWindow: 200_000,
      maxTokens: 8_192,
      input: ['text'],
      levels: [],
    },
  ],
  degraded: undefined,
  hiddenModels: [],
  hiddenRevision: 0,
}
const ATTEMPT = { key: 'github-copilot', provider: 'github-copilot', name: 'GitHub Copilot' }
const DIRECTORY: AccountsDirectoryWire = {
  runtime: { ok: true },
  providers: [PROVIDER],
  accounts: [ACCOUNT],
  attempt: null,
}

const NOTICE: AuthSequencedEvent = {
  kind: 'notice',
  message: '打开此页面完成登录',
  url: 'https://a.test',
  seq: 1,
}
const AUTHORIZED: AuthSequencedEvent = { kind: 'outcome', status: 'authorized', seq: 2 }

function fakeOperations(overrides: Partial<AccountsOperations> = {}): AccountsOperations {
  return {
    directory: vi.fn(async () => DIRECTORY),
    reportLanguage: vi.fn(async () => ({ changed: false })),
    startAccount: vi.fn(async () => ({ key: ATTEMPT.key })),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
    setHiddenModels: vi.fn(async () => ({ revision: 1 })),
    events: vi.fn(async () => ({ events: [], running: false })),
    answer: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    usage: vi.fn(async () => {
      throw new Error('unused')
    }),
    ...overrides,
  }
}

/** 宿主 client 上下文的事件面：remote 事件与 cordis 生命周期事件都记在一张表里，由测试触发。 */
function fakeContext() {
  const listeners = new Map<string, Set<() => void>>()
  const on = (name: string, listener: () => void) => {
    const set = listeners.get(name) ?? new Set<() => void>()
    listeners.set(name, set)
    set.add(listener)
    return () => set.delete(listener)
  }
  return { ctx: { remote: { $on: on }, on } as unknown as StoreContext, listeners }
}

function noticesOf(store: AccountStore) {
  const notices: PanelMessage[] = []
  store.notices.subscribe((message) => notices.push(message))
  return notices
}

async function start(operations: AccountsOperations) {
  const { ctx, listeners } = fakeContext()
  const store = new AccountStore({ ctx, operations })
  const dispose = store.start()
  await vi.waitFor(() => expect(store.getSnapshot().status).toBe('ready'))
  const emit = (name: string) => [...(listeners.get(name) ?? [])].forEach((listener) => listener())
  return { store, dispose, emit, listeners }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AccountStore', () => {
  it('start 加载目录并订阅宿主事件；停用后不再响应', async () => {
    vi.useFakeTimers()
    const operations = fakeOperations()
    const { store, dispose, emit, listeners } = await start(operations)
    expect(store.getSnapshot()).toEqual({
      status: 'ready',
      runtime: { ok: true },
      providers: [PROVIDER],
      accounts: [ACCOUNT],
      attempt: null,
      busyKey: null,
      hiddenBusy: null,
      error: null,
    })
    for (const name of [
      'credentials/record-updated',
      'llm/adapters-updated',
      'llm/models-updated',
      'connection/reset',
    ])
      emit(name)
    await vi.waitFor(() => expect(operations.directory).toHaveBeenCalledTimes(5))
    dispose()
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true)
    emit('credentials/record-updated')
    expect(operations.directory).toHaveBeenCalledTimes(5)
  })

  it('目录不可达时进入 error 并保留原因，恢复后清空', async () => {
    vi.useFakeTimers()
    const directory = vi.fn<AccountsOperations['directory']>()
    directory.mockRejectedValueOnce(new Error('bridge closed')).mockResolvedValue(DIRECTORY)
    const store = new AccountStore({
      ctx: fakeContext().ctx,
      operations: fakeOperations({ directory }),
    })
    store.start()
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({ status: 'error', error: { text: 'bridge closed' } }),
    )
    await store.refresh()
    expect(store.getSnapshot()).toMatchObject({ status: 'ready', error: null })
  })

  it('运行时未就绪时目录照常返回：runtime.ok=false 且没有 Provider', async () => {
    vi.useFakeTimers()
    const directory = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      runtime: { ok: false, reason: '缺少服务' },
      providers: [],
      accounts: [],
      attempt: null,
    }))
    const { store } = await start(fakeOperations({ directory }))
    expect(store.getSnapshot()).toMatchObject({
      status: 'ready',
      runtime: { ok: false, reason: '缺少服务' },
      providers: [],
    })
  })

  it('添加账号：采纳 Host 报告的进行中登录，轮询事件直到成功；通知里的名字取刷新后的目录', async () => {
    vi.useFakeTimers()
    let signedIn = false
    const directory = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      ...DIRECTORY,
      accounts: signedIn ? [ACCOUNT] : [],
      attempt: signedIn ? null : ATTEMPT,
    }))
    const events = vi
      .fn<AccountsOperations['events']>()
      .mockResolvedValueOnce({ events: [NOTICE], running: true })
      .mockImplementationOnce(async () => {
        signedIn = true
        return { events: [AUTHORIZED], running: false }
      })
    const { store } = await start(fakeOperations({ directory, events }))
    const notices = noticesOf(store)
    expect(await store.addAccount('github-copilot')).toBe(true)
    await vi.waitFor(() =>
      expect(store.getSnapshot().attempt).toMatchObject({ ...ATTEMPT, events: [NOTICE], running: true }),
    )
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({ attempt: null, accounts: [ACCOUNT], error: null }),
    )
    // 第二次轮询带着上次事件的 seq 作游标；轮询随尝试结束而停止。
    expect(events).toHaveBeenLastCalledWith(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(events).toHaveBeenCalledTimes(2)
    expect(notices).toEqual([{ key: 'notice.signedIn', params: { name: 'GitHub Copilot' } }])
  })

  it('登录失败把 Host 原因写入错误区；取消不留错误也不发通知；没有结局事件只清掉尝试态', async () => {
    vi.useFakeTimers()
    // Host 只在登录发起后、结算前报告进行中的尝试：signIn 让它进入 running，事件流交出结局即结束。
    let phase: 'idle' | 'running' | 'done' = 'idle'
    const inFlight = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      ...DIRECTORY,
      attempt: phase === 'running' ? ATTEMPT : null,
    }))
    const signIn = vi.fn(async () => {
      phase = 'running'
    })
    const outcome = (events: AuthSequencedEvent[]) =>
      vi.fn<AccountsOperations['events']>().mockImplementation(async () => {
        phase = 'done'
        return { events, running: false }
      })
    const failed = await start(
      fakeOperations({
        directory: inFlight,
        signIn,
        events: outcome([{ kind: 'outcome', status: 'failed', error: 'no flow', seq: 1 }]),
      }),
    )
    const notices = noticesOf(failed.store)
    await failed.store.signIn(ATTEMPT.key)
    await vi.waitFor(() =>
      expect(failed.store.getSnapshot()).toMatchObject({ attempt: null, error: { text: 'no flow' } }),
    )

    phase = 'idle'
    const cancelled = await start(
      fakeOperations({
        directory: inFlight,
        signIn,
        events: outcome([{ kind: 'outcome', status: 'cancelled', seq: 1 }]),
      }),
    )
    noticesOf(cancelled.store)
    await cancelled.store.signIn(ATTEMPT.key)
    await vi.waitFor(() => expect(cancelled.store.getSnapshot().attempt).toBeNull())
    expect(cancelled.store.getSnapshot().error).toBeNull()

    // Host 重启后事件流为空且不再进行中：只清掉尝试态，不报错。
    phase = 'idle'
    const restarted = await start(fakeOperations({ directory: inFlight, signIn, events: outcome([]) }))
    await restarted.store.signIn(ATTEMPT.key)
    await vi.waitFor(() =>
      expect(restarted.store.getSnapshot()).toMatchObject({ attempt: null, error: null }),
    )
    expect(notices).toEqual([])
  })

  it('页面刷新后采纳 Host 仍在进行的登录并接管轮询；轮询进行中目录刷新不覆盖本地尝试态', async () => {
    vi.useFakeTimers()
    let finished = false
    const directory = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      ...DIRECTORY,
      attempt: finished ? null : ATTEMPT,
    }))
    const events = vi
      .fn<AccountsOperations['events']>()
      .mockResolvedValueOnce({ events: [NOTICE], running: true })
      .mockImplementationOnce(async () => {
        finished = true
        return { events: [AUTHORIZED], running: false }
      })
    const { store } = await start(fakeOperations({ directory, events }))
    await vi.waitFor(() =>
      expect(store.getSnapshot().attempt).toMatchObject({ ...ATTEMPT, events: [NOTICE], running: true }),
    )
    await store.refresh()
    expect(store.getSnapshot().attempt).toMatchObject({ events: [NOTICE], running: true })
    await vi.advanceTimersByTimeAsync(700)
    await vi.waitFor(() => expect(store.getSnapshot().attempt).toBeNull())
  })

  it('发起登录失败返回 false 并写入原因', async () => {
    vi.useFakeTimers()
    const startAccount = vi
      .fn<AccountsOperations['startAccount']>()
      .mockRejectedValue(new Error('已有登录进行中'))
    const { store } = await start(fakeOperations({ startAccount }))
    expect(await store.addAccount('github-copilot')).toBe(false)
    expect(store.getSnapshot().error).toEqual({ text: '已有登录进行中' })
  })

  it('隐藏模型：提交完整隐藏集合与修订号，成功刷新目录并清 busy；全部显示提交空集', async () => {
    vi.useFakeTimers()
    let hidden: string[] = []
    let revision = 0
    let release: (() => void) | undefined
    const calls: Array<{ key: string; models: readonly string[]; revision: number }> = []
    const directory = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      ...DIRECTORY,
      accounts: [{ ...ACCOUNT, hiddenModels: hidden, hiddenRevision: revision }],
    }))
    const setHiddenModels = vi.fn((key: string, models: readonly string[], expected: number) => {
      calls.push({ key, models, revision: expected })
      return new Promise<{ revision: number }>((resolve) => {
        release = () => {
          hidden = [...models]
          revision = expected + 1
          resolve({ revision })
        }
      })
    })
    const { store } = await start(fakeOperations({ directory, setHiddenModels }))
    const pending = store.setModelHidden(ACCOUNT.key, 'github-copilot-m1', true)
    expect(store.getSnapshot().hiddenBusy).toEqual({ key: ACCOUNT.key, model: 'github-copilot-m1' })
    expect(calls).toEqual([{ key: ACCOUNT.key, models: ['github-copilot-m1'], revision: 0 }])
    release?.()
    await pending
    expect(store.getSnapshot()).toMatchObject({
      hiddenBusy: null,
      error: null,
      accounts: [{ hiddenModels: ['github-copilot-m1'], hiddenRevision: 1 }],
    })
    const clearing = store.clearHiddenModels(ACCOUNT.key)
    expect(store.getSnapshot().hiddenBusy).toEqual({ key: ACCOUNT.key, model: null })
    expect(calls[1]).toEqual({ key: ACCOUNT.key, models: [], revision: 1 })
    release?.()
    await clearing
    expect(store.getSnapshot()).toMatchObject({
      hiddenBusy: null,
      accounts: [{ hiddenModels: [], hiddenRevision: 2 }],
    })
  })

  it('隐藏模型失败不改目录并写入常驻错误；下一次操作开始时清掉', async () => {
    vi.useFakeTimers()
    const setHiddenModels = vi
      .fn<AccountsOperations['setHiddenModels']>()
      .mockRejectedValueOnce(new Error('隐藏模型设置已在其他位置更新（当前修订 2）；请刷新后重试'))
      .mockResolvedValueOnce({ revision: 1 })
    const { store } = await start(fakeOperations({ setHiddenModels }))
    await store.setModelHidden(ACCOUNT.key, 'github-copilot-m1', true)
    expect(store.getSnapshot()).toMatchObject({
      hiddenBusy: null,
      error: { text: '隐藏模型设置已在其他位置更新（当前修订 2）；请刷新后重试' },
      accounts: [ACCOUNT],
    })
    await store.setModelHidden(ACCOUNT.key, 'github-copilot-m1', true)
    expect(store.getSnapshot()).toMatchObject({ hiddenBusy: null, error: null })
  })

  it('退出登录与刷新模型：进行中标记 busyKey，成功发通知，失败原因不被随后的目录刷新清掉', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const signOut = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const { store } = await start(fakeOperations({ signOut }))
    const notices = noticesOf(store)
    const pending = store.signOut(ATTEMPT.key)
    expect(store.getSnapshot().busyKey).toBe(ATTEMPT.key)
    finish()
    await pending
    expect(store.getSnapshot()).toMatchObject({ busyKey: null, error: null })
    expect(notices).toEqual([{ key: 'notice.signedOut', params: { name: 'GitHub Copilot' } }])

    const failing = await start(
      fakeOperations({
        signOut: vi.fn(async () => {
          throw new Error('record locked')
        }),
        refresh: vi.fn(async () => {
          throw new Error('账号「x」不存在')
        }),
      }),
    )
    await failing.store.signOut(ATTEMPT.key)
    expect(failing.store.getSnapshot().error).toEqual({
      key: 'notice.signOutFailed',
      params: { detail: 'record locked' },
    })
    await failing.store.refreshModels(ATTEMPT.key)
    expect(failing.store.getSnapshot().error).toEqual({
      key: 'notice.refreshFailed',
      params: { detail: '账号「x」不存在' },
    })
    // 新操作开始时清掉上一次的反馈。
    await failing.store.signOut(ATTEMPT.key)
    expect(failing.store.getSnapshot().error).toEqual({
      key: 'notice.signOutFailed',
      params: { detail: 'record locked' },
    })
  })

  it('展示名取 Host 下发的路由名：多账号有后缀，未知账号没有', async () => {
    vi.useFakeTimers()
    const directory = vi.fn(async (): Promise<AccountsDirectoryWire> => ({
      ...DIRECTORY,
      accounts: [
        ACCOUNT,
        { ...ACCOUNT, key: 'github-copilot-2', suffix: '2', displayName: 'GitHub Copilot (2)' },
      ],
    }))
    const { store } = await start(fakeOperations({ directory }))
    expect(store.displayNameOf('github-copilot')).toBe('GitHub Copilot')
    expect(store.displayNameOf('github-copilot-2')).toBe('GitHub Copilot (2)')
    expect(store.displayNameOf('nope')).toBeUndefined()
  })

  it('应答 / 拒绝 / 取消的失败只写入错误区，不抛出', async () => {
    vi.useFakeTimers()
    const answer = vi.fn(async () => {
      throw new Error('当前没有待应答的登录问题')
    })
    const cancel = vi.fn(async () => {
      throw new Error('bridge closed')
    })
    const { store } = await start(fakeOperations({ answer, cancel }))
    await expect(store.answer('code')).resolves.toBeUndefined()
    expect(store.getSnapshot().error).toEqual({ text: '当前没有待应答的登录问题' })
    await expect(store.decline()).resolves.toBeUndefined()
    await expect(store.cancelSignIn()).resolves.toBeUndefined()
    expect(store.getSnapshot().error).toEqual({ text: 'bridge closed' })
    expect(answer).toHaveBeenCalledWith({ value: 'code' })
    expect(answer).toHaveBeenLastCalledWith({ declined: true })
  })
})
