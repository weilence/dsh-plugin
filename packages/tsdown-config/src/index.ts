import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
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

// 0.3.0 起样式由宿主 renderer 按 meta.stylesheets 安装：<style> 带 data-plugin +
// data-path（键即包内路径），插件禁用/热替换时样式随之移除，不再残留到刷新；
// factory 执行期自装 <style> 的旧形态会被宿主原样保留（Modules 不删），故必须走 meta。
// CSS 文本改经 meta 携带后虚拟模块不再有副作用，client-ui 未被引用的组件可正常摇树。
const CLIENT_FOOTER = 'return module.exports; } });'

// 收集 .module.css 编译产物：键为包内路径，值为编译后 CSS 文本（meta.stylesheets 用）。
type CssSheetMap = Map<string, string>

// meta.stylesheets 的键须是样式在所属包内的路径（renderer 据此写 data-path）。
// 内联的 workspace 源码（如 client-ui）不属于构建 cwd，向上找最近的 package.json
// 定位包根，得到稳定且与构建目录无关的键。
function packageRelativePath(fileId: string): string {
  let dir = dirname(fileId)
  for (;;) {
    const parent = dirname(dir)
    if (existsSync(resolvePath(dir, 'package.json')) || parent === dir) break
    dir = parent
  }
  return relative(dir, fileId).replace(/\\/g, '/')
}

function cssModulesMeta(sheetByPath: CssSheetMap): TsdownPlugin {
  return {
    name: 'dsh-css-modules-meta',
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
      sheetByPath.set(packageRelativePath(fileId), code.toString())
      return `export default ${JSON.stringify(classMap)};`
    },
  }
}

// footer 用 AddonFunction（rolldown 在模块渲染完成后求值，届时 CSS 已收集完）：
// meta 是 thunk，宿主在模块物化后才求值；text(context) 的 context 留作载体资源
// （context.asset()）解析入口，当前 CSS 无 url() 引用，直接返回文本。
function clientFooter(sheetByPath: CssSheetMap): string {
  if (sheetByPath.size === 0) return CLIENT_FOOTER
  const entries = [...sheetByPath]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([path, code]) => `${JSON.stringify(path)}: { text: context => ${JSON.stringify(code)} }`)
    .join(', ')
  return `return module.exports; }, meta: () => ({ stylesheets: { ${entries} } }) });`
}

// client 基座 external，对齐 DSH 宿主模块表（0.3.0 起 React 19 由 dsh-client-ui-react
// 承载；ui-slots / ui-primitives / ui-dockkit 是 immediately 动态插件包，源码统一走
// 官方推荐的 <包名>/client 子路径，混进产物会启动即失败）
const PLATFORM_CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-react',
  '@deepseek-ai/dsh-client-ui-slots/client',
  '@deepseek-ai/dsh-client-ui-primitives/client',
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
  const sheetByPath: CssSheetMap = new Map()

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
    plugins: [cssModulesMeta(sheetByPath)],
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: () => clientFooter(sheetByPath),
    },
  }

  return defineConfig([hostConfig, clientConfig])
}
