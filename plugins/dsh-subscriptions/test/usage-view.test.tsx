import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  OfficialUsageDetails,
  UsageDetails,
  footerNote,
  primaryUsageWindow,
} from '../src/client/usage/UsageChip'
import { formatResetTime, providerName } from '../src/client/usage/locales'
import type { ProviderUsage, UsageFailureCode, UsageFamily, UsageWindow } from '../src/usage/types'
import { makeT } from './i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  IconRightUpOutlineRegular: () => null,
}))

function html(result: ProviderUsage | null, active: 'zh' | 'en' = 'zh') {
  return renderToStaticMarkup(createElement(UsageDetails, { result, t: makeT(active) }))
}

const quota = (family: UsageFamily, windows: UsageWindow[]): Extract<ProviderUsage, { kind: 'quota' }> => ({
  kind: 'quota',
  key: `key-${family}`,
  family,
  windows,
  queriedAt: 0,
})

const unavailable = (code: UsageFailureCode, detail: string): ProviderUsage => ({
  kind: 'unavailable',
  key: 'github-copilot-work',
  code,
  detail,
})

const ZHIPU_QUOTA = quota('zai-coding-cn', [
  { id: '5h', label: { kind: 'window', windowMins: 300 }, usedPct: 25, resetMs: null },
  { id: 'week', label: { kind: 'window', windowMins: 10080 }, usedPct: null, resetMs: null },
  { id: 'tools', label: { kind: 'toolCalls' }, usedPct: 90, resetMs: null },
])

describe('胶囊主指标取最短周期窗口', () => {
  it('按 windowMins 取最小窗口（与返回顺序无关），单窗口订阅取唯一窗口', () => {
    expect(primaryUsageWindow([...ZHIPU_QUOTA.windows].reverse())?.id).toBe('5h')
    expect(
      primaryUsageWindow([
        { id: 'first', label: { kind: 'window', windowMins: 300 }, usedPct: 10, resetMs: null },
        { id: 'second', label: { kind: 'window', windowMins: 300 }, usedPct: 20, resetMs: null },
      ])?.id,
    ).toBe('first')
    expect(
      primaryUsageWindow([{ id: 'premium', label: { kind: 'premiumRequests' }, usedPct: 30, resetMs: null }])
        ?.id,
    ).toBe('premium')
  })

  it('多个无周期窗口判不出最短周期时不猜', () => {
    expect(
      primaryUsageWindow([
        { id: 'a', label: { kind: 'text', text: 'A' }, usedPct: 10, resetMs: null },
        { id: 'b', label: { kind: 'text', text: 'B' }, usedPct: 20, resetMs: null },
      ]),
    ).toBeUndefined()
    expect(primaryUsageWindow([])).toBeUndefined()
  })
})

