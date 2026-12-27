export const MIGRATE_PATH = '/dsh-sessions/migrate'
export const PRESET_PATH = '/dsh-sessions/preset'
export const PRESETS_PATH = '/dsh-sessions/presets'
export const REWIND_PATH = '/dsh-sessions/rewind'

export interface RewindRequest {
  sessionId: string
  messageId: string
}

export interface RewindResult {
  ok: true
  /** 目标消息文本：client 据此回填 composer；附件不参与回退。 */
  text: string
}

export interface MigrateRequest {
  sessionId: string
  workspaceId: string
  /** 目标工作区已保存环境中的目标目录；缺省取环境主目录。 */
  targetDirectory?: string
}

export interface MigrateResult {
  ok: true
  /** 是否移动了日志文件；false 表示快路径只补了工作区归属。 */
  moved: boolean
  attached: boolean
  /** 文件已迁移但归属未完成时的补救指引；宿主重启后再次迁移将走快路径。 */
  membershipPending?: string
}

export interface PresetsResult {
  presets: string[]
}

export interface PresetRequest {
  sessionId: string
  toPreset: string
}

export interface PresetResult {
  migrated: boolean
  oldPreset?: string
  newPreset: string
}
