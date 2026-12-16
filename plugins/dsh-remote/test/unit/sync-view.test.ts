import { describe, expect, it, vi } from 'vitest'
import { rowsOf, selfSyncNeedsConfirm } from '../../src/client/SyncDialog'
import type { LocalRowsResponse, RemoteInventoryResponse } from '../../src/shared'
import { makeT } from '../i18n'

// rowsOf 是纯投影；模块里其余 UI 依赖与取词无关，桩掉以保持 node 环境可导入。
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({ Button: () => null }))
vi.mock('@dsh-plugins/client-ui', () => ({
  Dialog: () => null,
  IssueList: () => null,
  MenuSelect: () => null,
  PickList: () => null,
  SelectField: () => null,
}))

const localRows: LocalRowsResponse = {
  available: true,
  skillRows: [
    { name: 'deploy', root: 'user-dsh', description: '部署技能', digest: 'd1' },
    { name: 'review', root: 'user-agents', description: null, digest: 'd2' },
  ],
  mcpRows: [
    { id: 'mcp-server-foo', name: 'foo', source: 'profile', summary: 'npx foo', signature: 's1', config: {} },
    { id: 'mcp-server-bar', name: 'bar', source: 'home', summary: 'npx bar', signature: 's2', config: {} },
  ],
  pluginRows: [
    {
      id: 'p1',
      name: '@weilence/dsh-skills',
      source: 'profile',
      install: 'local',
      root: '/r',
      version: '1.0.0',
    },
    {
      id: 'p2',
      name: 'lodash',
      source: 'home',
      install: 'registry',
      root: '/r2',
      version: '4.17.21',
    },
  ],
  promptRow: { path: '/home/AGENTS.md', digest: 'p' },
}

const inventory: RemoteInventoryResponse = {
  // user-agents 根的远端管道失败 → 无法比对（保守按不同处理）
  skills: { 'user-dsh': [{ name: 'deploy', digest: 'd0' }], 'user-agents': null },
  mcp: [
    {
      id: 'mcp-server-foo',
      name: 'foo',
      signature: 's0',
      summary: 'npx foo@remote',
      state: 'on',
      inherited: false,
    },
  ],
  plugins: [
    { name: '@weilence/dsh-skills', version: '0.9.0' },
    { name: 'lodash', version: '4.17.21' },
  ],
  prompts: { exists: true, digest: 'p0' },
}

