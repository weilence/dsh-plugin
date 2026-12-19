import { describe, expect, it } from 'vitest'
import type { GitCommitInfo } from '../../src/shared'
import {
  AUTHOR_TONE_COUNT,
  authorInitials,
  authorTone,
  buildFileTree,
  commitTone,
  commitType,
  compareFilePaths,
  filterCommits,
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

describe('提交类型徽标', () => {
  it('解析 conventional 前缀，大小写与 scope / 破坏标记不敏感；非规范主题不猜', () => {
    expect(commitType('feat: 新增面板')).toBe('feat')
    expect(commitType('FIX(git)!: 修复解析')).toBe('fix')
    expect(commitType('refactor(client): 收窄 props')).toBe('refactor')
    expect(commitType('feature: 不是规范类型')).toBeNull()
    expect(commitType('add feature')).toBeNull()
    expect(commitType('feat(x):冒号后无空格')).toBeNull()
  })

  it('tone 映射：feat 蓝、fix 绿、perf 琥珀、revert 红，其余中性', () => {
    expect(commitTone('feat')).toBe('info')
    expect(commitTone('fix')).toBe('success')
    expect(commitTone('perf')).toBe('warning')
    expect(commitTone('revert')).toBe('danger')
    expect(commitTone('docs')).toBe('neutral')
    expect(commitTone('chore')).toBe('neutral')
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

describe('引用筛选', () => {
  const commits = [
    commit({ hash: 'a' + '0'.repeat(39), subject: 'feat: one', branches: ['dev'], tags: ['v2'] }),
    commit({
      hash: 'b' + '0'.repeat(39),
      subject: 'fix: two',
      branches: ['main'],
      remotes: ['origin/dev'],
      tags: ['v1'],
    }),
    commit({
      hash: 'c' + '0'.repeat(39),
      subject: 'chore: three',
      authorName: 'Han Meimei',
      authorEmail: 'han@example.com',
    }),
  ]

  it('选项去重：本地分支（HEAD 置顶）→ 远端 → 标签，各按字母序', () => {
    expect(refOptions(commits, 'main')).toEqual([
      { id: 'branch/main', label: 'main' },
      { id: 'branch/dev', label: 'dev' },
      { id: 'remote/origin/dev', label: 'origin/dev' },
      { id: 'tag/v1', label: 'v1' },
      { id: 'tag/v2', label: 'v2' },
    ])
    expect(refOptions(commits, undefined)[0]).toEqual({ id: 'branch/dev', label: 'dev' })
  })

  it('搜索匹配主题 / 作者 / 哈希（不区分大小写），引用按命名空间匹配，两者取交集', () => {
    expect(filterCommits(commits, { query: 'FIX', ref: null }).map((c) => c.subject)).toEqual(['fix: two'])
    expect(filterCommits(commits, { query: 'meimei', ref: null }).map((c) => c.subject)).toEqual([
      'chore: three',
    ])
    expect(filterCommits(commits, { query: 'B000', ref: null }).map((c) => c.subject)).toEqual(['fix: two'])
    expect(filterCommits(commits, { query: '  ', ref: null })).toHaveLength(3)
    expect(filterCommits(commits, { query: '', ref: 'branch/dev' }).map((c) => c.subject)).toEqual([
      'feat: one',
    ])
    expect(filterCommits(commits, { query: '', ref: 'tag/v1' }).map((c) => c.subject)).toEqual(['fix: two'])
    expect(filterCommits(commits, { query: 'fix', ref: 'tag/v1' })).toHaveLength(1)
    expect(filterCommits(commits, { query: 'feat', ref: 'tag/v1' })).toHaveLength(0)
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
