export const FILE_PATH = '/dsh-prompts/file'
export const SAVE_PATH = '/dsh-prompts/save'

/** 面板管理的两档：全局档（`~/.dsh/AGENTS.md`）与工作区档（`<cwd>/AGENTS.md`）。 */
export type FileScope = 'global' | 'workspace'

/** 一档 AGENTS.md 的读取 / 保存结果（revision 供乐观并发；不存在时为 null）。 */
export interface AgentsFile {
  scope: FileScope
  /** 服务端定位出的文件绝对路径（全局档 `~/.dsh/AGENTS.md`，工作区档 `<cwd>/AGENTS.md`）。 */
  path: string
  exists: boolean
  content: string
  revision: string | null
}
