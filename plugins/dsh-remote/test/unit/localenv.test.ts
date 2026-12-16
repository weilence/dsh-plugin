// 内容指纹：技能（本机目录扫描与远端 find|sha256 行共用同一折叠函数；隐藏段
// 跳过、目录包与单文件并集）——两侧收集规则镜像，同内容必同指纹。

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  collectSkillFiles,
  foldSkillDigest,
  mcpConfigToDraft,
  scanSkillRows,
  scanMcpRows,
  type SkillsRoot,
  type LocalPatchLayer,
} from '../../src/localenv'
import { emptyPatchDoc, parsePatchDoc } from '../../src/patchDoc'
import { editableMcpConfig, mcpRefKey, mcpRowSummary, mcpSignature } from '../../src/shared'

describe('foldSkillDigest', () => {
  it('输入顺序无关：折叠前按路径排序', () => {
    const left = foldSkillDigest([
      { path: 'x/SKILL.md', hash: 'h1' },
      { path: 'a.md', hash: 'h2' },
    ])
    const right = foldSkillDigest([
      { path: 'a.md', hash: 'h2' },
      { path: 'x/SKILL.md', hash: 'h1' },
    ])
    expect(left).toBe(right)
  })

  it('文件内容或文件集变化 → 指纹变化', () => {
    const base = foldSkillDigest([{ path: 'x/SKILL.md', hash: 'h1' }])
    expect(foldSkillDigest([{ path: 'x/SKILL.md', hash: 'h2' }])).not.toBe(base)
    expect(
      foldSkillDigest([
        { path: 'x/SKILL.md', hash: 'h1' },
        { path: 'x/extra.md', hash: 'h3' },
      ]),
    ).not.toBe(base)
  })
})

describe('scanSkillRows', () => {
  let home: string
  let root: SkillsRoot

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-remote-skills-'))
    root = { key: 'user-dsh', path: join(home, 'skills') }
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('目录包与单文件：digest 与手工折叠一致、隐藏文件不计入、description 提取', async () => {
    const dirSkill = '---\ndescription: 目录技能\n---\n正文'
    const fileSkill = '单文件技能'
    await mkdir(join(root.path, 'dir-skill'), { recursive: true })
    await writeFile(join(root.path, 'dir-skill', 'SKILL.md'), dirSkill, 'utf8')
    await writeFile(join(root.path, 'dir-skill', '.DS_Store'), 'junk', 'utf8')
    await writeFile(join(root.path, 'file-skill.md'), fileSkill, 'utf8')

    const rows = await scanSkillRows(root)
    expect(rows.map((row) => row.name)).toEqual(['dir-skill', 'file-skill'])
    expect(rows.find((row) => row.name === 'dir-skill')?.description).toBe('目录技能')

    const digest = (content: string): string => createHash('sha256').update(content).digest('hex')
    // .DS_Store 是隐藏段：不进指纹（远端 find ! -path '*/.*' 同规则）
    expect(rows.find((row) => row.name === 'dir-skill')?.digest).toBe(
      foldSkillDigest([{ path: 'dir-skill/SKILL.md', hash: digest(dirSkill) }]),
    )
    expect(rows.find((row) => row.name === 'file-skill')?.digest).toBe(
      foldSkillDigest([{ path: 'file-skill.md', hash: digest(fileSkill) }]),
    )
  })
})

