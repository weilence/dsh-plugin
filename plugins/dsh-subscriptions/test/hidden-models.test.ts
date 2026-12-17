import { describe, expect, it, vi } from 'vitest'
import { HiddenModelsStore } from '../src/accounts/hidden-models'
import { memoryHiddenTable } from './accounts-harness'

describe('HiddenModelsStore', () => {
  it('缺省为空；写入递增修订号，下一次从同一张表读取得到新值', async () => {
    const table = memoryHiddenTable()
    const store = new HiddenModelsStore(table)
    expect(store.get('zai-coding-cn')).toEqual({ models: [], revision: 0 })
    expect(await store.set('zai-coding-cn', ['glm-5.4'], 0)).toBe(1)
    expect(store.get('zai-coding-cn')).toEqual({ models: ['glm-5.4'], revision: 1 })
    expect(new HiddenModelsStore(table).get('zai-coding-cn')).toEqual({
      models: ['glm-5.4'],
      revision: 1,
    })
  })

  it('旧修订号被拒绝，且不覆盖更新后的值', async () => {
    const store = new HiddenModelsStore(memoryHiddenTable())
    await store.set('zai-coding-cn', ['glm-5.4'], 0)
    await expect(store.set('zai-coding-cn', [], 0)).rejects.toMatchObject({ status: 409 })
    expect(store.get('zai-coding-cn')).toEqual({ models: ['glm-5.4'], revision: 1 })
  })

  it('同一账号的并发写入按调用顺序串行，只让修订号对得上的那一次成功', async () => {
    const store = new HiddenModelsStore(memoryHiddenTable())
    const first = store.set('zai-coding-cn', ['glm-5.4'], 0)
    const second = store.set('zai-coding-cn', ['glm-5.3'], 1)
    expect(await first).toBe(1)
    expect(await second).toBe(2)
    expect(store.get('zai-coding-cn')).toEqual({ models: ['glm-5.3'], revision: 2 })
  })

  it('close 关闭所属 domain', async () => {
    const close = vi.fn(async () => {})
    const store = new HiddenModelsStore(memoryHiddenTable(), close)
    await store.close()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
