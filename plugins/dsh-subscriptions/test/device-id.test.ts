import { describe, expect, it, vi } from 'vitest'
import { InstallationIdStore } from '../src/accounts/device-id'

function memoryTable() {
  const rows = new Map<string, string>()
  return {
    rows,
    get: (key: string) => rows.get(key),
    put: async (key: string, value: string) => {
      rows.set(key, value)
    },
  }
}

const DEVICE_ID = '123e4567-e89b-42d3-a456-426614174000'

describe('安装 ID 持久化', () => {
  it('首次生成后落表；并发调用、后续调用与重启复用同一个值', async () => {
    const table = memoryTable()
    const generate = vi.fn(() => DEVICE_ID)
    const store = new InstallationIdStore(table, generate)
    expect(await Promise.all([store.get(), store.get()])).toEqual([DEVICE_ID, DEVICE_ID])
    expect(generate).toHaveBeenCalledTimes(1)
    expect(table.rows).toEqual(new Map([['device', DEVICE_ID]]))
    expect(await store.get()).toBe(DEVICE_ID)
    expect(await new InstallationIdStore(table, vi.fn()).get()).toBe(DEVICE_ID)
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('生成器返回的不是 UUID 时明确拒绝，不写表且允许重试', async () => {
    const table = memoryTable()
    const generate = vi.fn().mockReturnValueOnce('not-a-uuid').mockReturnValueOnce(DEVICE_ID)
    const store = new InstallationIdStore(table, generate)
    await expect(store.get()).rejects.toThrow('安装 ID 生成器返回的值不是有效 UUID')
    expect(table.rows.size).toBe(0)
    await expect(store.get()).resolves.toBe(DEVICE_ID)
    expect(generate).toHaveBeenCalledTimes(2)
    expect(table.rows.get('device')).toBe(DEVICE_ID)
  })

  it('已存值不是 UUID 时拒绝而不是静默换新；写入失败后可以重试', async () => {
    const invalid = memoryTable()
    invalid.rows.set('device', 'broken')
    const invalidStore = new InstallationIdStore(invalid, vi.fn())
    await expect(invalidStore.get()).rejects.toThrow('安装 ID 记录不是有效 UUID')
    expect(invalid.rows.get('device')).toBe('broken')

    const flaky = memoryTable()
    const put = vi.spyOn(flaky, 'put').mockRejectedValueOnce(new Error('disk full'))
    const store = new InstallationIdStore(flaky, () => DEVICE_ID)
    await expect(store.get()).rejects.toThrow('disk full')
    await expect(store.get()).resolves.toBe(DEVICE_ID)
    expect(put).toHaveBeenCalledTimes(2)
  })
})
