import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  ModelDirectory,
  ModelDirectoryResolver,
  ModelDirectoryState,
} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  Button,
  IconGaugeOutlineRegular,
  IconRefreshOutlineRegular,
  MenuSurface,
  Pill,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { toneStyles } from '@dsh-plugins/client-ui/tone'
import { formatReset, intlLocale, providerName, windowName } from './locales'
import type { ModelsT, NS } from '../locales'
import { createOperations } from '../operations'
import type { AccountStore } from '../store'
import type { ProviderUsage, UsageFailureCode, UsageWindow } from '../../usage/types'
import pill from './usage-pill.module.css'
import panel from './usage-panel.module.css'

const EMPTY: ModelDirectoryState | null = null
const fetchUsage = createOperations().usage

function useProvider(directories: ModelDirectoryResolver | undefined, sessionId: SessionId) {
  const directory: ModelDirectory | undefined = directories?.directoryFor(sessionId)
  useEffect(() => {
    void directory?.load().catch(() => {})
  }, [directory])
  const subscribe = useCallback(
    (listener: () => void) => directory?.store.subscribe(listener) ?? (() => {}),
    [directory],
  )
  const getSnapshot = () => directory?.store.getSnapshot() ?? EMPTY
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return snapshot?.current?.provider ?? null
}

