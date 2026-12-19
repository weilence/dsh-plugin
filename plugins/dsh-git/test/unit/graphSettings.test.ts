import { afterEach, describe, expect, it, vi } from 'vitest'

/** 模块加载时读一次 localStorage，重置模块让 readStored 读当前桩。 */
async function load(): Promise<typeof import('../../src/client/graphSettings')> {
  vi.resetModules()
  return import('../../src/client/graphSettings')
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

describe('提交图偏好 store', () => {
  it('无存储值时为默认：仅着色徽标、传入 / 传出开、每页 50', async () => {
    stubStorage()
    const { getGraphSettings, DEFAULT_GRAPH_SETTINGS } = await load()
    expect(DEFAULT_GRAPH_SETTINGS).toEqual({
      badges: 'filter',
      showOutgoing: true,
      showIncoming: true,
      pageSize: 50,
    })
    expect(getGraphSettings()).toEqual(DEFAULT_GRAPH_SETTINGS)
  })

  it('写入即持久化并通知订阅者，相同值不重复通知；重新加载读回', async () => {
    const data = stubStorage()
    const first = await load()
    const seen: unknown[] = []
    first.subscribeGraphSettings(() => seen.push(first.getGraphSettings()))
    const next = { ...first.getGraphSettings(), badges: 'all' as const, pageSize: 200 }
    first.setGraphSettings(next)
    expect(JSON.parse(data.get('dsh-git.graph')!)).toEqual(next)
    expect(seen).toEqual([next])
    first.setGraphSettings(next)
    expect(seen).toHaveLength(1)
    const second = await load()
    expect(second.getGraphSettings()).toEqual(next)
  })

  it('坏数据逐字段回落默认：非 JSON、非对象、未知徽标模式、非布尔开关、不在档位里的每页数', async () => {
    for (const raw of ['', 'nope', 'null', '[]', '{"badges":"many","showOutgoing":"yes","pageSize":7}']) {
      stubStorage({ 'dsh-git.graph': raw })
      const { getGraphSettings, DEFAULT_GRAPH_SETTINGS } = await load()
      expect(getGraphSettings(), raw).toEqual(DEFAULT_GRAPH_SETTINGS)
    }
    stubStorage({ 'dsh-git.graph': '{"showIncoming":false,"badges":"off"}' })
    const { getGraphSettings } = await load()
    expect(getGraphSettings()).toEqual({
      badges: 'off',
      showOutgoing: true,
      showIncoming: false,
      pageSize: 50,
    })
  })

  it('存储不可用时读取为默认，写入仍更新内存并通知订阅者', async () => {
    stubStorage({}, true)
    const { getGraphSettings, setGraphSettings, subscribeGraphSettings } = await load()
    expect(getGraphSettings().pageSize).toBe(50)
    const seen: unknown[] = []
    subscribeGraphSettings(() => seen.push(getGraphSettings()))
    const next = { ...getGraphSettings(), pageSize: 100 }
    setGraphSettings(next)
    expect(getGraphSettings()).toEqual(next)
    expect(seen).toHaveLength(1)
  })
})
