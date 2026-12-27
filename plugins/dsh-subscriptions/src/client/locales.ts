import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

export const NS = 'dsh-subscriptions'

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
  'account.relogin': '重新登录',
  'account.signOut': '退出登录',
  'account.refresh': '刷新模型',
  'account.signOutConfirm': '退出后固定到该账号的会话将无法继续对话，直到重新登录。',
  'account.hiddenModels': '已隐藏 {count} 个模型',
  'model.hide': '隐藏',
  'model.unhide': '取消隐藏',
  'model.hidden': '已隐藏',
  'model.hideHint': '隐藏后，该模型不会出现在聊天的模型选择中；不影响已选择它的会话。',
  'model.showAll': '全部显示',
  'listing.catalogUnavailable': 'models.dev 目录不可用，暂用内置目录',
  'listing.catalogEmpty': 'models.dev 目录里没有可用的对话模型，暂用内置目录',

  'add.title': '添加账号',
  'add.provider': 'Provider',
  'add.note.zcode': '将打开浏览器完成智谱授权，授权后自动回到这里。',
  'add.note.oauth': '按 Provider 的登录流程打开浏览器或输入设备码。',
  'add.submit': '登录',

  'signin.title': '登录 {name}',
  'signin.waiting': '等待完成授权',
  'signin.waitingHint': '授权完成后会自动继续，请保持此窗口打开。',
  'signin.waitingInput': '等待你的输入',
  'signin.choosing': '请选择登录方式',
  'signin.promptHint': '完成下方步骤后会自动继续。',
  'signin.finishing': '正在完成登录…',
  'signin.finishingHint': '正在验证授权并保存账号，请稍候。',
  'signin.zcode': '在浏览器里登录智谱并完成授权，完成后此窗口自动关闭。',
  'signin.browserTitle': '在浏览器中完成授权',
  'signin.browserDesc': '点击下方按钮打开授权页面，登录完成后会自动继续。',
  'signin.browserDescCallback':
    '打开授权页面并完成登录。若没有自动跳回，请粘贴浏览器地址栏中的完整回调地址。',
  'signin.browserDescCode': '打开授权页面并完成登录，然后把页面显示的授权码粘贴到下方。',
  'signin.openPage': '打开授权页面',
  'signin.deviceTitle': '使用设备码授权',
  'signin.deviceDesc': '打开验证页面，输入下方设备码并确认授权。',
  'signin.openVerify': '打开验证页面',
  'signin.copyLink': '复制链接',
  'signin.copyCode': '复制设备码',
  'signin.copied': '已复制',
  'signin.callbackTitle': '粘贴回调地址',
  'signin.callbackHint': '粘贴浏览器最终跳转后的完整地址，我们会自动提取授权信息并继续。',
  'signin.codeTitle': '粘贴授权码',
  'signin.codeHint': '粘贴授权页面显示的完整授权码。',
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
  'usage.officialEntry': '用量',
  'usage.officialEntryLabel': '{name} 官方用量页',
  'usage.officialDescription': '当前 ChatGPT 登录只能用于发起请求，不能读取订阅额度。请前往官方用量页查看。',
  'usage.openOfficialPage': '打开官方用量页',
  'usage.status': '状态',
  'usage.reason': '原因',
  'usage.loading': '加载中…',
  'usage.unavailable': '{name}用量不可用',
  'usage.unlimited': '不限量',
  'usage.remainingQuota': '剩余 {remaining} / {entitlement}',
  'usage.remainingOf': '{name}剩余 {pct}',
  'usage.resetAt': '重置时间：{time}',
  'usage.window.toolCalls': '工具调用',
  'usage.window.premiumRequests': '高级请求',
  'usage.window.hours5': '5 小时',
  'usage.window.weekly': '每周',
  'usage.window.monthly': '每月',
  'usage.window.minutes': '{mins} 分钟',
  'usage.failure.not_configured': '未配置访问凭据',
  'usage.failure.not_signed_in': '尚未完成账号登录',
  'usage.failure.unsupported_account': '该账号暂不支持用量查询',
  'usage.failure.not_subscribed': '当前工作区没有 OpenCode Go 订阅',
  'usage.failure.workspace_unavailable': '无法确定 OpenCode 工作区，请重新登录并选择工作区',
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
  'account.relogin': 'Sign in again',
  'account.signOut': 'Sign out',
  'account.refresh': 'Refresh models',
  'account.signOutConfirm': 'Sessions pinned to this account cannot continue until it is signed in again.',
  'account.hiddenModels': '{count} hidden models',
  'model.hide': 'Hide',
  'model.unhide': 'Unhide',
  'model.hidden': 'Hidden',
  'model.hideHint':
    'Hidden models do not appear in the chat model picker. Conversations already using one keep working.',
  'model.showAll': 'Show all',
  'listing.catalogUnavailable': 'models.dev catalog unavailable; showing the built-in catalog',
  'listing.catalogEmpty': 'No usable chat models in the models.dev catalog; showing the built-in catalog',

  'add.title': 'Add account',
  'add.provider': 'Provider',
  'add.note.zcode': 'A browser window opens for Zhipu authorization; come back here once done.',
  'add.note.oauth': "Follows the provider's sign-in flow in your browser or with a device code.",
  'add.submit': 'Sign in',

  'signin.title': 'Sign in to {name}',
  'signin.waiting': 'Waiting for authorization',
  'signin.waitingHint': "We'll continue automatically when you finish. Keep this window open.",
  'signin.waitingInput': 'Waiting for your input',
  'signin.choosing': 'Choose a sign-in method',
  'signin.promptHint': "We'll continue automatically once you finish the step below.",
  'signin.finishing': 'Finishing sign-in…',
  'signin.finishingHint': 'Verifying the authorization and saving your account.',
  'signin.zcode':
    'Sign in to Zhipu in your browser and approve access; this window closes on its own afterwards.',
  'signin.browserTitle': 'Complete authorization in your browser',
  'signin.browserDesc': "Open the authorization page below. We'll continue automatically after you sign in.",
  'signin.browserDescCallback':
    "Open the authorization page and sign in. If it doesn't return automatically, paste the full callback URL from your browser's address bar.",
  'signin.browserDescCode':
    'Open the authorization page and sign in, then paste the authorization code shown on the page below.',
  'signin.openPage': 'Open authorization page',
  'signin.deviceTitle': 'Authorize with a device code',
  'signin.deviceDesc': 'Open the verification page, enter the code below, and approve access.',
  'signin.openVerify': 'Open verification page',
  'signin.copyLink': 'Copy link',
  'signin.copyCode': 'Copy code',
  'signin.copied': 'Copied',
  'signin.callbackTitle': 'Paste the callback URL',
  'signin.callbackHint':
    "Paste the full address from your browser after redirecting; we'll extract the authorization details and continue.",
  'signin.codeTitle': 'Paste the authorization code',
  'signin.codeHint': 'Paste the complete authorization code shown on the authorization page.',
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
  'usage.officialEntry': 'Usage',
  'usage.officialEntryLabel': '{name} official usage page',
  'usage.officialDescription':
    'This ChatGPT sign-in can make requests but cannot read plan limits. View them on the official usage page.',
  'usage.openOfficialPage': 'Open official usage page',
  'usage.status': 'Status',
  'usage.reason': 'Reason',
  'usage.loading': 'Loading…',
  'usage.unavailable': '{name} usage unavailable',
  'usage.unlimited': 'Unlimited',
  'usage.remainingQuota': '{remaining} / {entitlement} left',
  'usage.remainingOf': '{name}: {pct} left',
  'usage.resetAt': 'Resets at {time}',
  'usage.window.toolCalls': 'Tool calls',
  'usage.window.premiumRequests': 'Premium requests',
  'usage.window.hours5': '5 hours',
  'usage.window.weekly': 'Weekly',
  'usage.window.monthly': 'Monthly',
  'usage.window.minutes': '{mins} min',
  'usage.failure.not_configured': 'No access credential configured',
  'usage.failure.not_signed_in': 'Account not signed in yet',
  'usage.failure.unsupported_account': 'Usage is not available for this account yet',
  'usage.failure.not_subscribed': 'This workspace has no OpenCode Go subscription',
  'usage.failure.workspace_unavailable':
    'OpenCode workspace not identified; sign in again and choose a workspace',
  'usage.failure.authorization_changed': 'Authorization changed; query again',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-subscriptions': ModelsKey
  }
}

/** 消息描述子 → 展示文本：key 走词典插值，text 是不翻译的事实原样。 */
export function messageText(message: PanelMessage, t: ModelsT): string {
  return 'key' in message ? t(message.key, message.params) : message.text
}
