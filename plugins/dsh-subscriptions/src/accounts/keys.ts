/** 凭据记录的 scope：本插件的注册名，记录 id 即账号路由键。 */
export const RECORD_SCOPE = 'dsh-subscriptions'

/** 路由键去掉 Provider 前缀后的部分（`<provider>-2` 的 `2`）；首个账号没有。 */
export function suffixOf(routeKey: string, provider: string): string | undefined {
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

/** 模型选择器里显示的路由名：Provider 名，多账号时带后缀区分。 */
export function routeDisplayName(providerName: string, suffix: string | undefined): string {
  return suffix === undefined ? providerName : `${providerName} (${suffix})`
}
