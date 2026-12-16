import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packPackage } from '../../src/index'

// packPackage 的端到端打包语义由 test/integration/pack.test.ts 真跑 pnpm 覆盖
// （Windows 按约定跳过）；这里锁定两个本机拦截分支——解析不到 pnpm 的显式
// 报错（集成测不了：Windows 跳过，环境修好后再也遇不到，注入是最可靠的
// 事实源）与缺 JS 产物的显式报错（发生在 spawn 之前，不真跑 pnpm）。
describe('packPackage 的 pnpm 解析口径', () => {
  it('win32 解析不到 pnpm → 抛可读的显式错误，不经 shell', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-remote-packunit-'))
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@x/y', version: '0.0.0' }), 'utf8')
      await expect(packPackage(dir, { win32: true, resolvePnpm: () => null })).rejects.toThrow(
        '本机未找到 pnpm',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('包根有 package.json 而无任何 JS 产物 → 显式报错（spawn 之前拦截）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-remote-packnojs-'))
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@x/y', version: '0.0.0' }), 'utf8')
      await expect(packPackage(dir, { win32: true, resolvePnpm: () => 'C:\\pnpm.exe' })).rejects.toThrow(
        '没有任何构建产物',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
