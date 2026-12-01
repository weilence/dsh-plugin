/** 凭据记录的 scope：本插件的注册名，记录 id 即账号路由键。 */
export const RECORD_SCOPE = 'dsh-models'

// 标识并入路由键 `<provider>-<标识>`；首位须为字母数字，拼接后仍满足凭据记录 id 的语法。
const LABEL_PATTERN = /^[a-z0-9][a-z0-9-]*$/

export function isAccountLabel(value: string): boolean {
  return LABEL_PATTERN.test(value)
}

export function routeKeyFor(provider: string, label?: string): string {
  return label === undefined || label.length === 0 ? provider : `${provider}-${label}`
}

export function labelOf(routeKey: string, provider: string): string | undefined {
  return routeKey === provider ? undefined : routeKey.slice(provider.length + 1)
}

/** 首个账号占用 `<provider>`，其余依次取 `-2`、`-3`… 中第一个空闲的键。 */
export function nextRouteKey(provider: string, taken: ReadonlySet<string>): string {
  if (!taken.has(provider)) return provider
  for (let index = 2; ; index += 1) {
    const candidate = `${provider}-${index}`
    if (!taken.has(candidate)) return candidate
  }
}

/** 模型选择器里显示的路由名：Provider 名，多账号时带标识后缀区分。 */
export function routeDisplayName(providerName: string, label: string | undefined): string {
  return label === undefined ? providerName : `${providerName} (${label})`
}
