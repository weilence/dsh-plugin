import { describe, expect, it } from 'vitest'
import { parseStatus } from '../../src/log'

/** 实证（test/integration/status.test.ts）：-z 下头行与条目都以 NUL 终止，列字母用 `.` 表示未修改。 */
const HEADERS = '# branch.oid 32ee82cde5e0292b431cb32347c77f10e3e70b52\0# branch.head main\0'

describe('git status porcelain v2 解析', () => {
  it('头行给上游与领先 / 落后；无上游或缺省', () => {
    expect(parseStatus(`${HEADERS}# branch.upstream origin/main\0# branch.ab +3 -1\0`)).toEqual({
      upstream: 'origin/main',
      ahead: 3,
      behind: 1,
      files: [],
    })
    expect(parseStatus(`${HEADERS}# branch.ab +0 -0\0`)).toEqual({ ahead: 0, behind: 0, files: [] })
  })

  it('普通变更的两列字母；`.` 与空格为 null，T 并入 M', () => {
    const record = (xy: string, path: string): string =>
      `1 ${xy} N... 100644 100644 100644 0000000000000000000000000000000000000000 209a68ba468602c684fdb54ec0f67d0870aace17 ${path}\0`
    expect(parseStatus(record('AM', 'staged.txt')).files).toEqual([
      { path: 'staged.txt', staged: 'A', unstaged: 'M', untracked: false },
    ])
    expect(parseStatus(record('.M', 'wip.txt')).files[0]).toMatchObject({ staged: null, unstaged: 'M' })
    expect(parseStatus(record('D.', 'gone.txt')).files[0]).toMatchObject({ staged: 'D', unstaged: null })
    expect(parseStatus(record(' T', 'type.txt')).files[0]).toMatchObject({ staged: null, unstaged: 'M' })
    expect(parseStatus(record('MM', 'both.txt')).files[0]).toMatchObject({ staged: 'M', unstaged: 'M' })
  })

  it('重命名记录的旧路径是独立的 NUL 单元；路径含空格不被拆散', () => {
    const output =
      '2 R. N... 100644 100644 100644 0000000000000000000000000000000000000000 209a68ba468602c684fdb54ec0f67d0870aace17 R100 new name.txt\0old name.txt\0'
    expect(parseStatus(output).files).toEqual([
      { path: 'new name.txt', oldPath: 'old name.txt', staged: 'R', unstaged: null, untracked: false },
    ])
  })

  it('未跟踪与未合并记录', () => {
    expect(parseStatus('? newdir/note.md\0').files).toEqual([
      { path: 'newdir/note.md', staged: null, unstaged: null, untracked: true },
    ])
    const unmerged =
      'u UU N... 100644 100644 100644 100644 0000000000000000000000000000000000000000 0000000000000000000000000000000000000000 0000000000000000000000000000000000000000 file.txt\0'
    expect(parseStatus(unmerged).files).toEqual([
      { path: 'file.txt', staged: 'U', unstaged: 'U', untracked: false },
    ])
  })

  it('头行以换行而非 NUL 终止时同样能拆出头行与首个条目', () => {
    const output =
      '# branch.oid abc\0# branch.head main\n# branch.upstream origin/main\n# branch.ab +1 -0\n1 M. N... 100644 100644 100644 a b file.txt\0'
    expect(parseStatus(output)).toEqual({
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      files: [{ path: 'file.txt', staged: 'M', unstaged: null, untracked: false }],
    })
  })
})
