import { defineDshPluginConfig } from '@dsh-plugins/tsdown-config'
import { defineConfig } from 'tsdown'

const plugin = defineDshPluginConfig({
  id: '@weilence/dsh-acp-server',
  host: {},
})

// 代理 CLI 独立于宿主模块表：只依赖 node 内建模块，随包发布 lib/proxy.js。
const proxy = defineConfig({
  name: '@weilence/dsh-acp-server/proxy',
  entry: { proxy: 'src/proxy.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  sourcemap: false,
  clean: false,
  banner: '#!/usr/bin/env node',
})

export default [plugin, proxy]