describe('同步弹窗投影（渲染期取词）', () => {
  it('技能行按根路径 + 判定徽标组装 titleMeta，说明行是事实原样', () => {
    const rows = rowsOf('skills', localRows, inventory)
    expect(rows.map((row) => row.status)).toEqual(['diff', 'unknown'])

    const deploy = rows[0]!.view(makeT())
    expect(deploy.title).toBe('deploy')
    expect(deploy.titleMeta).toEqual(['~/.dsh/skills', '内容不同'])
    expect(deploy.lines).toEqual(['部署技能'])

    const review = rows[1]!.view(makeT())
    expect(review.titleMeta).toEqual(['~/.agents/skills', '无法比对'])
    expect(review.lines).toEqual([])
  })

  it('MCP 行 diff 时附「远端：摘要」对比行，absent 时不附', () => {
    const rows = rowsOf('mcp', localRows, inventory)
    expect(rows.map((row) => row.status)).toEqual(['diff', 'absent'])

    expect(rows[0]!.view(makeT()).lines).toEqual(['profile 层', 'npx foo', '远端：npx foo@remote'])
    expect(rows[1]!.view(makeT()).lines).toEqual(['home 层', 'npx bar'])
  })

  it('MCP 行的不可同步与远端继承行禁选并红字标注；远端停用 / 启动失败进说明行', () => {
    const unsupported: LocalRowsResponse = {
      ...localRows,
      mcpRows: [
        {
          id: 'mcp-server-oauth',
          name: 'oauth',
          source: 'profile',
          summary: 'npx',
          signature: null,
          config: {},
          unsupported: 'oauth',
        },
        {
          id: 'mcp-server-ref',
          name: 'ref',
          source: 'profile',
          summary: 'npx',
          signature: 's',
          config: {},
          unsupported: 'credential-ref',
        },
      ],
    }
    const facts: RemoteInventoryResponse = {
      ...inventory,
      mcp: [
        {
          id: 'mcp-server-oauth',
          name: 'oauth',
          signature: null,
          summary: '',
          state: 'on',
          inherited: false,
        },
        {
          id: 'mcp-server-ref',
          name: 'ref',
          signature: 's',
          summary: '',
          state: 'failed',
          error: 'spawn ENOENT',
          inherited: true,
        },
      ],
    }
    const rows = rowsOf('mcp', unsupported, facts)
    expect(rows.map((row) => row.disabled)).toEqual([true, true])
    const oauth = rows[0]!.view(makeT())
    expect(oauth.problem).toContain('OAuth')
    expect(oauth.tag).toBeUndefined() // 签名缺失按 unknown，无徽标

    const ref = rows[1]!.view(makeT())
    // 禁选原因优先展示不可同步（凭据引用）；继承与启动失败进说明行
    expect(ref.problem).toContain('凭据服务')
    expect(ref.lines).toContain('远端继承行：不在远端 profile patch 里，写入会被官方拒绝——请在远端实例管理')
    expect(ref.lines).toContain('远端行启动失败：spawn ENOENT')

    const off = rowsOf('mcp', localRows, {
      ...inventory,
      mcp: [
        { id: 'mcp-server-foo', name: 'foo', signature: 's0', summary: '', state: 'off', inherited: false },
      ],
    })[0]!.view(makeT())
    expect(off.lines).toContain('远端行已停用')
  })

  it('插件行比版本号并组装层级 / 形态 / 版本元信息', () => {
    const rows = rowsOf('plugins', localRows, inventory)
    expect(rows.map((row) => row.status)).toEqual(['diff', 'same'])

    expect(rows[0]!.view(makeT()).titleMeta).toEqual([
      'profile 层',
      '本地',
      'v1.0.0',
      '与远端版本不同',
      '远端 v0.9.0',
    ])
    // same 行：状态走行尾徽标（醒目），titleMeta 留事实（版本相等时远端版本是重复信息）
    const same = rows[1]!.view(makeT())
    expect(same.titleMeta).toEqual(['home 层', 'npm', 'v4.17.21'])
    expect(same.tag).toBe('已一致')
  })

  it('插件远端已激活但版本读不到时给出未知版本措辞', () => {
    const noVersion: RemoteInventoryResponse = {
      ...inventory,
      plugins: [{ name: '@weilence/dsh-skills', version: null }],
    }
    const rows = rowsOf('plugins', localRows, noVersion)
    expect(rows[0]!.status).toBe('unknown')
    expect(rows[0]!.view(makeT()).titleMeta).toEqual([
      'profile 层',
      '本地',
      'v1.0.0',
      '无法比对',
      '远端已激活（版本未知）',
    ])
  })

  it('提示词行已一致走徽标、差异走状态文字', () => {
    const rows = rowsOf('prompts', localRows, inventory)
    expect(rows.map((row) => row.status)).toEqual(['diff'])
    const item = rows[0]!.view(makeT())
    expect(item.title).toBe('AGENTS.md')
    expect(item.titleMeta).toEqual(['内容不同'])
    expect(item.lines).toEqual(['/home/AGENTS.md'])

    const sameRows = rowsOf(
      'prompts',
      { ...localRows, promptRow: { path: '/home/AGENTS.md', digest: 'p0' } },
      inventory,
    )
    expect(sameRows[0]!.view(makeT()).tag).toBe('已一致')
    expect(sameRows[0]!.view(makeT()).titleMeta).toBeUndefined()
  })

  it('同一描述子可按语言重取：判定与事实不变，措辞跟随宿主语言', () => {
    const row = rowsOf('skills', localRows, inventory)[0]!
    expect(row.view(makeT('en')).titleMeta).toEqual(['~/.dsh/skills', 'content differs'])
  })
})

describe('selfSyncNeedsConfirm', () => {
  it('plugins 勾选自身需要确认（装毕重启实例）；其他类别或其他名字不需要', () => {
    expect(selfSyncNeedsConfirm('plugins', ['@weilence/dsh-remote'])).toBe(true)
    expect(selfSyncNeedsConfirm('plugins', ['@weilence/dsh-skills', '@weilence/dsh-remote'])).toBe(true)
    expect(selfSyncNeedsConfirm('plugins', ['@weilence/dsh-skills'])).toBe(false)
    expect(selfSyncNeedsConfirm('skills', ['@weilence/dsh-remote'])).toBe(false)
    expect(selfSyncNeedsConfirm('plugins', [])).toBe(false)
  })
})
