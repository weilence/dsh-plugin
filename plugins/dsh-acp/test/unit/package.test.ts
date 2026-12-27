import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

interface PackageMetadata {
  name: string
  bin: Record<string, string>
  repository?: { directory?: string }
}

describe('包元数据与兼容入口', () => {
  it('使用 dsh-acp 包名与目录，并保留旧 CLI 别名', async () => {
    const raw = await readFile(new URL('../../package.json', import.meta.url), 'utf8')
    const metadata = JSON.parse(raw) as PackageMetadata
    expect(metadata.name).toBe('@weilence/dsh-acp')
    expect(metadata.bin).toEqual({
      'dsh-acp': './lib/proxy.js',
      'dsh-acp-server': './lib/proxy.js',
    })
    expect(metadata.repository?.directory).toBe('plugins/dsh-acp')
  })
})
