import { describe, expect, it } from 'vitest'
import type { GitCommitInfo, GitRefs } from '../../src/shared'
import {
  AUTHOR_TONE_COUNT,
  authorInitials,
  authorTone,
  buildFileTree,
  compareFilePaths,
  groupBadges,
  refOptions,
} from '../../src/client/commits'

function commit(overrides: Partial<GitCommitInfo> = {}): GitCommitInfo {
  return {
    hash: 'c3a1f9e' + '0'.repeat(33),
    parents: [],
    authorName: 'Li Lei',
    authorEmail: 'lilei@example.com',
    timestamp: 1_700_000_000,
    subject: 'merge feature',
    body: '',
    branches: [],
    remotes: [],
    tags: [],
    ...overrides,
  }
}

describe('引用徽标', () => {
  const full = commit({
    branches: ['dev', 'main'],
    headBranch: 'main',
    remotes: ['origin/main', 'origin/dev'],
    tags: ['v1', 'v2'],
  })

  it('第一个着色引用（HEAD 分支）出完整徽标；上游分支单独成组；无色调引用按图标分组计数，默认不显示', () => {
    expect(groupBadges(full, 'origin/main', 'filter')).toEqual([
      { icon: 'branch', tone: 'head', name: 'main', count: 1 },
      { icon: 'remote', tone: 'remote', name: undefined, count: 1 },
    ])
    expect(groupBadges(full, 'origin/main', 'all')).toEqual([
      { icon: 'branch', tone: 'head', name: 'main', count: 1 },
      { icon: 'remote', tone: 'remote', name: undefined, count: 1 },
      { icon: 'branch', tone: undefined, name: undefined, count: 1 },
      { icon: 'remote', tone: undefined, name: undefined, count: 1 },
      { icon: 'tag', tone: undefined, name: undefined, count: 2 },
    ])
    expect(groupBadges(full, 'origin/main', 'off')).toEqual([])
  })

  it('没有着色引用时不设完整徽标；没有上游时远端引用也无色调', () => {
    expect(groupBadges(commit({ branches: ['dev'], tags: ['v1'] }), undefined, 'all')).toEqual([
      { icon: 'branch', tone: undefined, name: undefined, count: 1 },
      { icon: 'tag', tone: undefined, name: undefined, count: 1 },
    ])
    expect(groupBadges(commit({ branches: ['dev'], tags: ['v1'] }), undefined, 'filter')).toEqual([])
    expect(groupBadges(commit({ branches: ['main'], headBranch: 'main' }), undefined, 'filter')).toEqual([
      { icon: 'branch', tone: 'head', name: 'main', count: 1 },
    ])
  })
})

describe('引用筛选选项', () => {
  it('本地分支（HEAD 置顶）→ 远端 → 标签，保持 host 给出的字母序', () => {
    const refs: GitRefs = {
      branches: ['dev', 'main'],
      remotes: ['origin/dev', 'origin/main'],
      tags: ['v1', 'v2'],
    }
    expect(refOptions(refs, 'main')).toEqual([
      { id: 'branch/main', label: 'main' },
      { id: 'branch/dev', label: 'dev' },
      { id: 'remote/origin/dev', label: 'origin/dev' },
      { id: 'remote/origin/main', label: 'origin/main' },
      { id: 'tag/v1', label: 'v1' },
      { id: 'tag/v2', label: 'v2' },
    ])
    expect(refOptions(refs, undefined)[0]).toEqual({ id: 'branch/dev', label: 'dev' })
    expect(refOptions({ branches: [], remotes: [], tags: [] }, 'main')).toEqual([])
  })
})

describe('文件排序', () => {
  it('VS Code 资源管理器同款：逐段比较、大小写不敏感、数字感知，每级目录排在文件之前', () => {
    const sorted = [
      'src/file10.ts',
      'README.md',
      'src/file2.ts',
      'src/sub/x.ts',
      'docs/Guide.md',
      'docs/guide-old.md',
      'a.txt',
      'a/b.txt',
    ].sort(compareFilePaths)
    expect(sorted).toEqual([
      'a/b.txt',
      'docs/guide-old.md',
      'docs/Guide.md',
      'src/sub/x.ts',
      'src/file2.ts',
      'src/file10.ts',
      'a.txt',
      'README.md',
    ])
    expect(compareFilePaths('x.ts', 'x.ts')).toBe(0)
  })

  it('按路径建树：同级节点同一比较器（目录在前、自然序），重命名按新路径归位', () => {
    const tree = buildFileTree([
      { path: 'README.md' },
      { path: 'src/a.ts' },
      { path: 'src/deep/b.ts' },
      { path: 'src/c.ts' },
      { path: 'docs/x.md' },
      { path: 'docs/moved.md' },
    ])
    const shape = (nodes: ReturnType<typeof buildFileTree<{ path: string }>>): unknown =>
      nodes.map((node) =>
        node.kind === 'dir' ? [`d:${node.path}`, shape(node.children)] : `f:${node.file.path}`,
      )
    expect(shape(tree)).toEqual([
      ['d:docs', ['f:docs/moved.md', 'f:docs/x.md']],
      ['d:src', [['d:src/deep', ['f:src/deep/b.ts']], 'f:src/a.ts', 'f:src/c.ts']],
      'f:README.md',
    ])
    // 空清单 → 空树；无目录的路径直接是根级文件
    expect(buildFileTree([])).toEqual([])
    expect(shape(buildFileTree([{ path: 'a.txt' }]))).toEqual(['f:a.txt'])
  })
})

describe('作者头像', () => {
  it('色调按邮箱稳定取模；首字母取首词与末词首字，单词名取前两字', () => {
    expect(authorTone('lilei@example.com')).toBe(authorTone('lilei@example.com'))
    expect(authorTone('han@example.com')).toBeGreaterThanOrEqual(0)
    expect(authorTone('han@example.com')).toBeLessThan(AUTHOR_TONE_COUNT)
    expect(authorInitials('Li Lei')).toBe('LL')
    expect(authorInitials('  han   meimei ')).toBe('HM')
    expect(authorInitials('weile')).toBe('WE')
    expect(authorInitials('韩梅')).toBe('韩梅')
    expect(authorInitials('')).toBe('?')
  })
})