describe('MCP 行扫描与草稿映射', () => {
  const layer = (patchText: string | undefined, source: 'profile' | 'home' = 'profile'): LocalPatchLayer => ({
    source,
    file: source === 'profile' ? '/profile/cordis.patch.yml' : '/home/cordis.patch.yml',
    doc: patchText === undefined ? emptyPatchDoc() : parsePatchDoc(patchText),
    deps: {},
  })
  const rowOf = (id: string, config: string[]): string =>
    [
      '- insert:',
      `    - id: ${id}`,
      "      name: '@deepseek-ai/dsh-mcp-manager/server'",
      ...config.map((line) => `      ${line}`),
    ].join('\n')
  const STDIO = [
    'config:',
    '  serverName: demo',
    '  transport: stdio',
    '  command: npx',
    '  args: [demo, -y]',
    '  env:',
    '    TOKEN: plain-value',
  ]

  it('识别官方行插件的 insert 行：名字 / 摘要 / 签名 / config，可同步', () => {
    const rows = scanMcpRows([layer(rowOf('mcp-server-demo', STDIO))])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'mcp-server-demo', name: 'demo', source: 'profile' })
    expect(rows[0]?.unsupported).toBeUndefined()
    expect(rows[0]?.signature).toBe(
      mcpSignature({
        serverName: 'demo',
        transport: 'stdio',
        command: 'npx',
        args: ['demo', '-y'],
        env: { TOKEN: 'plain-value' },
      }),
    )
    expect(rows[0]?.summary).toBe('npx demo -y')
  })

  it('非官方行插件的 insert 行不进清单', () => {
    const patch = ['- insert:', '    - id: dsh-skills', "      name: '@weilence/dsh-skills'"].join('\n')
    expect(scanMcpRows([layer(patch)])).toHaveLength(0)
  })

  it('同 id 覆盖行整体替换 config（config 是整体替换）；跨层同 id insert 后层覆盖', () => {
    const profile = rowOf('mcp-server-demo', STDIO)
    const home = [
      '- id: mcp-server-demo',
      '  config:',
      '    serverName: demo',
      '    transport: stdio',
      '    command: bunx',
    ].join('\n')
    const rows = scanMcpRows([layer(profile), layer(home, 'home')])
    expect(rows[0]?.summary).toBe('bunx')
    // source 记声明层（insert 行所在层）：home 层的只是对该行的覆盖
    expect(rows[0]?.source).toBe('profile')
  })

  it.each([
    [
      'oauth',
      [
        '  serverName: demo',
        '  transport: streamable-http',
        '  url: https://mcp.example/mcp',
        '  oauth:',
        '    clientId: web',
      ],
    ],
    [
      'credential-ref',
      [
        '  serverName: demo',
        '  transport: stdio',
        '  command: npx',
        '  env:',
        '    TOKEN: ${credential:DEMO_TOKEN}',
      ],
    ],
    [
      'foreign-fields',
      ['  serverName: demo', '  transport: stdio', '  command: npx', '  reconnect:', '    enabled: false'],
    ],
  ])('%s 行进清单但禁选', (reason, config) => {
    const rows = scanMcpRows([
      layer(rowOf('mcp-server-demo', ['config:', ...config.map((line) => `  ${line}`)])),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveProperty('unsupported', reason)
  })

  it('配置不合法（serverName 坏 / 结构非对象 / __jsExpr）→ invalid，名字回退行 id，签名 null', () => {
    const badName = scanMcpRows([
      layer(
        rowOf('mcp-server-demo', [
          'config:',
          '  serverName: 不!合法',
          '  transport: stdio',
          '  command: npx',
        ]),
      ),
    ])
    expect(badName[0]?.unsupported).toBe('invalid')
    expect(badName[0]?.signature).toBeNull()

    const notObject = scanMcpRows([layer(rowOf('mcp-server-broken', ['config:', '  oops: true']))])
    expect(notObject[0]?.name).toBe('mcp-server-broken')
    expect(notObject[0]?.unsupported).toBe('invalid')

    const expr = scanMcpRows([
      layer(
        rowOf('mcp-server-demo', [
          'config:',
          '  serverName: demo',
          '  transport: stdio',
          '  command: npx',
          '  env:',
          '    FLAG:',
          '      __jsExpr: "process.env.X"',
        ]),
      ),
    ])
    expect(expr[0]?.unsupported).toBe('invalid')
  })

  it('mcpConfigToDraft：stdio 映射（键值行、auth none、args trim 滤空）；不合法配置抛错', () => {
    const draft = mcpConfigToDraft({
      serverName: 'demo',
      transport: 'stdio',
      command: '  npx ',
      args: [' demo ', '', '-y'],
      env: { TOKEN: 'plain-value' },
    })
    expect(draft).toEqual({
      name: 'demo',
      transport: 'stdio',
      url: '',
      headers: [],
      command: 'npx',
      args: ['demo', '-y'],
      env: [{ key: 'TOKEN', value: 'plain-value' }],
      cwd: '',
      auth: 'none',
      token: '',
      clientId: '',
      scope: '',
    })
    expect(() => mcpConfigToDraft({ command: 'npx' })).toThrow('不合法')
  })

  it('mcpConfigToDraft：http 映射（url / headers）', () => {
    const draft = mcpConfigToDraft({
      serverName: 'web',
      transport: 'streamable-http',
      url: ' https://mcp.example/mcp ',
      headers: { Authorization: 'Bearer x', 'X-Flag': '1' },
    })
    expect(draft.url).toBe('https://mcp.example/mcp')
    expect(draft.headers).toEqual([
      { key: 'Authorization', value: 'Bearer x' },
      { key: 'X-Flag', value: '1' },
    ])
  })

  it('凭据前缀归一与摘要构建（shared 侧共用函数的口径）', () => {
    expect(mcpRefKey('Foo-bar')).toBe(mcpRefKey('foo_bar'))
    expect(mcpRowSummary({ serverName: 'x', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'] })).toBe(
      'npx -y pkg',
    )
    expect(
      mcpRowSummary({ serverName: 'x', transport: 'streamable-http', url: 'https://mcp.example/mcp' }),
    ).toBe('https://mcp.example/mcp')
    expect(mcpRowSummary({ serverName: 'x', transport: 'stdio' })).toBe('未声明传输')
    expect(editableMcpConfig({ serverName: 'ok', transport: 'stdio' })?.serverName).toBe('ok')
    expect(editableMcpConfig({ serverName: 'no!', transport: 'stdio' })).toBeNull()
  })
})

describe('collectSkillFiles', () => {
  let home: string
  let root: SkillsRoot

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-remote-collect-'))
    root = { key: 'user-dsh', path: join(home, 'skills') }
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('目录包与单文件并集收集（镜像指纹口径），内容按 base64 编码', async () => {
    await mkdir(join(root.path, 'demo', 'sub'), { recursive: true })
    await writeFile(join(root.path, 'demo', 'SKILL.md'), 'skill body', 'utf8')
    await writeFile(join(root.path, 'demo', 'sub', 'a.txt'), 'aaa', 'utf8')
    await writeFile(join(root.path, 'demo', '.hidden'), 'junk', 'utf8')
    await writeFile(join(root.path, 'plain.md'), 'plain body', 'utf8')

    const entries = await collectSkillFiles(root, ['demo', 'plain'])
    expect(entries).toHaveLength(2)
    const demo = entries.find((entry) => entry.name === 'demo')
    expect(demo?.files.map((file) => file.path).sort()).toEqual(['demo/SKILL.md', 'demo/sub/a.txt'])
    expect(demo?.files.find((file) => file.path === 'demo/SKILL.md')?.contentBase64).toBe(
      Buffer.from('skill body').toString('base64'),
    )
    const plain = entries.find((entry) => entry.name === 'plain')
    expect(plain?.files).toEqual([
      { path: 'plain.md', contentBase64: Buffer.from('plain body').toString('base64') },
    ])
  })
})
