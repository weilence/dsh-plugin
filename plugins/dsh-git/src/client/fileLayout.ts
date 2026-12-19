/** 文件清单展示方式的共享 store：插件详情页配置面板写、提交图面板读，两者可能同时挂载
 *  （设置浮层盖在主界面上），模块级单例 + 订阅保证两处一致；值持久化在 localStorage，
 *  存储不可用（测试环境、隐私模式）时降级为仅当前会话生效。 */

/** flat：按文件逐行列完整路径（默认）；tree：按目录折叠、文件挂在目录下。 */
export type FileLayout = 'flat' | 'tree'

export const DEFAULT_FILE_LAYOUT: FileLayout = 'flat'

const STORAGE_KEY = 'dsh-git.fileLayout'

function parse(raw: string | null): FileLayout {
  return raw === 'flat' || raw === 'tree' ? raw : DEFAULT_FILE_LAYOUT
}

function readStored(): FileLayout {
  try {
    return parse(localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_FILE_LAYOUT
  }
}

let current = readStored()
const listeners = new Set<() => void>()

export const getFileLayout = (): FileLayout => current

export const subscribeFileLayout = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setFileLayout(next: FileLayout): void {
  if (next === current) return
  current = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // 存储不可用：仅当前会话内生效
  }
  for (const listener of listeners) listener()
}
