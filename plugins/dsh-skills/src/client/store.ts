import { errMsg } from '@dsh-plugins/shared'
// 纯通道子路径：不拖入依赖宿主原语的视图模块（store half 的测试不换 env）
import { NoticeRelay } from '@dsh-plugins/client-ui/notice-relay'
import { skillsApi } from './api'
import type { SkillsT } from './locales'
import type {
  GitCheckResult,
  GitInstallResponse,
  GitScanResponse,
  RootId,
  RootInfo,
  SaveRequest,
  SkillRow,
} from '../shared'

/** 检查结果在 store 里的 key（rootId + 技能名，刷新列表后仍可对上）。 */
export function updateKey(rootId: RootId, name: string): string {
  return `${rootId}::${name}`
}

export interface SkillsState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  /** 当前作用域 cwd（''= 全局档，非空 = 工作区级档）。 */
  scope: string
  roots: RootInfo[]
  skills: SkillRow[]
  /** 正在写入的技能名（保存 / 删除中）。 */
  busy: string | null
  /** 正在加载原文的技能名（编辑 / 查看弹窗）。 */
  loadingFile: string | null
  /** Git 弹窗 / 更新操作占用中（克隆扫描 / 复制安装 / 检查 / 更新）。 */
  gitBusy: 'scan' | 'install' | 'check' | 'update' | null
  /** 最近一次检查更新的结果（key 见 updateKey；仅在检查后存在）。 */
  updates: Record<string, GitCheckResult>
}

const INITIAL: SkillsState = {
  status: 'idle',
  error: null,
  scope: '',
  roots: [],
  skills: [],
  busy: null,
  loadingFile: null,
  gitBusy: null,
  updates: {},
}

export class SkillsStore {
  /**
   * 面板取词函数：notice 与组合错误在事件时间用当前语言定格——5 秒即逝的
   * Toast 与下次操作即替换的错误横幅不需要跨语言切换存活，不做描述子层。
   */
  constructor(private readonly t: SkillsT) {}

  private snapshot: SkillsState = INITIAL
  private readonly listeners = new Set<() => void>()
  /** 一次性操作反馈（事件时间取词定格）：壳层常驻显示点（SkillsNoticesToast）订阅显示，onDone 清空。 */
  readonly notices = new NoticeRelay<string>()
  /** 串行化刷新，避免并发刷新互相覆盖。 */
  private refreshTail: Promise<void> = Promise.resolve()
  private refreshLoading = false
  private refreshDirty = false

