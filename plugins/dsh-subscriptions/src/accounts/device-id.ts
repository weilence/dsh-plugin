import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export const installationIdSchema = z.string().uuid()

/** 只取 storage domain 表的读、写两法，测试可注入内存替身。 */
export interface InstallationIdTable {
  get(key: string): string | undefined
  put(key: string, value: string): Promise<void>
}

const INSTALLATION_KEY = 'device'

/** 持久化的安装实例 UUID，供需要安装身份的 OAuth 登录跨重启复用。 */
export class InstallationIdStore {
  private pending: Promise<string> | undefined

  constructor(
    private readonly table: InstallationIdTable,
    private readonly generate: () => string = randomUUID,
  ) {}

  get(): Promise<string> {
    this.pending ??= this.readOrCreate().catch((error: unknown) => {
      this.pending = undefined
      throw error
    })
    return this.pending
  }

  private async readOrCreate(): Promise<string> {
    const existing = this.table.get(INSTALLATION_KEY)
    if (existing !== undefined) {
      const parsed = installationIdSchema.safeParse(existing)
      if (!parsed.success) throw new RangeError('安装 ID 记录不是有效 UUID')
      return parsed.data
    }
    const created = this.generate()
    const parsed = installationIdSchema.safeParse(created)
    if (!parsed.success) throw new RangeError('安装 ID 生成器返回的值不是有效 UUID')
    await this.table.put(INSTALLATION_KEY, parsed.data)
    return parsed.data
  }
}
