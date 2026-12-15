// 按可用性快照给各 Agent 增删同一组模型工具：0.3.0 register(tool, { when }) 移除后的公共形态。
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
// session/event 事件联合补入 agent-preset/selected。
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

export interface GatedToolSet {
  registry: AgentToolRegistry
  /** 条件快照变化后对全部 Agent 重算可见性（如配置保存、凭据变化）。 */
  syncAll(): void
}

/**
 * 注册一组工具并按 usable 快照逐 Agent 门控：加载时、Agent 创建时、预设切换时
 * 各重算一次；条件另有变化（如配置写路由）时调用返回的 syncAll()。
 */
export function createGatedTools(
  ctx: Context,
  tools: readonly ToolDefinition[],
  usable: () => boolean,
  label: string,
): GatedToolSet {
  const registry = new AgentToolRegistry()
  for (const tool of tools) registry.register(tool)
  const names = tools.map((tool) => tool.name)
  const sync = (agent: Agent): void => {
    registry.set(agent, usable() ? names : [])
  }
  const syncAll = (): void => {
    for (const agent of ctx.agents.list()) sync(agent)
  }
  ctx.effect(() => {
    ctx.tools.include(registry)
    // 0.3.0 事件契约：处理器返回 undefined 或 Promise<undefined>。
    ctx.on('agent/created', ({ agent }) => {
      sync(agent)
      return undefined
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'agent-preset/selected') return
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) sync(agent)
    })
    syncAll()
    return () => {}
  }, label)
  return { registry, syncAll }
}
