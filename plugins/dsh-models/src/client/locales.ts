import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

export const NS = 'dsh-models'

/** 可翻译文案用词典 key + `{参数}` 表达；Host 原因等无法翻译的事实用 text 原样展示，不猜不吞。 */
export type PanelMessage = { key: ModelsKey; params?: Record<string, unknown> } | { text: string }

export type ModelsT = TranslateNS<typeof NS>

/** zh 是键集的事实源；en 逐键补全，缺失键在编译期报错。 */
export const zh = {
  'section.label': '订阅账号',
  'section.subtitle':
    '登录订阅型 Provider 后，账号及其可用模型自动出现在模型选择器；API Key 型 Provider 请在官方「模型」页配置。',

  'runtime.unavailable': '账号运行时不可用',
  'runtime.unreachable': '账号接口不可达',
  'runtime.loading': '正在读取账号…',
  'account.empty': '还没有登录任何账号',
  'account.add': '添加账号',
  'account.models': '{count} 个模型',
  'account.modelsLoading': '正在加载模型…',
  'account.signedInAs': '已登录：{name}',
  'account.relogin': '重新登录',
  'account.signOut': '退出登录',
  'account.refresh': '刷新模型',
  'account.signOutConfirm': '退出后固定到该账号的会话将无法继续对话，直到重新登录。',
  'listing.catalogUnavailable': 'models.dev 目录不可用，暂用内置目录',
  'listing.catalogEmpty': 'models.dev 目录里没有可用的对话模型，暂用内置目录',

  'add.title': '添加账号',
  'add.provider': 'Provider',
  'add.label': '账号标识（可选）',
  'add.labelHint': '同一 Provider 的第二个账号起用来区分；小写字母、数字与连字符，如 work',
  'add.labelInvalid': '只能使用小写字母、数字与连字符',
  'add.note.zcode': '将打开浏览器完成智谱授权，授权后自动回到这里。',
  'add.note.oauth': '按 Provider 的登录流程打开浏览器或输入设备码。',
  'add.submit': '登录',

  'signin.title': '登录 {name}',
  'signin.waiting': '正在等待浏览器中完成授权…',
  'signin.openLink': '没有自动打开时，请手动打开：',
  'signin.enterCode': '在验证页面输入此设备码：',
  'signin.zcode': '在浏览器里登录智谱并完成授权，完成后此窗口自动关闭。',
  'signin.decline': '拒绝',
  'signin.cancel': '取消登录',

  'notice.signedIn': '已登录 {name}',
  'notice.signedOut': '已退出 {name}',
  'notice.modelsRefreshed': '已刷新 {name} 的模型清单',
  'notice.signOutFailed': '退出登录失败：{detail}',
  'notice.refreshFailed': '刷新模型失败：{detail}',
  'notice.startFailed': '发起登录失败',

  'usage.title': '{name}用量',
  'usage.titleLoading': '{name}用量加载中',
  'usage.refresh': '刷新',
  'usage.refreshing': '刷新中…',
  'usage.updatedAt': '更新于 {time}',
  'usage.updatedAtPrivate': 'GitHub 私有接口，更新于 {time}',
  'usage.currentProviderOnly': '仅当前账号显示',
  'usage.status': '状态',
  'usage.reason': '原因',
  'usage.loading': '加载中…',
  'usage.unavailable': '{name}用量不可用',
  'usage.unlimited': '不限量',
  'usage.remainingQuota': '剩余 {remaining} / {entitlement}',
  'usage.remainingOf': '{name}剩余 {pct}',
  'usage.window.toolCalls': '工具调用',
  'usage.window.premiumRequests': '高级请求',
  'usage.window.hours5': '5 小时',
  'usage.window.weekly': '每周',
  'usage.window.minutes': '{mins} 分钟',
  'usage.window.secondary': '次窗口',
  'usage.window.primary': '主窗口',
  'usage.window.withBucket': '{bucket}（{name}）',
  'usage.failure.not_configured': '未配置访问凭据',
  'usage.failure.not_signed_in': '尚未完成账号登录',
  'usage.failure.unsupported_account': '该账号暂不支持用量查询',
  'usage.failure.authorization_changed': '授权已更新，请重新查询',
} as const

export type ModelsKey = keyof typeof zh

