import { defineDshPluginConfig } from '@dsh-plugins/tsdown-config'

// host half 为 no-op、无运行时依赖；client half 的第三方 import 只有 react
// （宿主模块表供给），本仓 workspace 包（client-ui / shared）构建期内联，
// 无需 onlyBundle 名单。
export default defineDshPluginConfig({
  // id 恒等于 package.json name（client bundle 的 ModuleLoader 注册键）
  id: '@weilence/dsh-mcp',
  // Loader 仅剩 type 引用（值 import 的 Group 由宿主模块表解析，neverBundle 外置），
  // 名单留空：挂着会被构建器提示从未进产物。
  host: { bundle: [] },
  client: {},
})
