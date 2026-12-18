import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Placement } from '../../src/client/placement'

/** 模块加载时读一次 localStorage，重置模块让 readStored 读当前桩。 */
async function load(): Promise<typeof import('../../src/client/placement')> {
  vi.resetModules()
  return import('../../src/client/placement')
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

describe('显示位置 store', () => {
  it('无存储值时为默认：会话视图开、右侧栏关', async () => {
    stubStorage()
    const { getPlacement, DEFAULT_PLACEMENT } = await load()
    expect(DEFAULT_PLACEMENT).toEqual({ sidebar: false, viewTab: true })
    expect(getPlacement()).toEqual(DEFAULT_PLACEMENT)
  })

  it('写入即持久化为 JSON 并通知订阅者，相同值不重复通知；重新加载读回', async () => {
    const data = stubStorage()
    const first = await load()
    const seen: Placement[] = []
    first.subscribePlacement(() => seen.push(first.getPlacement()))
    first.setPlacement({ sidebar: true, viewTab: false })
    expect(JSON.parse(data.get('dsh-git.placement')!)).toEqual({ sidebar: true, viewTab: false })
    expect(seen).toEqual([{ sidebar: true, viewTab: false }])
    first.setPlacement({ sidebar: true, viewTab: false })
    expect(seen).toHaveLength(1)
    const second = await load()
    expect(second.getPlacement()).toEqual({ sidebar: true, viewTab: false })
  })

  it('坏数据回落默认：非 JSON、null、字段非布尔、两处全关', async () => {
    for (const raw of [
      '{',
      'null',
      '{"sidebar":"yes","viewTab":true}',
      '{"sidebar":false,"viewTab":false}',
    ]) {
      stubStorage({ 'dsh-git.placement': raw })
      const { getPlacement, DEFAULT_PLACEMENT } = await load()
      expect(getPlacement(), raw).toEqual(DEFAULT_PLACEMENT)
    }
  })

  it('存储不可用时读取为默认，写入仍更新内存并通知订阅者', async () => {
    stubStorage({}, true)
    const { getPlacement, setPlacement, subscribePlacement } = await load()
    expect(getPlacement()).toEqual({ sidebar: false, viewTab: true })
    const seen: Placement[] = []
    subscribePlacement(() => seen.push(getPlacement()))
    setPlacement({ sidebar: true, viewTab: true })
    expect(getPlacement()).toEqual({ sidebar: true, viewTab: true })
    expect(seen).toHaveLength(1)
  })
})
