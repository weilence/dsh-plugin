import { readFile } from 'node:fs/promises'
import { dirname, relative, resolve as resolvePath } from 'node:path'
import { transform } from 'lightningcss'
import { defineConfig, type TsdownPlugin, type UserConfig } from 'tsdown'

export interface DshPluginHalfOptions {
  entry?: string
  external?: string[]
  bundle?: string[]
}

export interface DshPluginBuildOptions {
  id: string
  /** 缺省表示 host-only 插件：不产出 client bundle，package.json 也不声明 dsh.client */
  client?: DshPluginHalfOptions
  host?: DshPluginHalfOptions
}

const CSS_VIRTUAL_PREFIX = '\0dsh-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'

function cssModulesInline(pluginId: string): TsdownPlugin {
  return {
    name: 'dsh-css-modules-inline',
    resolveId(source: string, importer?: string) {
      if (!source.endsWith('.module.css')) return null
      const abs = importer !== undefined ? resolvePath(dirname(importer), source) : source
      return CSS_VIRTUAL_PREFIX + abs + CSS_VIRTUAL_SUFFIX
    },
    async load(virtualId: string) {
      if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
      const fileId = virtualId.slice(CSS_VIRTUAL_PREFIX.length, -CSS_VIRTUAL_SUFFIX.length)
      this.addWatchFile(fileId)
      const source = await readFile(fileId)
      const { code, exports: cssExports } = transform({
        filename: fileId,
        code: source,
        cssModules: { pattern: '[hash]_[local]' },
        minify: true,
      })
      const classMap = Object.fromEntries(
        Object.entries(cssExports ?? {})
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([local, exp]) => [local, exp.name] as const),
      )
      const tagId = `${pluginId}/${relative(process.cwd(), fileId).replace(/\\/g, '/')}`
      return `const css = ${JSON.stringify(code.toString())};
const tagId = ${JSON.stringify(tagId)};
if (typeof document !== 'undefined') {
  let tag = document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']');
  if (tag === null) {
    tag = document.createElement('style');
    tag.dataset.plugin = ${JSON.stringify(pluginId)};
    tag.dataset.pluginCss = tagId;
    document.head.appendChild(tag);
  }
  tag.textContent = css;
}
export default ${JSON.stringify(classMap)};`
    },
  }
}

// client 基座 external，对齐 DSH 宿主模块表（0.3.0 起 React 19 由 dsh-client-ui-react
// 承载；ui-slots / ui-primitives / ui-dockkit 是 immediately 动态插件包，包根与
// /client 子路径都在宿主模块表上，一律外置，混进产物会启动即失败）
const PLATFORM_CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-react',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-slots/client',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  '@deepseek-ai/dsh-client-ui-dockkit',
  '@deepseek-ai/dsh-client-ui-dockkit/client',
]

// host 基座 external：@deepseek-ai/* 平台包一律外置（运行期由宿主供给，与 client
// 的显式名单同理——client 名录受宿主 seed 表限制须精确，host 模块解析供给全部平台包，
// 通配即可）。插件不声明 peerDependencies 后 tsdown 不再按 peer 自动外置，须在此兜底。
export function defineDshPluginConfig(options: DshPluginBuildOptions) {
  const { id, client, host } = options

  const hostExternalSet = new Set(host?.external ?? [])

  const hostConfig: UserConfig = {
    name: id,
    entry: { index: host?.entry ?? 'src/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: false,
    clean: false,
    deps: {
      neverBundle: (specifier: string) =>
        specifier.startsWith('@deepseek-ai/') || hostExternalSet.has(specifier),
      onlyBundle: host?.bundle,
    },
  }

  // client 缺省即 host-only 插件，不产出第二段构建
  if (client === undefined) return defineConfig(hostConfig)

  const clientExternalsSet = new Set([...PLATFORM_CLIENT_EXTERNALS, ...(client.external ?? [])])

  const clientConfig: UserConfig = {
    name: `${id}/client`,
    entry: { client: client.entry ?? 'src/client.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    clean: false,
    deps: {
      neverBundle: (specifier: string) => clientExternalsSet.has(specifier),
      onlyBundle: client.bundle,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production' }),
    },
    inputOptions: {
      resolve: {
        conditionNames: ['production', 'browser', 'import', 'module', 'default'],
      },
    },
    plugins: [cssModulesInline(id)],
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  }

  return defineConfig([hostConfig, clientConfig])
}
