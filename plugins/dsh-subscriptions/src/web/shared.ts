/** 插件侧共享事实：provider id / 标题基名 / 选中说明与未知形状描述，注册、凭据解析与结果解析共用。 */

/**
 * 国内（bigmodel family）智谱账号的搜索 provider id：路由键内嵌其后，
 * 多账号各自一条，官方「网页搜索提供方」点名值。
 */
export function zhipuSearchId(routeKey: string): string {
  return `zhipu-search:${routeKey}`
}

/** 国内智谱账号的网页阅读 provider id：同上，官方「网页获取提供方」点名值。 */
export function zhipuFetchId(routeKey: string): string {
  return `zhipu-fetch:${routeKey}`
}

/**
 * 官方设置页下拉的标题基名（按界面语言各一份）：账号标识由注册层以
 * `基名 (后缀)` 形式追加——seam 的 title 是单字符串，注册那一刻取定。
 */
export const SEARCH_PROVIDER_TITLES = { zh: '智谱联网搜索', en: 'Zhipu Web Search' } as const
export const FETCH_PROVIDER_TITLES = { zh: '智谱网页阅读', en: 'Zhipu Web Reader' } as const

/**
 * 选中该 provider 时官方页面在下拉下方展示的说明行（LocalizedText：en 必填，
 * 其余按界面语言小写语言 id 匹配，未命中回退 en）。
 */
export const SEARCH_PROVIDER_DESCRIPTION = {
  en: "Runs web search through this account's Zhipu GLM Coding Plan.",
  zh: '经该账号的智谱 GLM Coding Plan 执行联网搜索。',
} as const
export const FETCH_PROVIDER_DESCRIPTION = {
  en: "Fetches page content through this account's Zhipu web reader; returns extracted Markdown.",
  zh: '经该账号的智谱网页阅读抓取页面，返回提取的 Markdown 正文。',
} as const

/** 一句话描述未知形状（诊断用，不展开内容）。 */
export function describeShape(value: unknown): string {
  if (Array.isArray(value)) return `数组(${value.length} 项)`
  if (typeof value === 'object' && value !== null) {
    return `对象(${Object.keys(value).slice(0, 5).join(', ')})`
  }
  return typeof value
}
