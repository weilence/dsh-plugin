import { describe, expect, it, vi } from 'vitest'
import { createImportSectionSource } from '../../src/client/import-section'
import type { McpT } from '../../src/client/locales'
import { makeT } from '../i18n'

describe('createImportSectionSource', () => {
  it('发布独立分区与导入菜单，菜单项直接触发打开请求', () => {
    const locale = { subscribe: vi.fn(() => () => {}) }
    const open = vi.fn()
    const source = createImportSectionSource(locale, makeT('zh'), open)
    const snapshot = source.getSnapshot()
    expect(snapshot.label).toBe('MCP 服务器')
    expect(snapshot.entries).toEqual([])
    expect(snapshot.action).toMatchObject({ id: 'mcp-import', label: 'JSON 导入' })
    const items = snapshot.action?.items
    expect(items).toHaveLength(1)
    expect(items?.[0]).toMatchObject({ id: 'import-json', label: 'JSON 导入' })
    items?.[0]?.onSelect()
    expect(open).toHaveBeenCalledOnce()
  })

  it('按观察者生命周期订阅语言变化，语言切换后重建缓存并通知订阅者', () => {
    let active: 'zh' | 'en' = 'zh'
    let notify: (() => void) | undefined
    const unsubscribe = vi.fn()
    const locale = {
      subscribe: vi.fn((listener: () => void) => {
        notify = listener
        return unsubscribe
      }),
    }
    const t = ((key: Parameters<McpT>[0], params?: Record<string, unknown>) =>
      makeT(active)(key, params)) as McpT
    const source = createImportSectionSource(locale, t, vi.fn())
    const first = source.getSnapshot()
    expect(source.getSnapshot()).toBe(first)
    expect(locale.subscribe).not.toHaveBeenCalled()

    const listener = vi.fn()
    const stop = source.subscribe(listener)
    expect(locale.subscribe).toHaveBeenCalledOnce()
    const subscribed = source.getSnapshot()
    expect(subscribed).not.toBe(first)
    expect(source.getSnapshot()).toBe(subscribed)

    active = 'en'
    notify?.()
    expect(listener).toHaveBeenCalledOnce()
    const second = source.getSnapshot()
    expect(second).not.toBe(subscribed)
    expect(second.label).toBe('MCP servers')
    expect(second.action?.items?.[0]?.label).toBe('Import JSON')
    expect(source.getSnapshot()).toBe(second)

    stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
