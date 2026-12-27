import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { HttpError } from '@dsh-plugins/shared/http'
import { installationIdSchema } from './device-id'

const hiddenRecordSchema = z
  .object({
    models: z
      .array(z.string().min(1))
      .refine((models) => new Set(models).size === models.length, { message: '隐藏模型列表不能包含重复项' }),
    revision: z.number().int().min(0),
  })
  .strict()

export type HiddenModelsRecord = z.infer<typeof hiddenRecordSchema>

export const subscriptionsDomain = defineDomain({
  name: 'dsh_subscriptions',
  version: 1,
  tables: {
    hidden_models: domainTable<string, HiddenModelsRecord>(hiddenRecordSchema),
    installation_id: domainTable<string, string>(installationIdSchema),
  },
})

/** 只取 domain.table 的读、写两法，测试可注入内存替身。 */
export interface HiddenModelsTable {
  get(key: string): HiddenModelsRecord | undefined
  put(key: string, value: HiddenModelsRecord): Promise<void>
}

export interface HiddenModelsView {
  readonly models: readonly string[]
  readonly revision: number
}

const EMPTY: HiddenModelsView = { models: [], revision: 0 }

export class HiddenModelsStore {
  private tail: Promise<void> = Promise.resolve()
  private closeDomain: (() => Promise<void>) | undefined

  constructor(
    private readonly table: HiddenModelsTable,
    closeDomain?: () => Promise<void>,
  ) {
    this.closeDomain = closeDomain
  }

  get(key: string): HiddenModelsView {
    return this.table.get(key) ?? EMPTY
  }

  /** 乐观并发：expectedRevision 不是当前修订时拒绝；写入按调用顺序串行。 */
  set(key: string, models: readonly string[], expectedRevision: number): Promise<number> {
    const run = async (): Promise<number> => {
      const current = this.get(key)
      if (current.revision !== expectedRevision) {
        throw new HttpError(409, `隐藏模型设置已在其他位置更新（当前修订 ${current.revision}）；请刷新后重试`)
      }
      const next = { models: [...models], revision: current.revision + 1 }
      await this.table.put(key, next)
      return next.revision
    }
    const result = this.tail.then(run, run)
    this.tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async close(): Promise<void> {
    await this.closeDomain?.()
  }
}