  getSnapshot = (): SkillsState => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(patch: Partial<SkillsState>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** wire 请求参数：工作区档的 cwd 与作用域标签。 */
  private requestScope(): { cwd?: string; scope: 'user' | 'workspace' } {
    return this.snapshot.scope === '' ? { scope: 'user' } : { cwd: this.snapshot.scope, scope: 'workspace' }
  }

  /** 切换项目作用域并立即刷新。 */
  setScope(scope: string): void {
    // 值未变时短路避免重复刷新；但 idle（从未加载过）必须放行——store 是
    // 应用级单例，面板首次挂载若档位恰为全局，effectiveCwd 与初始 scope
    // 同为 ''，短路会让首次列表请求永不发出。
    if (scope === this.snapshot.scope && this.snapshot.status !== 'idle') return
    this.set({ scope, status: 'loading', error: null, skills: [], roots: [], updates: {} })
    void this.refresh()
  }

  // 页面打开时多个事件常常接连到来，加载进行中的触发只标记 dirty，完成后
  // 至多补拉一次。
  refresh(): Promise<void> {
    if (this.refreshLoading) {
      this.refreshDirty = true
      return this.refreshTail
    }
    this.refreshLoading = true
    const run = async (): Promise<void> => {
      try {
        do {
          this.refreshDirty = false
          await this.load()
        } while (this.refreshDirty)
      } catch {
        // load 自行捕获错误；这里额外捕获，避免链条被 reject 污染。
      } finally {
        this.refreshLoading = false
      }
    }
    this.refreshTail = this.refreshTail.then(run, run)
    return this.refreshTail
  }

  private async load(): Promise<void> {
    const scope = this.snapshot.scope
    if (this.snapshot.status === 'idle') this.set({ status: 'loading' })
    try {
      const { cwd, scope: tag } = this.requestScope()
      const response = await skillsApi.list(cwd, tag)
      // 作用域在请求期间又变了：丢弃过期响应。
      if (scope !== this.snapshot.scope) return
      this.set({
        status: 'ready',
        error: null,
        roots: response.roots,
        skills: response.skills,
      })
    } catch (error) {
      if (scope !== this.snapshot.scope) return
      this.set({ status: 'error', error: errMsg(error) })
    }
  }

  /** 拉取技能文件原文与修订号（编辑保存回传做乐观并发校验）。 */
  async loadFile(name: string, path: string): Promise<{ raw: string; revision: string } | null> {
    this.set({ loadingFile: name })
    try {
      const response = await skillsApi.file(
        path,
        this.snapshot.scope === '' ? undefined : this.snapshot.scope,
      )
      return { raw: response.raw, revision: response.revision }
    } catch (error) {
      this.set({ error: errMsg(error) })
      return null
    } finally {
      this.set({ loadingFile: null })
    }
  }

  /** 保存（新建 / 编辑）。失败返回 false 且错误已写入快照。 */
  async save(request: SaveRequest): Promise<boolean> {
    this.set({ busy: request.name, error: null })
    try {
      const outcome = await skillsApi.save(request)
      this.notices.emit(
        request.editPath === undefined
          ? this.t('notice.created', { name: request.name, path: outcome.path })
          : this.t('notice.saved', { name: request.name }),
      )
      await this.refresh()
      return true
    } catch (error) {
      this.set({ error: errMsg(error) })
      return false
    } finally {
      this.set({ busy: null })
    }
  }

  /** 删除一个技能文件 / 目录包。失败返回 false 且错误已写入快照。 */
  async remove(skill: SkillRow): Promise<boolean> {
    if (skill.path === undefined) return false
    this.set({ busy: skill.name, error: null })
    try {
      await skillsApi.delete({
        cwd: this.snapshot.scope === '' ? undefined : this.snapshot.scope,
        path: skill.path,
      })
      this.notices.emit(this.t('notice.deleted', { name: skill.name }))
      await this.refresh()
      return true
    } catch (error) {
      this.set({ error: errMsg(error) })
      return false
    } finally {
      this.set({ busy: null })
    }
  }

  /** 克隆并扫描 Git 仓库。失败返回 null 且错误已写入快照。 */
  async gitScan(url: string): Promise<GitScanResponse | null> {
    this.set({ gitBusy: 'scan', error: null })
    try {
      return await skillsApi.gitScan({
        url,
        cwd: this.snapshot.scope === '' ? undefined : this.snapshot.scope,
      })
    } catch (error) {
      this.set({ error: errMsg(error) })
      return null
    } finally {
      this.set({ gitBusy: null })
    }
  }

  /** 把选中的技能整目录安装进目标根。失败返回 null 且错误已写入快照。 */
  async gitInstall(url: string, rootId: RootId, dirs: readonly string[]): Promise<GitInstallResponse | null> {
    this.set({ gitBusy: 'install', error: null })
    try {
      const outcome = await skillsApi.gitInstall({
        url,
        cwd: this.snapshot.scope === '' ? undefined : this.snapshot.scope,
        rootId,
        skills: [...dirs],
      })
      if (outcome.installed.length > 0) {
        this.notices.emit(
          this.t('notice.gitInstalled', {
            count: outcome.installed.length,
            names: outcome.installed.map((row) => row.name).join(this.t('text.nameSeparator')),
          }),
        )
        await this.refresh()
      }
      return outcome
    } catch (error) {
      this.set({ error: errMsg(error) })
      return null
    } finally {
      this.set({ gitBusy: null })
    }
  }

  /** 检查全部 Git 安装技能的更新（按源仓库分组克隆）。结果写入 updates。 */
  async checkUpdates(): Promise<void> {
    this.set({ gitBusy: 'check', error: null })
    try {
      const response = await skillsApi.gitCheck(this.requestScope())
      const updates: Record<string, GitCheckResult> = {}
      let updatable = 0
      let removed = 0
      for (const result of response.results) {
        updates[updateKey(result.rootId, result.name)] = result
        if (result.status === 'update' || result.status === 'local') updatable += 1
        if (result.status === 'removed') removed += 1
      }
      this.set({ updates })
      const parts: string[] = []
      if (updatable > 0) parts.push(this.t('notice.check.updatable', { count: updatable }))
      if (removed > 0) parts.push(this.t('notice.check.removed', { count: removed }))
      if (response.repoErrors.length > 0) {
        parts.push(this.t('notice.check.repoErrors', { count: response.repoErrors.length }))
      }
      if (parts.length === 0) parts.push(this.t('notice.check.allCurrent'))
      this.notices.emit(this.t('notice.check.done', { detail: parts.join(this.t('text.listSeparator')) }))
    } catch (error) {
      this.set({ error: errMsg(error) })
    } finally {
      this.set({ gitBusy: null })
    }
  }

  /** 更新选中的 Git 安装技能（host 侧覆盖式换名）。失败明细写入 error。 */
  async updateSkills(items: readonly { rootId: RootId; name: string }[]): Promise<boolean> {
    if (items.length === 0) return false
    this.set({ gitBusy: 'update', error: null })
    try {
      const response = await skillsApi.gitUpdate({
        ...this.requestScope(),
        skills: [...items],
      })
      if (response.updated.length > 0) {
        const updates = { ...this.snapshot.updates }
        for (const item of items) delete updates[updateKey(item.rootId, item.name)]
        this.set({ updates })
        this.notices.emit(
          this.t('notice.updated', {
            count: response.updated.length,
            names: response.updated.map((row) => row.name).join(this.t('text.nameSeparator')),
          }),
        )
        await this.refresh()
      }
      const problems = [
        ...response.failed.map((row) =>
          this.t('notice.updateFailedItem', { name: row.name, error: row.error }),
        ),
        ...response.repoErrors.map((row) =>
          this.t('notice.updateFailedRepo', { url: row.url, error: row.error }),
        ),
      ]
      if (problems.length > 0) {
        this.set({
          error: this.t('notice.updateFailed', { detail: problems.join(this.t('text.problemSeparator')) }),
        })
      }
      return response.failed.length === 0 && response.repoErrors.length === 0
    } catch (error) {
      this.set({ error: errMsg(error) })
      return false
    } finally {
      this.set({ gitBusy: null })
    }
  }
}
