// 宿主运行时版本探测：必须从宿主入口解析宿主实际加载的 app-boot，不能命中
// 本插件 devDependencies 里的旧副本；解析不到返回 null（调用方显式中止）。

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readHostDshVersion } from '../../src/hostversion'

describe('readHostDshVersion', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-remote-hostversion-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  async function writeAppBoot(base: string, version: string): Promise<void> {
    const dir = join(base, 'node_modules', '@deepseek-ai', 'dsh-app-boot')
    await mkdir(join(dir, 'lib'), { recursive: true })
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version, main: 'lib/index.js' }),
    )
    await writeFile(join(dir, 'lib', 'index.js'), 'export {}\n')
  }

  it('从宿主入口解析宿主 app-boot 的版本（不受插件目录自己的旧副本影响）', async () => {
    await writeAppBoot(join(root, 'host'), '0.3.0-rc.4')
    await writeAppBoot(join(root, 'plugin'), '0.3.0-rc.2')
    const hostEntry = join(root, 'host', 'lib', 'index.js')
    const pluginEntry = join(root, 'plugin', 'lib', 'index.js')
    await mkdir(join(root, 'host', 'lib'), { recursive: true })
    await mkdir(join(root, 'plugin', 'lib'), { recursive: true })
    await writeFile(hostEntry, 'export {}\n')
    await writeFile(pluginEntry, 'export {}\n')

    expect(readHostDshVersion(hostEntry)).toBe('0.3.0-rc.4')
    // 同一台机器上，从插件入口解析会先命中它自己的 rc.2——这正是旧实现的问题。
    expect(readHostDshVersion(pluginEntry)).toBe('0.3.0-rc.2')
  })

  it('宿主入口缺失 / 包缺版本 → null', async () => {
    expect(readHostDshVersion(undefined)).toBeNull()
    expect(readHostDshVersion('')).toBeNull()

    const dir = join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot')
    await mkdir(join(dir, 'lib'), { recursive: true })
    await writeFile(join(dir, 'lib', 'index.js'), 'export {}\n')
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', main: 'lib/index.js' }),
    )
    const entry = join(root, 'lib', 'index.js')
    await mkdir(join(root, 'lib'), { recursive: true })
    await writeFile(entry, 'export {}\n')
    expect(readHostDshVersion(entry)).toBeNull()
  })

  it('宿主入口经符号链接暴露时，按真实路径读到宿主实际加载的 app-boot', async () => {
    // pnpm 全局安装的布局：顶层 node_modules 只有指向包目录的符号链接，app-boot
    // 只出现在链接目标的同级目录里，从顶层的链接路径解析会找不到它。
    const hostPackage = join(root, 'store', 'dsh')
    await writeAppBoot(hostPackage, '0.3.0-rc.4')
    await mkdir(join(hostPackage, 'lib'), { recursive: true })
    await writeFile(join(hostPackage, 'lib', 'index.js'), 'export {}\n')
    const topLevel = join(root, 'bin', 'node_modules', '@deepseek-ai', 'dsh')
    await mkdir(join(topLevel, '..'), { recursive: true })
    await symlink(hostPackage, topLevel, process.platform === 'win32' ? 'junction' : 'dir')
    const hostEntry = join(topLevel, 'lib', 'index.js')

    expect(readHostDshVersion(hostEntry)).toBe('0.3.0-rc.4')
  })
})
