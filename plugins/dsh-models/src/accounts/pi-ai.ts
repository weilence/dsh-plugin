import { findPackageJSON } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

type PiAiProvidersModule = typeof import('@earendil-works/pi-ai/providers/all')
export type { PiAiProvidersModule }

// 账号路由的 Provider 对象必须来自宿主 dsh-llm-pi-ai 实际依赖的那一份 pi-ai：两份
// pi-ai 的内置目录可能不同，PiAiAdapter 按自己那一份的形状读取模型。pi-ai 的 exports
// 只有 import 条件，createRequire 解析不到；findPackageJSON 走同一条 node_modules
// 查找但不经 exports。旧 Node 没有该 API 时退回插件自带的副本。
async function loadHostPiAi(): Promise<PiAiProvidersModule | undefined> {
  if (typeof findPackageJSON !== 'function') return undefined
  try {
    const adapter = import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai')
    const manifest = findPackageJSON('@earendil-works/pi-ai', adapter)
    if (manifest === undefined) return undefined
    const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      exports: Record<string, { import?: string } | undefined>
    }
    const target = exports['./providers/*']?.import
    if (target === undefined) return undefined
    const entry = pathToFileURL(join(dirname(manifest), target.replace('*', 'all'))).href
    return (await import(entry)) as PiAiProvidersModule
  } catch {
    return undefined
  }
}

export async function loadPiAi(): Promise<PiAiProvidersModule> {
  return (await loadHostPiAi()) ?? import('@earendil-works/pi-ai/providers/all')
}
