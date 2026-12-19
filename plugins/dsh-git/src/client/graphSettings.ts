/** 提交图偏好的共享 store（VS Code scm.graph.* 同款）：引用徽标模式、传入 / 传出节点显隐与每页条数；
 *  插件详情页配置面板写、提交图面板读，两者可能同时挂载，模块级单例 + 订阅保证两处一致；值持久化在
 *  localStorage，存储不可用（测试环境、隐私模式）时降级为仅当前会话生效。坏数据逐字段回落默认。 */

import type { BadgeMode } from './commits'

export interface GraphSettings {
  /** 引用徽标：全部 / 仅着色（默认）/ 关闭。 */
  badges: BadgeMode
  /** 在 HEAD 上方显示传出节点（有未推送提交时）。 */
  showOutgoing: boolean
  /** 在上游头所在行上方显示传入节点（有未拉取提交时）。 */
  showIncoming: boolean
  /** 每页提交数。 */
  pageSize: number
}

export const DEFAULT_GRAPH_SETTINGS: GraphSettings = {
  badges: 'filter',
  showOutgoing: true,
  showIncoming: true,
  pageSize: 50,
}

/** 每页条数的可选档位（VS Code 允许 1–1000 任意值，这里给常用档位避免数字校验）。 */
export const PAGE_SIZE_CHOICES = [50, 100, 200, 500] as const

const STORAGE_KEY = 'dsh-git.graph'

function parse(raw: string | null): GraphSettings {
  if (raw === null) return DEFAULT_GRAPH_SETTINGS
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof GraphSettings, unknown>> | null
    if (typeof value !== 'object' || value === null) return DEFAULT_GRAPH_SETTINGS
    return {
      badges:
        value.badges === 'all' || value.badges === 'filter' || value.badges === 'off'
          ? value.badges
          : 'filter',
      showOutgoing: typeof value.showOutgoing === 'boolean' ? value.showOutgoing : true,
      showIncoming: typeof value.showIncoming === 'boolean' ? value.showIncoming : true,
      pageSize:
        typeof value.pageSize === 'number' &&
        (PAGE_SIZE_CHOICES as readonly number[]).includes(value.pageSize)
          ? value.pageSize
          : 50,
    }
  } catch {
    return DEFAULT_GRAPH_SETTINGS
  }
}

function readStored(): GraphSettings {
  try {
    return parse(localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_GRAPH_SETTINGS
  }
}

let current = readStored()
const listeners = new Set<() => void>()

export const getGraphSettings = (): GraphSettings => current

export const subscribeGraphSettings = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 整体替换（字段级合并由调用方完成），相同值不通知。 */
export function setGraphSettings(next: GraphSettings): void {
  if (
    next.badges === current.badges &&
    next.showOutgoing === current.showOutgoing &&
    next.showIncoming === current.showIncoming &&
    next.pageSize === current.pageSize
  ) {
    return
  }
  current = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 存储不可用：仅当前会话内生效
  }
  for (const listener of listeners) listener()
}
