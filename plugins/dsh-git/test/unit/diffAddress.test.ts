import { describe, expect, it } from 'vitest'
import { diffFileName, gitDiffAddress, parseGitDiffAddress } from '../../src/client/diffAddress'
import type { GitDiffRequest } from '../../src/shared'

describe('文件差异资源地址', () => {
  it('提交与工作区请求都能往返，重命名保留旧路径', () => {
    const requests: GitDiffRequest[] = [
      {
        repo: '/workspace/my repo',
        path: 'src/new name.ts',
        oldPath: 'src/old name.ts',
        source: { kind: 'commit', hash: 'a1b2c3d', base: '00ff11' },
      },
      { repo: '/workspace/repo', path: 'a.txt', source: { kind: 'working' } },
    ]
    for (const request of requests) {
      const address = gitDiffAddress(request)
      expect(address.startsWith('dsh-resource://git-diff/')).toBe(true)
      expect(parseGitDiffAddress(address)).toEqual(request)
      expect(diffFileName(request)).toBe(request.path.slice(request.path.lastIndexOf('/') + 1))
    }
  })

  it('不是该资源或形状不完整时解析失败', () => {
    expect(parseGitDiffAddress('dsh-resource://file/session/s/a.txt')).toBeUndefined()
    expect(parseGitDiffAddress('dsh-resource://git-diff/%E0%A4%A')).toBeUndefined()
    expect(parseGitDiffAddress('dsh-resource://git-diff/not-json')).toBeUndefined()
    const invalid: unknown[] = [
      { repo: '/workspace', path: '', source: { kind: 'working' } },
      { repo: '/workspace', path: 'a.ts', source: { kind: 'working', extra: true }, oldPath: 1 },
      { repo: '/workspace', path: 'a.ts', source: { kind: 'branch', name: 'main' } },
      { repo: '/workspace', path: 'a.ts', source: { kind: 'commit', hash: '' } },
      { repo: '/workspace', path: 'a.ts', source: { kind: 'commit', hash: 'abc', base: 1 } },
    ]
    for (const request of invalid) {
      expect(
        parseGitDiffAddress(`dsh-resource://git-diff/${encodeURIComponent(JSON.stringify(request))}`),
      ).toBeUndefined()
    }
  })
})
