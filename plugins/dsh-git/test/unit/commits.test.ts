import { describe, expect, it } from 'vitest'
import type { GitCommitInfo } from '../../src/shared'
import {
  AUTHOR_TONE_COUNT,
  authorInitials,
  authorTone,
  commitTone,
  commitType,
  dateGroup,
  filterCommits,
  groupFilesByDir,
  refOptions,
  sameGroup,
} from '../../src/client/commits'
import { lanesBelow, layoutLanes } from '../../src/client/graph'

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

describe('日期分组', () => {
  // 2026-12-16 是周三；本周一为 12-14
  const at = (day: number, hour = 12): number => new Date(2026, 11, day, hour).getTime()
  const now = at(16, 15)

  it('今天、昨天、本周（周一起算）、更早按月', () => {
    expect(dateGroup(at(16, 1), now)).toEqual({ kind: 'today' })
    expect(dateGroup(at(17, 9), now)).toEqual({ kind: 'today' })
    expect(dateGroup(at(15), now)).toEqual({ kind: 'yesterday' })
    expect(dateGroup(at(14, 1), now)).toEqual({ kind: 'week' })
    expect(dateGroup(at(13, 23), now)).toEqual({ kind: 'month', year: 2026, month: 11 })
    expect(dateGroup(at(2), now)).toEqual({ kind: 'month', year: 2026, month: 11 })
    expect(dateGroup(new Date(2026, 10, 20).getTime(), now)).toEqual({ kind: 'month', year: 2026, month: 10 })
  })

  it('sameGroup：同 kind 即同组，月分组还要同年月', () => {
    expect(sameGroup({ kind: 'week' }, { kind: 'week' })).toBe(true)
    expect(sameGroup({ kind: 'today' }, { kind: 'yesterday' })).toBe(false)
    expect(
      sameGroup({ kind: 'month', year: 2026, month: 11 }, { kind: 'month', year: 2026, month: 11 }),
    ).toBe(true)
    expect(
      sameGroup({ kind: 'month', year: 2026, month: 11 }, { kind: 'month', year: 2026, month: 10 }),
    ).toBe(false)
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

describe('文件分组', () => {
  it('按目录分组保持输入顺序，根目录为空串', () => {
    const groups = groupFilesByDir([
      { path: 'README.md' },
      { path: 'src/a.ts' },
      { path: 'src/b.ts' },
      { path: 'docs/x.md' },
      { path: 'src/c.ts' },
    ])
    expect(groups.map((group) => [group.dir, group.files.map((file) => file.path)])).toEqual([
      ['', ['README.md']],
      ['src', ['src/a.ts', 'src/b.ts', 'src/c.ts']],
      ['docs', ['docs/x.md']],
    ])
  })
})

describe('分隔带泳道', () => {
  it('lanesBelow = 穿越线 ∪ 出边目标', () => {
    const { rows } = layoutLanes([
      { hash: 'a', parents: ['b', 'c'] },
      { hash: 'b', parents: ['d'] },
      { hash: 'c', parents: ['d'] },
      { hash: 'd', parents: [] },
    ])
    // 第一行 a：首父 b 留在本泳道、次父 c 开新泳道 → 行底两条线延伸
    expect(lanesBelow(rows[0]!).sort()).toEqual([0, 1])
    // 末行 d：无父提交、无穿越 → 行底无线
    expect(lanesBelow(rows[3]!)).toEqual([])
  })
})
