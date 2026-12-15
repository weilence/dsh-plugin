import { useEffect, useState } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ResidentNoticeSlotEntry, selectCls, useWideSettingsDialog } from '@dsh-plugins/client-ui'
import { NoticeRelay } from '@dsh-plugins/client-ui/notice-relay'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only：ctx.sessions 的 Context 声明合并与主视图会话判定（retainedBy.mainView）。
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { Panel } from '@dsh-plugins/client-ui'
import { createBridgeClient, withQuery } from '@dsh-plugins/shared/api'
import { errMsg } from '@dsh-plugins/shared'
import { FILE_PATH, SAVE_PATH, type AgentsFile, type FileScope } from './shared'
import { NS, en, zh } from './client/locales'
import styles from './client.module.css'

export const inject: string[] = [
  'slots',
  // 工作区档（<cwd>/AGENTS.md）跟随主视图会话，cwd 事实源在会话列表快照。
  'sessions',
  // 全部展示文案跟随宿主语言：词典注册进 locale 服务，语言环境取其服务面。
  'locale',
]

const api = createBridgeClient('x-dsh-prompts')

/** 上次选择的档位：本地记忆，默认回到全局档。 */
const MODE_KEY = 'dsh-prompts.scope'

// 工作区 cwd 的跨组件共享：settings.section 槽位没有注入面（owner props 只有
// close），数据走插件自己的模块级 store——apply 域写、组件经 hook 订阅。
let workspaceCwd: string | undefined
const workspaceListeners = new Set<() => void>()

function setWorkspaceCwd(cwd: string | undefined): void {
  if (cwd === workspaceCwd) return
  workspaceCwd = cwd
  for (const listener of workspaceListeners) listener()
}

function useWorkspaceCwd(): string | undefined {
  const [cwd, setCwd] = useState(workspaceCwd)
  useEffect(() => {
    const update = (): void => setCwd(workspaceCwd)
    update()
    workspaceListeners.add(update)
    return () => {
      workspaceListeners.delete(update)
    }
  }, [])
  return cwd
}

// 一次性成功通知的通道：emit 时按事件时间取词定格（即显一次性反馈的既有约定），
// 由 shell.overlay 常驻显示点（本文件底部注册）订阅显示——设置分区卸载不影响横幅播完。
const notices = new NoticeRelay<string>()

/** 完整组件 props：运行时份额 + locale 标准 seat（本面板无注入面）。 */
type PromptSectionProps = PropsRuntime<'settings.section'> & PropsLocale<typeof NS>

function PromptSection({ t }: PromptSectionProps) {
  useWideSettingsDialog()
  const [scope, setScope] = useState<FileScope>(() =>
    window.localStorage.getItem(MODE_KEY) === 'workspace' ? 'workspace' : 'global',
  )
  const cwd = useWorkspaceCwd()
  const [file, setFile] = useState<AgentsFile | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  // 事件时间取词的即显消息：出现即随当前语言渲染，不跨语言切换存活。
  const [error, setError] = useState<string | null>(null)
  const dirty = file !== null && draft !== file.content
  // 工作区档已选中但 cwd 还没上报（会话快照过渡期）：先给原因，不清档位。
  const workspacePending = scope === 'workspace' && cwd === undefined

  useEffect(() => {
    if (workspacePending) {
      setFile(null)
      setDraft('')
      return
    }
    let active = true
    void api
      .request<AgentsFile>(withQuery(FILE_PATH, { scope, ...(scope === 'workspace' ? { cwd } : {}) }))
      .then(
        (result) => {
          if (!active) return
          setFile(result)
          setDraft(result.content)
        },
        (cause: unknown) => {
          if (active) setError(t('load.failed', { detail: errMsg(cause) }))
        },
      )
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, cwd])

  const changeScope = (next: FileScope): void => {
    setScope(next)
    setError(null)
    window.localStorage.setItem(MODE_KEY, next)
  }

  const save = async () => {
    if (file === null || workspacePending) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.request<AgentsFile>(SAVE_PATH, {
        method: 'POST',
        body: JSON.stringify({
          scope,
          ...(scope === 'workspace' ? { cwd } : {}),
          content: draft,
          revision: file.revision,
        }),
      })
      setFile(result)
      setDraft(result.content)
      notices.emit(t('notice.saved'))
    } catch (cause) {
      setError(t('save.failed', { detail: errMsg(cause) }))
    } finally {
      setBusy(false)
    }
  }

  const workspaceName = cwd?.split(/[\\/]/).filter(Boolean).pop()

  return (
    <Panel title={t('title')} subtitle={t('subtitle')}>
      <div className={styles.toolbar}>
        {/* 裸 select：可访问名经 aria-label，省掉堆叠标签的高度。 */}
        <select
          className={`${selectCls} ${styles.scopeSelect}`}
          aria-label={t('scope.label')}
          value={scope}
          onChange={(event) => changeScope(event.target.value as FileScope)}
        >
          <option value="global">{t('scope.global')}</option>
          <option value="workspace" disabled={cwd === undefined}>
            {workspaceName === undefined
              ? t('scope.workspace')
              : t('scope.workspaceNamed', { name: workspaceName })}
          </option>
        </select>
        {/* 服务端定位出的绝对路径：明确当前编辑的是哪个文件。 */}
        {file !== null ? <span className={styles.pathHint}>{file.path}</span> : null}
      </div>
      {/* 工作区档选着了却定位不到（本地记忆的档位、cwd 还没上报）时给原因。 */}
      {workspacePending ? <span className={styles.hint}>{t('scope.noWorkspace')}</span> : null}
      <textarea
        id="dsh-prompts-editor"
        className={styles.editor}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={t('editor.placeholder')}
        aria-label={t('editor.label')}
        disabled={file === null || busy}
        spellCheck={false}
      />
      {/* 失败反馈贴着动作区：表单长时顶部的提示区在视口外，点了保存看不见被拦的原因。 */}
      {error !== null ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={file === null || busy || workspacePending || (!dirty && file.exists)}
          onClick={() => void save()}
        >
          {busy ? t('processing') : file?.exists ? t('save') : t('create')}
        </Button>
      </div>
    </Panel>
  )
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-prompts: copy dictionaries')
  // 导航 label thunk 用 apply 域绑定；面板的 t 由注册声明 locale 命名空间获得
  // 框架标准 seat（每个语言切换换新引用，memo 组件靠浅比较自动刷新）。
  const t = ctx.locale.bind(NS)
  // 主视图会话的工作目录（官方 sessions.list 快照，随会话列表变化更新）。
  const mainWorkspaceCwd = (): string | undefined => {
    for (const row of Object.values(ctx.sessions.list.getSnapshot().byId)) {
      if (Number(row.retainedBy?.mainView ?? 0) > 0) {
        const value = row.cwd
        return typeof value === 'string' && value.length > 0 ? value : undefined
      }
    }
    return undefined
  }
  ctx.effect(
    () => ctx.sessions.list.subscribe(() => setWorkspaceCwd(mainWorkspaceCwd())),
    'dsh-prompts: workspace cwd bridge',
  )
  setWorkspaceCwd(mainWorkspaceCwd())
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'dsh-prompts',
        order: 45,
        label: () => t('section.label'),
        locale: NS,
      },
      PromptSection,
    ),
  )
  // 一次性通知的常驻显示点：设置分区内不渲染 Toast，反馈在分区关闭前后都能播完。
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-prompts.notices',
        inject: () => ({ relay: notices }),
      },
      ResidentNoticeSlotEntry,
    ),
  )
}