describe('按账号显示真实用量语义', () => {
  it('窗口列数按实际窗口数取 1–3，超过 3 个仍每行 3 列', () => {
    const window = (id: string): UsageWindow => ({
      id,
      label: { kind: 'window', windowMins: 300 },
      usedPct: 10,
      resetMs: null,
    })
    expect(html(quota('github-copilot', [window('one')]))).toContain('data-columns="1"')
    expect(html(quota('zai-coding-cn', [window('a'), window('b')]))).toContain('data-columns="2"')
    expect(html(ZHIPU_QUOTA)).toContain('data-columns="3"')
    expect(html(quota('zai-coding-cn', [window('a'), window('b'), window('c'), window('d')]))).toContain(
      'data-columns="3"',
    )
  })

  it('窗口显示剩余百分比，不把未知值当零', () => {
    expect(html(ZHIPU_QUOTA)).toContain('75%')
    expect(html(ZHIPU_QUOTA)).not.toContain('25%')
    expect(
      html(
        quota('zai-coding-cn', [
          { id: 'p', label: { kind: 'window', windowMins: 300 }, usedPct: 90, resetMs: null },
        ]),
      ),
    ).toContain('10%')
    expect(
      html(
        quota('zai-coding-cn', [
          { id: 'u', label: { kind: 'text', text: '未知' }, usedPct: null, resetMs: null },
        ]),
      ),
    ).not.toContain('100%')
  })

  it('达到限额时不再提示，仅以各窗口 0% 表达已达限额', () => {
    const content = html(
      quota('zai-coding-cn', [
        { id: 'p', label: { kind: 'window', windowMins: 300 }, usedPct: 100, resetMs: null },
        { id: 's', label: { kind: 'window', windowMins: 10080 }, usedPct: 63, resetMs: null },
      ]),
    )
    expect(content).toContain('5 小时')
    expect(content).toContain('每周')
    expect(content).toContain('>0%</div>')
    expect(content).toContain('37%')
    expect(content).not.toContain('已达限额')
    expect(content).not.toContain('默认限额')
  })

  it('窗口标签跟随宿主语言，未知条目原样回退', () => {
    expect(html(ZHIPU_QUOTA)).toContain('工具调用')
    const en = html(ZHIPU_QUOTA, 'en')
    expect(en).toContain('5 hours')
    expect(en).toContain('Weekly')
    expect(en).toContain('Tool calls')
    expect(
      html(
        quota('zai-coding-cn', [
          { id: 'u', label: { kind: 'text', text: 'NEW_LIMIT' }, usedPct: null, resetMs: null },
        ]),
        'en',
      ),
    ).toContain('NEW_LIMIT')
    expect(providerName('zai-coding-cn', 'zh')).toBe('智谱')
    expect(providerName('zai-coding-cn', 'en')).toBe('Zhipu')
    expect(providerName('opencode-go', 'zh')).toBe('OpenCode Go')
    expect(providerName('openai', 'zh')).toBe('ChatGPT')
    expect(providerName('example', 'en')).toBe('example')
  })

  it('OpenCode Go 的月窗口有专名，不按 43200 分钟显示', () => {
    const go = quota('opencode-go', [
      { id: 'rolling', label: { kind: 'window', windowMins: 300 }, usedPct: 37, resetMs: null },
      { id: 'weekly', label: { kind: 'window', windowMins: 10080 }, usedPct: 18, resetMs: null },
      { id: 'monthly', label: { kind: 'monthly' }, usedPct: 9, resetMs: null },
    ])
    const zh = html(go, 'zh')
    expect(zh).toContain('5 小时')
    expect(zh).toContain('每周')
    expect(zh).toContain('每月')
    expect(zh).not.toContain('43200')
    expect(zh).toContain('63%')
    const en = html(go, 'en')
    expect(en).toContain('5 hours')
    expect(en).toContain('Weekly')
    expect(en).toContain('Monthly')
    expect(en).toContain('data-columns="3"')
  })

  it('ChatGPT 只提供官方用量页外链与原因说明，不渲染数字或假进度', () => {
    const zh = renderToStaticMarkup(
      createElement(OfficialUsageDetails, {
        href: 'https://chatgpt.com/settings/usage',
        t: makeT('zh'),
      }),
    )
    expect(zh).toContain('当前 ChatGPT 登录只能用于发起请求，不能读取订阅额度')
    expect(zh).toContain('href="https://chatgpt.com/settings/usage"')
    expect(zh).toContain('target="_blank"')
    expect(zh).toContain('rel="noreferrer"')
    expect(zh).toContain('打开官方用量页')
    expect(zh).not.toMatch(/\d+%/)
    const en = renderToStaticMarkup(
      createElement(OfficialUsageDetails, {
        href: 'https://chatgpt.com/settings/usage',
        t: makeT('en'),
      }),
    )
    expect(en).toContain('This ChatGPT sign-in can make requests but cannot read plan limits.')
    expect(en).toContain('Open official usage page')
  })

  it('Copilot 展示套餐剩余额度，不再显示账单历史记录', () => {
    const content = html(
      quota('github-copilot', [
        {
          id: 'premium_interactions',
          label: { kind: 'premiumRequests' },
          usedPct: 30,
          resetMs: null,
          remaining: 210,
          entitlement: 300,
        },
      ]),
    )
    expect(content).toContain('高级请求')
    expect(content).toContain('70%')
    expect(content).not.toContain('30%')
    expect(content).toContain('剩余 210 / 300')
    expect(content).not.toContain('计费')
    const en = html(
      quota('github-copilot', [
        {
          id: 'premium_interactions',
          label: { kind: 'premiumRequests' },
          usedPct: 30,
          resetMs: null,
          remaining: 210,
          entitlement: 300,
        },
      ]),
      'en',
    )
    expect(en).toContain('Premium requests')
    expect(en).toContain('210 / 300 left')
  })

  it('无限额度不显示伪造的百分比或余额', () => {
    const unlimited = quota('github-copilot', [
      {
        id: 'premium_interactions',
        label: { kind: 'premiumRequests' },
        usedPct: null,
        resetMs: null,
        unlimited: true,
      },
    ])
    expect(html(unlimited)).toContain('不限量')
    expect(html(unlimited)).not.toContain('剩余 0')
    expect(html(unlimited, 'en')).toContain('Unlimited')
  })

  it('脚注显示查询时间，Copilot 额度注明来自私有接口', () => {
    const zh = makeT('zh')
    const en = makeT('en')
    expect(footerNote(quota('zai-coding-cn', []), zh, 'zh')).toMatch(/^更新于 \d{2}:\d{2}$/)
    expect(footerNote(quota('github-copilot', []), zh, 'zh')).toMatch(/^GitHub 私有接口，更新于 \d{2}:\d{2}$/)
    expect(footerNote(null, zh, 'zh')).toBe('仅当前账号显示')
    expect(footerNote(null, en, 'en')).toBe('Only shown for the current account')
    expect(footerNote(quota('github-copilot', []), en, 'en')).toMatch(
      /^GitHub private API, updated \d{2}:\d{2}$/,
    )
  })

  it('重置时间 24 小时内显示时刻，24 小时外只显示月日（不带年份），过期与缺失显示 —', () => {
    const now = new Date(2026, 9, 1, 9, 15).getTime()
    expect(formatResetTime(now + 3 * 3_600_000, now)).toBe('12:15')
    expect(formatResetTime(new Date(2026, 9, 2, 8, 0).getTime(), now)).toBe('08:00')
    expect(formatResetTime(now + 24 * 3_600_000, now)).toBe('10-02')
    expect(formatResetTime(new Date(2026, 11, 19, 15, 30).getTime(), now)).toBe('12-19')
    expect(formatResetTime(new Date(2027, 0, 2, 8, 5).getTime(), now)).toBe('01-02')
    expect(formatResetTime(now - 60_000, now)).toBe('—')
    expect(formatResetTime(null, now)).toBe('—')
  })

  it('缺凭据时按原因码翻译摘要并保留原始详情，未知详情原样展示', () => {
    // 已知码：英文摘要 + 中文原始详情并存（详情是 Host 事实，不翻译）。
    expect(html(unavailable('not_signed_in', 'Copilot 尚未登录'), 'en')).toContain(
      'Account not signed in yet',
    )
    expect(html(unavailable('not_signed_in', 'Copilot 尚未登录'), 'en')).toContain('Copilot 尚未登录')
    expect(html(unavailable('not_configured', ''), 'en')).toContain('No access credential configured')
    // unknown：详情即主文案，不猜不吞。
    expect(html(unavailable('unknown', 'missing token'), 'en')).toContain('<dt>Reason</dt>')
    expect(html(unavailable('unknown', 'missing token'), 'en')).toContain('missing token')
    expect(
      html(
        unavailable('authorization_changed', 'credentials/record-updated during zai-coding-cn query'),
        'zh',
      ),
    ).toContain('授权已更新，请重新查询')
    expect(
      html(
        unavailable('not_subscribed', 'OpenCode Go 用量接口返回 HTTP 403：Go subscription required'),
        'zh',
      ),
    ).toContain('当前工作区没有 OpenCode Go 订阅')
    expect(html(unavailable('workspace_unavailable', ''), 'en')).toContain(
      'OpenCode workspace not identified; sign in again and choose a workspace',
    )
  })
})
