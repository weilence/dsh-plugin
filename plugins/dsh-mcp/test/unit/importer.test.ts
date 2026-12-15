import { describe, expect, it } from 'vitest'
import type { CustomServersList, ServerDraft } from '@deepseek-ai/dsh-client-ui-connectors/types'
import {
  credentialPrefix,
  currentList,
  draftOfRow,
  importRows,
  nameConflicts,
  rowProblems,
  type ConnectorsFace,
  type ImportOutcome,
} from '../../src/importer'
import { fromStandardJson, type JsonRow } from '../../src/mcpConfig'
import { messageText } from '../../src/client/locales'
import { makeT } from '../i18n'

const rowsOf = (text: string): JsonRow[] => fromStandardJson(text).rows

describe('draftOfRow', () => {
  it('stdio 行：command / args / env / cwd 全量映射，auth 固定 none', () => {
    const [row] = rowsOf(
      JSON.stringify({
        mcpServers: {
          a: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: { K: 'v' }, cwd: '/tmp' },
        },
      }),
    )
    expect(draftOfRow(row!)).toEqual({
      name: 'a',
      transport: 'stdio',
      url: '',
      headers: [],
      command: 'npx',
      args: ['-y', 'pkg'],
      env: [{ key: 'K', value: 'v', secret: false }],
      cwd: '/tmp',
      auth: 'none',
      token: '',
      clientId: '',
      scope: '',
    } satisfies ServerDraft)
  })

  it('HTTP 行：headers 映射为普通键值行（secret=false，含 Authorization 原样保留）', () => {
    const [row] = rowsOf(
      JSON.stringify({
        mcpServers: {
          b: { type: 'http', url: 'https://x/mcp', headers: { Authorization: 'Bearer t', 'X-A': '1' } },
        },
      }),
    )
    const draft = draftOfRow(row!)
    expect(draft.transport).toBe('streamable-http')
    expect(draft.url).toBe('https://x/mcp')
    expect(draft.headers).toEqual([
      { key: 'Authorization', value: 'Bearer t', secret: false },
      { key: 'X-A', value: '1', secret: false },
    ])
    expect(draft.auth).toBe('none')
  })
})

describe('credentialPrefix / nameConflicts', () => {
  it("前缀归一与官方 credentialRef(name, '') 同源：大小写、-、_ 折叠", () => {
    expect(credentialPrefix('a-b')).toBe(credentialPrefix('A_B'))
    expect(credentialPrefix('ab')).not.toBe(credentialPrefix('a_b'))
    expect(credentialPrefix('Context7')).toBe(credentialPrefix('context7'))
  })

  it('现有服务器占用与批内重复都报冲突', () => {
    const rows = rowsOf(
      JSON.stringify({
        mcpServers: { 'a-b': { command: 'x' }, A_B: { command: 'y' }, fresh: { command: 'z' } },
      }),
    )
    const conflicts = nameConflicts(rows, ['a-b'])
    expect(conflicts).toEqual([
      { name: 'a-b', holder: 'a-b' },
      { name: 'A_B', holder: 'a-b' },
    ])
  })
})

describe('rowProblems', () => {
  it('空键名、__jsExpr 保留键与非法 url 提示官方会拒绝', () => {
    const rows = rowsOf(
      JSON.stringify({
        mcpServers: {
          a: { type: 'http', url: 'ftp://x/mcp', headers: { '': 'v' } },
          b: { type: 'stdio', command: 'x', env: { __jsExpr: 'v' } },
          c: { type: 'http', url: 'https://x/mcp' },
        },
      }),
    )
    expect(messageText(rowProblems(rows[0]!)[0]!, makeT())).toContain('空键名')
    expect(rowProblems(rows[0]!)).toHaveLength(2)
    expect(messageText(rowProblems(rows[1]!)[0]!, makeT())).toContain('__jsExpr')
    expect(rowProblems(rows[2]!)).toEqual([])
  })
})

/** 假 connectors Remote 面：list 每次调用返回一帧（可变化），save 记录调用。 */
function fakeFace(behavior: {
  list: () => CustomServersList
  save?: (
    draft: ServerDraft,
    revision: string,
  ) => Promise<{ ok: true } | { ok: false; error: { message: string } }>
}): ConnectorsFace {
  return {
    watchServers: () =>
      (async function* () {
        yield behavior.list()
      })(),
    saveServer: behavior.save ?? (async () => ({ ok: true })),
  } as unknown as ConnectorsFace
}

const row = (name: string): JsonRow =>
  rowsOf(JSON.stringify({ mcpServers: { [name]: { command: 'x' } } }))[0]!

describe('importRows', () => {
  it('逐台取当前 revision 再保存；一台失败不影响其余', async () => {
    const revisions: string[] = []
    let call = 0
    const face = fakeFace({
      list: () => ({ available: true, revision: `r${++call}`, servers: [] }),
      save: (draft, revision) => {
        revisions.push(`${draft.name}@${revision}`)
        if (draft.name === 'first') return Promise.resolve({ ok: false, error: { message: 'name-taken' } })
        return Promise.resolve({ ok: true })
      },
    })
    const outcomes = await importRows(face, [row('first'), row('second')])
    expect(outcomes).toEqual([
      { name: 'first', ok: false, message: { text: 'name-taken' } },
      { name: 'second', ok: true },
    ])
    expect(revisions).toEqual(['first@r1', 'second@r2'])
  })

  it('profile 不能保存自定义服务器时报 unavailable，不发起保存', async () => {
    let saves = 0
    const face = fakeFace({
      list: () => ({ available: false }),
      save: async () => {
        saves += 1
        return { ok: true }
      },
    })
    const outcomes = await importRows(face, [row('a')])
    expect(outcomes[0]?.ok).toBe(false)
    expect(outcomes[0]?.message && messageText(outcomes[0].message, makeT())).toContain('profile')
    expect(saves).toBe(0)
  })

  it('onOutcome 逐台回调', async () => {
    const face = fakeFace({ list: () => ({ available: true, revision: 'r', servers: [] }) })
    const seen: string[] = []
    await importRows(face, [row('a'), row('b')], (outcome: ImportOutcome) => seen.push(outcome.name))
    expect(seen).toEqual(['a', 'b'])
  })

  it('saveServer 显式传满三个实参（线上编码按形参数量校验，id 缺席也要传 undefined）', async () => {
    let argumentCounts: number[] = []
    const face = {
      watchServers: () =>
        (async function* () {
          yield { available: true, revision: 'r', servers: [] }
        })(),
      saveServer: (...args: unknown[]) => {
        argumentCounts.push(args.length)
        return Promise.resolve({ ok: true })
      },
    } as unknown as ConnectorsFace
    await importRows(face, [row('a')])
    expect(argumentCounts).toEqual([3])
  })

  it('currentList：返回流首帧', async () => {
    const face = fakeFace({ list: () => ({ available: true, revision: 'r', servers: [] }) })
    await expect(currentList(face)).resolves.toEqual({ available: true, revision: 'r', servers: [] })
  })
})