function useUsage(key: string) {
  const [result, setResult] = useState<ProviderUsage | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const latestRequest = useRef(0)
  const request = useCallback(
    async (force: boolean) => {
      const sequence = ++latestRequest.current
      if (force) setRefreshing(true)
      try {
        const next = await fetchUsage(key, force)
        if (latestRequest.current === sequence) setResult(next)
      } catch (error) {
        // 请求本身抛错（client↔host 传输失败）保留旧结果不闪红；host 明确应答的
        // 失败（unavailable）照常覆盖。完全没有历史结果时才以 unavailable 兜底。
        if (latestRequest.current === sequence)
          setResult(
            (prev) =>
              prev ?? {
                kind: 'unavailable',
                key,
                code: 'unknown',
                detail: error instanceof Error ? error.message : String(error),
              },
          )
      } finally {
        if (latestRequest.current === sequence) setRefreshing(false)
      }
    },
    [key],
  )
  useEffect(() => {
    void request(false)
    // 隐藏页的轮询结果没人看：hidden 暂停轮询，回到可见立即补查一次再续轮询。
    let timer: ReturnType<typeof setInterval> | undefined
    const startPolling = (): void => {
      timer = setInterval(() => {
        void request(false)
      }, 15_000)
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        clearInterval(timer)
        return
      }
      void request(false)
      startPolling()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    if (document.visibilityState === 'visible') startPolling()
    return () => {
      latestRequest.current += 1
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [request])
  return { result, refreshing, refresh: () => void request(true) }
}

function remainingPct(usedPct: number | null) {
  return usedPct === null ? null : Math.max(0, Math.min(100, 100 - usedPct))
}

function remainingTone(value: number | null) {
  if (value === null) return undefined
  return value <= 10 ? toneStyles.err : value <= 30 ? toneStyles.warn : toneStyles.ok
}

function formatPct(value: number | null) {
  return value === null ? '—' : Math.round(value * 10) / 10 + '%'
}

function formatQueriedAt(ms: number, active: string) {
  return new Date(ms).toLocaleTimeString(intlLocale(active), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/** 已知原因码 → 翻译摘要并保留原始详情；unknown 的详情就是主文案，不猜不吞。
 *  摘要与详情以空格分段（摘要可译、详情是事实），同胶囊窗口行的分段惯例。 */
function failureText(code: UsageFailureCode, detail: string, t: ModelsT) {
  if (code === 'unknown') return detail
  // 四个已知码与词典键一一对应（usage.failure.<code>）；unknown 已提前返回。
  const summary = FAILURE_KEY[code]
  return detail.length === 0 ? t(summary) : `${t(summary)} ${detail}`
}

const FAILURE_KEY = {
  not_configured: 'usage.failure.not_configured',
  not_signed_in: 'usage.failure.not_signed_in',
  unsupported_account: 'usage.failure.unsupported_account',
  authorization_changed: 'usage.failure.authorization_changed',
} as const

/** Host 缓存下查询时间可能滞后；Copilot 额度来自未公开接口。 */
export function footerNote(result: ProviderUsage | null, t: ModelsT, active: string): string {
  if (result?.kind === 'quota')
    return t(result.family === 'github-copilot' ? 'usage.updatedAtPrivate' : 'usage.updatedAt', {
      time: formatQueriedAt(result.queriedAt, active),
    })
  return t('usage.currentProviderOnly')
}

function WindowGrid({ windows, t, active }: { windows: readonly UsageWindow[]; t: ModelsT; active: string }) {
  return (
    <div className={panel.windows}>
      {windows.map((window) => {
        const left = remainingPct(window.usedPct)
        const color = remainingTone(left)
        const name = windowName(window.label, t)
        const reset = formatReset(window.resetMs, active)
        const pct = window.unlimited ? t('usage.unlimited') : formatPct(left)
        return (
          <div key={window.id} className={panel.window}>
            <div className={panel.windowName} title={name}>
              {name}
            </div>
            <div className={panel.windowValue} title={reset}>
              <span className={color}>{pct}</span> {reset}
            </div>
            {window.remaining != null && window.entitlement != null ? (
              <div className={panel.windowValue}>
                {t('usage.remainingQuota', { remaining: window.remaining, entitlement: window.entitlement })}
              </div>
            ) : null}
            <div className={panel.bar}>
              <div
                className={[panel.fill, color].filter(Boolean).join(' ')}
                style={{ width: (window.unlimited ? 100 : (left ?? 0)) + '%' }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function UsageDetails({
  result,
  t,
  active,
}: {
  result: ProviderUsage | null
  t: ModelsT
  active: string
}) {
  if (result?.kind === 'quota') return <WindowGrid windows={result.windows} t={t} active={active} />
  return (
    <dl className={panel.details}>
      <dt>{result === null ? t('usage.status') : t('usage.reason')}</dt>
      <dd>{result === null ? t('usage.loading') : failureText(result.code, result.detail, t)}</dd>
    </dl>
  )
}

function UsageSummary({
  label,
  result,
  t,
  active,
}: {
  label: string
  result: ProviderUsage | null
  t: ModelsT
  active: string
}) {
  if (result?.kind === 'unavailable')
    return <span className={toneStyles.err}>{t('usage.unavailable', { name: label })}</span>
  if (result?.kind === 'quota')
    return (
      <>
        {label}
        {result.windows.map((window) => {
          const left = remainingPct(window.usedPct)
          const name = windowName(window.label, t)
          const pct = window.unlimited ? t('usage.unlimited') : formatPct(left)
          return (
            <span key={window.id} className={pill.sep} title={t('usage.remainingOf', { name, pct })}>
              {name} <span className={remainingTone(left)}>{pct}</span>
            </span>
          )
        })}
      </>
    )
  return <>{t('usage.title', { name: label })}…</>
}

function UsagePill({
  accountKey,
  label,
  locale,
  t,
}: {
  accountKey: string
  label: string
  locale: LocaleRuntime
  t: ModelsT
}) {
  // 展示语言在渲染期读取：slot outlet 订阅 locale revision，语言切换即重绘。
  const active = locale.getLocale().active
  const { result, refreshing, refresh } = useUsage(accountKey)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  // 浮层定位走官方 rc.3 的 CSS anchor positioning（同座席的模型选择触发器同款）：
  // trigger 声明 anchor-name，body portal 的面板经 position-anchor 锚定，放不下时
  // safe 对齐回退到视口边距——不再有 JS 定位 hook（useAnchoredPosition 已随 rc.1 移除）。
  // 唯一锚名经内联 style 同时下发到 trigger 与 portal 面板（portal 在 body 下不继承）。
  const id = useId()
  const anchorStyle: CSSProperties & Record<'--dsh-usage-anchor', string> = {
    '--dsh-usage-anchor': `--dsh-usage-${id.replaceAll(':', '')}`,
  }
  useDismissOnOutsidePointer(anchor, open, setOpen, surface)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])
  const content = (
    <>
      <IconGaugeOutlineRegular />
      <span className={pill.label}>
        <UsageSummary label={label} result={result} t={t} active={active} />
      </span>
    </>
  )
  return (
    <span ref={anchor} className={pill.anchor} style={anchorStyle}>
      {result === null ? (
        <Pill aria-label={t('usage.titleLoading', { name: label })}>{content}</Pill>
      ) : (
        // 展开态不加 active 填充，与模型选择触发器一致：静止无填充，悬停才有 hover 底色。
        <Pill
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('usage.title', { name: label })}
          onClick={() => setOpen(!open)}
        >
          {content}
        </Pill>
      )}
      {open &&
        createPortal(
          <MenuSurface
            ref={surface}
            className={panel.panel}
            role="dialog"
            aria-label={t('usage.title', { name: label })}
            style={anchorStyle}
          >
            <div className={panel.title}>
              <span className={panel.titleLabel}>
                <IconGaugeOutlineRegular />
                {t('usage.title', { name: label })}
              </span>
            </div>
            <div className={panel.titleRule} aria-hidden />
            <UsageDetails result={result} t={t} active={active} />
            <div className={panel.footerRule} aria-hidden />
            <div className={panel.footer}>
              <Button
                variant="ghost"
                size="sm"
                icon={<IconRefreshOutlineRegular size={14} />}
                className={panel.refreshButton}
                disabled={refreshing || result === null}
                onClick={refresh}
              >
                {refreshing ? t('usage.refreshing') : t('usage.refresh')}
              </Button>
              <span className={panel.note}>{footerNote(result, t, active)}</span>
            </div>
          </MenuSurface>,
          document.body,
        )}
    </span>
  )
}

/** 注册方注入面（client/index.ts 装配，slot inject 回调提供；sessionId 是 session 域的位置参数）。 */
interface UsageChipInjected {
  sessionId: SessionId
  directories?: ModelDirectoryResolver
  locale: LocaleRuntime
  store: AccountStore
}

/** 完整组件 props：运行时份额 + locale 标准 seat + 注入面。 */
export type ProviderUsageChipProps = PropsRuntime<'conversation.input.right'> &
  PropsLocale<typeof NS> &
  InjectFace<UsageChipInjected>

export function ProviderUsageChip({ sessionId, directories, locale, store, t }: ProviderUsageChipProps) {
  const route = useProvider(directories, sessionId)
  // 用量只对账号路由提供：当前模型属于其他适配器（手填 Provider）时不显示胶囊。
  const accounts = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const active = locale.getLocale().active
  const account = route === null ? undefined : accounts.accounts.find((entry) => entry.key === route)
  if (route === null || account === undefined || accounts.status !== 'ready') return null
  // 没有用量适配器的 Provider（如 OpenCode Go）直接不显示胶囊，不请求用量接口。
  const provider = accounts.providers.find((entry) => entry.id === account.provider)
  if (provider?.usage !== true) return null
  // 胶囊空间有限：用量用 Provider 短名，多账号时带路由名里的后缀。
  const family = providerName(account.provider, active)
  const label = account.suffix === undefined ? family : `${family} · ${account.suffix}`
  return <UsagePill key={route} accountKey={route} label={label} locale={locale} t={t} />
}
