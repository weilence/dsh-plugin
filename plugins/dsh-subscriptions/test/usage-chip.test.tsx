import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AccountWire } from '../src/accounts/wire'
import { ProviderUsageChip } from '../src/client/usage/UsageChip'
import type { ProviderUsageChipProps } from '../src/client/usage/UsageChip'
import type { AccountStore, AccountsState } from '../src/client/store'
import { makeT } from './i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Pill: (props: { children?: React.ReactNode; 'aria-label'?: string }) => (
    <span aria-label={props['aria-label']}>{props.children}</span>
  ),
  IconGaugeOutlineRegular: () => null,
  MenuSurface: (props: { children?: React.ReactNode }) => <div>{props.children}</div>,
  Button: (props: { children?: React.ReactNode }) => <button>{props.children}</button>,
  useDismissOnOutsidePointer: () => {},
}))

function account(key: string, provider: string, suffix?: string): AccountWire {
  return {
    key,
    provider,
    displayName: provider,
    suffix,
    error: undefined,
    models: [],
    degraded: undefined,
    hiddenModels: [],
    hiddenRevision: 0,
  }
}

function chip(state: AccountsState, route: string | null) {
  const store = { subscribe: () => () => {}, getSnapshot: () => state } as unknown as AccountStore
  const directory = {
    load: async () => {},
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ current: route === null ? undefined : { provider: route } }),
    },
  }
  const directories = { directoryFor: () => directory } as unknown as ModelDirectoryResolver
  const props = {
    sessionId: 's1' as SessionId,
    directories,
    locale: { getLocale: () => ({ active: 'zh' }) } as unknown as LocaleRuntime,
    store,
    t: makeT('zh'),
  } as unknown as ProviderUsageChipProps
  return renderToStaticMarkup(<ProviderUsageChip {...props} />)
}

describe('ProviderUsageChip 可见性', () => {
  const ready: AccountsState = {
    status: 'ready',
    runtime: { ok: true },
    providers: [
      { id: 'zai-coding-cn', kind: 'zcode', name: '智谱 GLM Coding Plan', usage: true },
      { id: 'opencode-go', kind: 'opencode', name: 'OpenCode Go', usage: false },
    ],
    accounts: [
      account('zai-coding-cn', 'zai-coding-cn'),
      account('zai-coding-cn-2', 'zai-coding-cn', '李四'),
      account('opencode-go', 'opencode-go'),
    ],
    attempt: null,
    busyKey: null,
    hiddenBusy: null,
    error: null,
  }

  it('只对账号路由显示：其他适配器的路由、未就绪状态、无当前模型都不渲染', () => {
    expect(chip(ready, 'zhipu-coding-plan')).toBe('')
    expect(chip(ready, null)).toBe('')
    expect(chip({ ...ready, status: 'loading' }, 'zai-coding-cn')).toBe('')
    // 运行时未就绪时目录为空，同样不渲染。
    expect(chip({ ...ready, runtime: { ok: false, reason: 'x' }, accounts: [] }, 'zai-coding-cn')).toBe('')
  })

  it('标签用 Provider 短名，多账号带路由名里的后缀；用量按路由键查询', () => {
    expect(chip(ready, 'zai-coding-cn')).toContain('aria-label="智谱用量加载中"')
    expect(chip(ready, 'zai-coding-cn-2')).toContain('aria-label="智谱 · 李四用量加载中"')
  })

  it('没有用量适配器的 Provider 不显示胶囊（不渲染、不请求）', () => {
    expect(chip(ready, 'opencode-go')).toBe('')
    // 目录里找不到对应的 Provider 同样不显示。
    expect(chip({ ...ready, providers: [] }, 'zai-coding-cn')).toBe('')
  })
})
