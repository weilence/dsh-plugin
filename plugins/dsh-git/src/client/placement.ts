/** 显示位置的共享 store：插件详情页配置面板写、client half 的入口注册读；值持久化
 *  在 localStorage，存储不可用（测试环境、隐私模式）时降级为仅当前会话生效。 */

export interface Placement {
  /** 右侧栏「Git 仓库」标签（指南入口、标签类型与正文）。 */
  readonly sidebar: boolean
  /** 会话视图标签行（聊天上方）的「Git 仓库」视图。 */
  readonly viewTab: boolean
}

export const DEFAULT_PLACEMENT: Placement = { sidebar: false, viewTab: true }

const STORAGE_KEY = 'dsh-git.placement'

function readStored(): Placement {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return DEFAULT_PLACEMENT
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_PLACEMENT
    const { sidebar, viewTab } = parsed as Record<string, unknown>
    if (typeof sidebar !== 'boolean' || typeof viewTab !== 'boolean') return DEFAULT_PLACEMENT
    // 两处全关让插件不可达，配置面板不会写出这种值；坏数据同样回落默认
    if (!sidebar && !viewTab) return DEFAULT_PLACEMENT
    return { sidebar, viewTab }
  } catch {
    return DEFAULT_PLACEMENT
  }
}

let current = readStored()
const listeners = new Set<() => void>()

export const getPlacement = (): Placement => current

export const subscribePlacement = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setPlacement(next: Placement): void {
  if (next.sidebar === current.sidebar && next.viewTab === current.viewTab) return
  current = { sidebar: next.sidebar, viewTab: next.viewTab }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // 存储不可用：仅当前会话内生效
  }
  for (const listener of listeners) listener()
}
