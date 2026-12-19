import { afterEach, describe, expect, it, vi } from 'vitest'

/** 模块加载时读一次 localStorage，重置模块让 readStored 读当前桩。 */
async function load(): Promise<typeof import('../../src/client/fileLayout')> {
  vi.resetModules()
  return import('../../src/client/fileLayout')
}

/** Map 支撑的 localStorage 桩；`denied` 让读写都抛错（隐私模式 / 配额）。 */
function stubStorage(initial: Record<string, string> = {}, denied = false): Map<string, string> {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal('localStorage', {
    getItem: (key: string): string | null => {
      if (denied) throw new Error('denied')
      return data.get(key) ?? null
    },
    setItem: (key: string, value: string): void => {
      if (denied) throw new Error('denied')
      data.set(key, value)
    },
  })
  return data
}

afterEach(() => vi.unstubAllGlobals())

describe('文件清单展示方式 store', () => {
  it('无存储值时为默认平铺', async () => {
    stubStorage()
    const { getFileLayout, DEFAULT_FILE_LAYOUT } = await load()
    expect(DEFAULT_FILE_LAYOUT).toBe('flat')
    expect(getFileLayout()).toBe('flat')
  })

  it('写入即持久化并通知订阅者，相同值不重复通知；重新加载读回', async () => {
    const data = stubStorage()
    const first = await load()
    const seen: string[] = []
    first.subscribeFileLayout(() => seen.push(first.getFileLayout()))
    first.setFileLayout('tree')
    expect(data.get('dsh-git.fileLayout')).toBe('tree')
    expect(seen).toEqual(['tree'])
    first.setFileLayout('tree')
    expect(seen).toHaveLength(1)
    const second = await load()
    expect(second.getFileLayout()).toBe('tree')
  })

  it('坏数据回落默认：未知取值', async () => {
    for (const raw of ['', 'grid', 'TREE']) {
      stubStorage({ 'dsh-git.fileLayout': raw })
      const { getFileLayout, DEFAULT_FILE_LAYOUT } = await load()
      expect(getFileLayout(), raw).toBe(DEFAULT_FILE_LAYOUT)
    }
  })

  it('存储不可用时读取为默认，写入仍更新内存并通知订阅者', async () => {
    stubStorage({}, true)
    const { getFileLayout, setFileLayout, subscribeFileLayout } = await load()
    expect(getFileLayout()).toBe('flat')
    const seen: string[] = []
    subscribeFileLayout(() => seen.push(getFileLayout()))
    setFileLayout('tree')
    expect(getFileLayout()).toBe('tree')
    expect(seen).toHaveLength(1)
  })
})