export const en: { [Key in ModelsKey]: string } = {
  'section.label': 'Subscription accounts',
  'section.subtitle':
    'Sign in to a subscription provider and the account, with its models, appears in the model selector. API-key providers are configured on the built-in Models page.',

  'runtime.unavailable': 'Account runtime unavailable',
  'runtime.unreachable': 'Account endpoints unreachable',
  'runtime.loading': 'Loading accounts…',
  'account.empty': 'No accounts signed in yet',
  'account.add': 'Add account',
  'account.models': '{count} models',
  'account.modelsLoading': 'Loading models…',
  'account.signedInAs': 'Signed in as {name}',
  'account.relogin': 'Sign in again',
  'account.signOut': 'Sign out',
  'account.refresh': 'Refresh models',
  'account.signOutConfirm': 'Sessions pinned to this account cannot continue until it is signed in again.',
  'listing.catalogUnavailable': 'models.dev catalog unavailable; showing the built-in catalog',
  'listing.catalogEmpty': 'No usable chat models in the models.dev catalog; showing the built-in catalog',

  'add.title': 'Add account',
  'add.provider': 'Provider',
  'add.label': 'Account label (optional)',
  'add.labelHint':
    'Tells apart multiple accounts of the same provider; lowercase letters, digits and hyphens, e.g. work',
  'add.labelInvalid': 'Use lowercase letters, digits and hyphens only',
  'add.note.zcode': 'A browser window opens for Zhipu authorization; come back here once done.',
  'add.note.oauth': "Follows the provider's sign-in flow in your browser or with a device code.",
  'add.submit': 'Sign in',

  'signin.title': 'Sign in to {name}',
  'signin.waiting': 'Waiting for you to finish in the browser…',
  'signin.openLink': "If it didn't open automatically, open this link:",
  'signin.enterCode': 'Enter this code on the verification page:',
  'signin.zcode':
    'Sign in to Zhipu in your browser and approve access; this window closes on its own afterwards.',
  'signin.decline': 'Decline',
  'signin.cancel': 'Cancel sign-in',

  'notice.signedIn': 'Signed in to {name}',
  'notice.signedOut': 'Signed out of {name}',
  'notice.modelsRefreshed': 'Refreshed the model listing for {name}',
  'notice.signOutFailed': 'Sign out failed: {detail}',
  'notice.refreshFailed': 'Refreshing models failed: {detail}',
  'notice.startFailed': 'Could not start sign-in',

  'usage.title': '{name} usage',
  'usage.titleLoading': 'Loading {name} usage',
  'usage.refresh': 'Refresh',
  'usage.refreshing': 'Refreshing…',
  'usage.updatedAt': 'Updated {time}',
  'usage.updatedAtPrivate': 'GitHub private API, updated {time}',
  'usage.currentProviderOnly': 'Only shown for the current account',
  'usage.status': 'Status',
  'usage.reason': 'Reason',
  'usage.loading': 'Loading…',
  'usage.unavailable': '{name} usage unavailable',
  'usage.unlimited': 'Unlimited',
  'usage.remainingQuota': '{remaining} / {entitlement} left',
  'usage.remainingOf': '{name}: {pct} left',
  'usage.window.toolCalls': 'Tool calls',
  'usage.window.premiumRequests': 'Premium requests',
  'usage.window.hours5': '5 hours',
  'usage.window.weekly': 'Weekly',
  'usage.window.minutes': '{mins} min',
  'usage.window.secondary': 'Secondary window',
  'usage.window.primary': 'Primary window',
  'usage.window.withBucket': '{bucket} ({name})',
  'usage.failure.not_configured': 'No access credential configured',
  'usage.failure.not_signed_in': 'Account not signed in yet',
  'usage.failure.unsupported_account': 'Usage is not available for this account yet',
  'usage.failure.authorization_changed': 'Authorization changed; query again',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-models': ModelsKey
  }
}

/** Provider 的展示名按宿主语言取；未收录的 id 回退 Host 下发的名称。 */
const PROVIDER_NAMES: Record<string, { zh: string; en: string }> = {
  'zai-coding-cn': { zh: '智谱 GLM Coding Plan', en: 'Zhipu GLM Coding Plan' },
  zai: { zh: 'Z.ai GLM Coding Plan', en: 'Z.ai GLM Coding Plan' },
  'openai-codex': { zh: 'ChatGPT（Codex）', en: 'ChatGPT (Codex)' },
  openai: { zh: 'ChatGPT', en: 'ChatGPT' },
  'github-copilot': { zh: 'GitHub Copilot', en: 'GitHub Copilot' },
  anthropic: { zh: 'Claude Pro/Max', en: 'Claude Pro/Max' },
  openrouter: { zh: 'OpenRouter', en: 'OpenRouter' },
  'kimi-coding': { zh: 'Kimi Code', en: 'Kimi Code' },
  xai: { zh: 'xAI（SuperGrok / X Premium）', en: 'xAI (SuperGrok / X Premium)' },
}

export function providerName(provider: string, fallback: string, active: string): string {
  const names = PROVIDER_NAMES[provider]
  if (names === undefined) return fallback
  return active.toLowerCase() === 'zh' ? names.zh : names.en
}

/** 消息描述子 → 展示文本：key 走词典插值，text 是不翻译的事实原样。 */
export function messageText(message: PanelMessage, t: ModelsT): string {
  return 'key' in message ? t(message.key, message.params) : message.text
}
