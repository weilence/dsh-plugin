import { defineDshPluginConfig } from '@dsh-plugins/tsdown-config'

export default defineDshPluginConfig({
  id: '@weilence/dsh-git',
  host: { bundle: [] },
  // 浏览器路径助手不在宿主 client 模块表里，随 client 产物内联（与 primitives 同款）。
  client: { bundle: ['@deepseek-ai/dsh-util-workspace-path'] },
})
