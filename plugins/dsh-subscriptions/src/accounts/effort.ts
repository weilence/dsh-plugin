/**
 * 订阅模型的默认推理档：pi-ai 没有「服务端默认」档位——不带 effort 的请求被它当作
 * `off`，选择器显示的 Default 只是「未指定」。默认档的两个注入点都在本插件侧：
 * adapter 出口按模型改写 `defaultEffort`（UI 默认与选中时存入会话），profile 的
 * provider 级 `reasoning` 兜住不经选择器的无档位请求（取全系共同最高档）。
 */
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { Api, Model, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'

/** pi-ai 的全部推理档位，按强度升序（`MODEL_THINKING_LEVELS` 没有从包入口导出）。 */
const LEVEL_ORDER = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly (keyof ThinkingLevelMap)[]

type LevelId = (typeof LEVEL_ORDER)[number]

function rankOf(level: string): number {
  const index = (LEVEL_ORDER as readonly string[]).indexOf(level)
  return index === -1 ? -1 : index
}

/** 档位集合里强度最高的一档；空集返回 undefined。 */
export function highestEffortOf(efforts: readonly { id: string }[]): string | undefined {
  let best: string | undefined
  for (const { id } of efforts) {
    if (best === undefined || rankOf(id) > rankOf(best)) best = id
  }
  return best
}

/** 一个模型支持的档位里强度最高的一档；不推理的模型没有。 */
function topLevelOf(model: Model<Api>): LevelId | undefined {
  let best: LevelId | undefined
  for (const level of getSupportedThinkingLevels(model)) {
    if (best === undefined || rankOf(level) > rankOf(best)) best = level
  }
  return best
}

/**
 * 一组模型共同支持的最高档（各模型最高档取最小者）：作为 provider 级
 * `profile.reasoning`，保证每个推理模型的默认档都合法（官方 seam 会对模型
 * 不支持的档位退回「无默认」）。全组都不推理时没有。
 */
export function commonTopLevelOf(models: readonly Model<Api>[]): LevelId | undefined {
  let common: LevelId | undefined
  for (const model of models) {
    if (!model.reasoning) continue
    const top = topLevelOf(model)
    if (top === undefined) continue
    common = common === undefined || rankOf(top) < rankOf(common) ? top : common
  }
  return common
}

/** 精确路由信息出口：未设默认档时改写为该模型支持的最高档（已设置的以配置为准）。 */
export function withHighestDefaultEffort(info: LlmResolvedModelInfo): LlmResolvedModelInfo {
  if (info.reasoning === undefined || info.reasoning.defaultEffort !== undefined) return info
  const highest = highestEffortOf(info.reasoning.efforts)
  if (highest === undefined) return info
  return {
    ...info,
    reasoning: {
      ...info.reasoning,
      defaultEffort: highest as unknown as typeof info.reasoning.defaultEffort,
    },
  }
}
