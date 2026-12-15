/**
 * 账号 Provider 的界面语言名：宿主没有语言服务，模型选择器又只能显示路由注册时定下的那一个字符串，
 * 所以语言由 client 上报、名字由 Host 取。
 */
const PROVIDER_NAMES: Record<string, Record<UiLanguage, string>> = {
  // 智谱两个计划是不同品牌：国内（open.bigmodel.cn）叫智谱，国际（api.z.ai）叫 Z.ai。
  'zai-coding-cn': { zh: '智谱 GLM Coding Plan', en: 'Zhipu GLM Coding Plan' },
  zai: { zh: 'Z.ai GLM Coding Plan', en: 'Z.ai GLM Coding Plan' },
  'openai-codex': { zh: 'ChatGPT（Codex）', en: 'ChatGPT (Codex)' },
  openai: { zh: 'ChatGPT', en: 'ChatGPT' },
  'github-copilot': { zh: 'GitHub Copilot', en: 'GitHub Copilot' },
  anthropic: { zh: 'Claude Pro/Max', en: 'Claude Pro/Max' },
  openrouter: { zh: 'OpenRouter', en: 'OpenRouter' },
  'kimi-coding': { zh: 'Kimi Code', en: 'Kimi Code' },
  xai: { zh: 'xAI（SuperGrok / X Premium）', en: 'xAI (SuperGrok / X Premium)' },
  'opencode-go': { zh: 'OpenCode Go', en: 'OpenCode Go' },
}

export type UiLanguage = 'zh' | 'en'

/** 宿主其余内置语言逐键回退 en，插件词典不补，名字同理。 */
export function uiLanguageOf(localeId: string): UiLanguage {
  return localeId.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function providerNameOf(providerId: string, language: UiLanguage): string | undefined {
  return PROVIDER_NAMES[providerId]?.[language]
}
