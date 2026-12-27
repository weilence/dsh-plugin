import dayjs from 'dayjs'
import type { UsageWindowLabel } from '../../usage/types'
import type { ModelsT } from '../locales'

function isChinese(active: string): boolean {
  return active.toLowerCase() === 'zh'
}

/** Intl 使用的 BCP 47 标签：跟随宿主语言而不是浏览器默认，脚注时间与界面语言一致。 */
export function intlLocale(active: string): string {
  return isChinese(active) ? 'zh-CN' : 'en'
}

/** Provider 展示名（host 只下发 id，标识符原样回退）。 */
const PROVIDER_NAMES: Record<string, { zh: string; en: string }> = {
  'zai-coding-cn': { zh: '智谱', en: 'Zhipu' },
  'github-copilot': { zh: 'Copilot', en: 'Copilot' },
  'opencode-go': { zh: 'OpenCode Go', en: 'OpenCode Go' },
  openai: { zh: 'ChatGPT', en: 'ChatGPT' },
}

export function providerName(provider: string, locale: string): string {
  const names = PROVIDER_NAMES[provider]
  if (names === undefined) return provider
  return isChinese(locale) ? names.zh : names.en
}

/** 窗口标签文案：已知时长有专名，其余按分钟显示。 */
export function windowName(label: UsageWindowLabel, t: ModelsT): string {
  if (label.kind === 'toolCalls') return t('usage.window.toolCalls')
  if (label.kind === 'premiumRequests') return t('usage.window.premiumRequests')
  if (label.kind === 'monthly') return t('usage.window.monthly')
  if (label.kind === 'text') return label.text
  if (label.windowMins === 300) return t('usage.window.hours5')
  if (label.windowMins === 10080) return t('usage.window.weekly')
  return t('usage.window.minutes', { mins: label.windowMins })
}

export function formatResetTime(resetMs: number | null, now = Date.now()): string {
  if (resetMs === null || resetMs <= now) return '—'
  return resetMs - now < 24 * 60 * 60 * 1000 ? dayjs(resetMs).format('HH:mm') : dayjs(resetMs).format('MM-DD')
}
