import { reportUiLanguage } from '../src/client/language'
import type { LanguageSource } from '../src/client/language'
import { describe, expect, it, vi } from 'vitest'

/** 语言源替身：语言快照变化与连接重建由测试触发。 */
function fakeSource(report: LanguageSource['report']) {
  let active = 'zh'
  const listeners = new Set<() => void>()
  const resets = new Set<() => void>()
  const onChanged = vi.fn()
  const source: LanguageSource = {
    active: () => active,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onReset: (listener) => {
      resets.add(listener)
      return () => resets.delete(listener)
    },
    report,
    onChanged,
  }
  return {
    source,
    onChanged,
    set(next: string) {
      active = next
      for (const listener of listeners) listener()
    },
    reset() {
      for (const listener of resets) listener()
    },
  }
}

describe('reportUiLanguage', () => {
  it('启动即上报当前语言，Host 换名后通知刷新；同一语言的快照变化不重复上报', async () => {
    const report = vi.fn(async () => ({ changed: true }))
    const { source, onChanged, set } = fakeSource(report)
    const dispose = reportUiLanguage(source)
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1))
    expect(report).toHaveBeenLastCalledWith('zh')
    expect(onChanged).toHaveBeenCalledTimes(1)
    set('zh')
    set('zh')
    expect(report).toHaveBeenCalledTimes(1)
    // Host 没换名（如 zh → zh-CN）就不必刷新目录。
    report.mockResolvedValueOnce({ changed: false })
    set('zh-CN')
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2))
    expect(report).toHaveBeenLastCalledWith('zh-CN')
    expect(onChanged).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('两次切换并发时按顺序上报，Host 最终停在界面当前的语言', async () => {
    const calls: string[] = []
    let release: (() => void) | undefined
    const report = vi.fn((language: string) => {
      calls.push(language)
      return language === 'en'
        ? new Promise<{ changed: boolean }>((resolve) => {
            release = () => resolve({ changed: true })
          })
        : Promise.resolve({ changed: true })
    })
    const { source, set } = fakeSource(report)
    reportUiLanguage(source)
    await vi.waitFor(() => expect(calls).toEqual(['zh']))
    set('en')
    await vi.waitFor(() => expect(calls).toEqual(['zh', 'en']))
    set('ja')
    expect(calls).toEqual(['zh', 'en'])
    release?.()
    await vi.waitFor(() => expect(calls).toEqual(['zh', 'en', 'ja']))
  })

  it('连接重建时若有上报在途，也在它之后再报一次', async () => {
    let release: (() => void) | undefined
    const report = vi.fn(
      () =>
        new Promise<{ changed: boolean }>((resolve) => {
          release = () => resolve({ changed: true })
        }),
    )
    const { source, reset } = fakeSource(report)
    reportUiLanguage(source)
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1))
    reset()
    release?.()
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2))
  })

  it('上报失败不记为已上报：下一次快照变化重试；连接重建后重新上报；停用后不再响应', async () => {
    const report = vi
      .fn<LanguageSource['report']>()
      .mockRejectedValueOnce(new Error('bridge closed'))
      .mockResolvedValue({ changed: false })
    const { source, onChanged, set, reset } = fakeSource(report)
    const dispose = reportUiLanguage(source)
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onChanged).not.toHaveBeenCalled()
    set('zh')
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2))
    expect(report).toHaveBeenLastCalledWith('zh')
    reset()
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(3))
    dispose()
    reset()
    set('en')
    expect(report).toHaveBeenCalledTimes(3)
  })
})
