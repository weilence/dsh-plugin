// 条目级一致性判定：canonicalJson 的规范化口径 + 三个 status 谓词的状态矩阵
// （same 跳过 / diff 覆盖 / absent 远端安装 / unknown 任侧指纹缺失按 diff 保守执行）。
// 插件谓词按传输形态选比对值（push 比内容指纹 / remote npm 比版本），谓词本身
// 只做字符串相等——字段选择是调用侧的事。

import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  accessHostDisplay,
  compareDshVersion,
  dshDrift,
  mcpSignature,
  mcpStatus,
  pluginStatus,
  promptStatus,
  skillStatus,
  type RemoteMcpFact,
  type RemotePromptFact,
  type RemoteSkillFact,
} from '../../src/shared'

describe('canonicalJson', () => {
  it('对象键序不敏感、数组保序、undefined 归一为 null', () => {
    expect(canonicalJson({ a: 1, b: { d: 2, c: 3 } })).toBe(canonicalJson({ b: { c: 3, d: 2 }, a: 1 }))
    expect(canonicalJson([{ x: 1 }, 2])).toBe('[{"x":1},2]')
    expect(canonicalJson({ a: undefined })).toBe(canonicalJson({ a: null }))
  })
})

describe('mcpSignature', () => {
  it('行配置内容相同即相等（键序无关）；字段值变化参与判定；配置不合法为 null', () => {
    const row = { serverName: 'demo', transport: 'stdio', command: 'npx', args: ['a'] }
    expect(mcpSignature(row)).toBe(mcpSignature({ ...row, args: ['a'], command: 'npx' }))
    expect(mcpSignature({ ...row, command: 'bunx' })).not.toBe(mcpSignature(row))
    // editable 只把 serverName / transport 当入口校验；其余字段原样进签名
    expect(mcpSignature({ ...row, url: 1 })).not.toBe(mcpSignature(row))
    expect(mcpSignature({ command: 'npx' })).toBeNull()
    expect(mcpSignature('oops')).toBeNull()
  })
})

describe('skillStatus', () => {
  it('四态：absent / same / diff / unknown（任侧指纹缺失）', () => {
    expect(skillStatus('d', undefined)).toBe('absent')
    expect(skillStatus('d', { name: 'x', digest: 'd' } satisfies RemoteSkillFact)).toBe('same')
    expect(skillStatus('d', { name: 'x', digest: 'e' } satisfies RemoteSkillFact)).toBe('diff')
    expect(skillStatus(null, { name: 'x', digest: 'd' } satisfies RemoteSkillFact)).toBe('unknown')
    expect(skillStatus('d', { name: 'x', digest: null } satisfies RemoteSkillFact)).toBe('unknown')
  })
})

describe('mcpStatus', () => {
  it('四态：absent / same / diff / unknown（任侧签名缺失）', () => {
    const fact: RemoteMcpFact = {
      id: 'mcp-server-s',
      name: 's',
      signature: 'sig',
      summary: 'x',
      state: 'on',
      inherited: false,
    }
    expect(mcpStatus('sig', fact)).toBe('same')
    expect(mcpStatus('other', fact)).toBe('diff')
    expect(mcpStatus('sig', undefined)).toBe('absent')
    expect(mcpStatus(null, fact)).toBe('unknown')
    expect(mcpStatus('sig', { ...fact, signature: null })).toBe('unknown')
  })
})

describe('pluginStatus', () => {
  it('四态：absent（未激活）/ same（比对值相等）/ diff / unknown（任侧值缺失）', () => {
    expect(pluginStatus('1.0.0', undefined)).toBe('absent')
    expect(pluginStatus('1.0.0', '1.0.0')).toBe('same')
    expect(pluginStatus('1.0.0', '2.0.0')).toBe('diff')
    expect(pluginStatus(null, '1.0.0')).toBe('unknown')
    expect(pluginStatus('1.0.0', null)).toBe('unknown')
  })
})

describe('promptStatus', () => {
  it('四态：absent（远端无文件）/ same / diff / unknown（事实或摘要读不到）', () => {
    expect(promptStatus('d', null)).toBe('unknown')
    expect(promptStatus('d', { exists: false, digest: null } satisfies RemotePromptFact)).toBe('absent')
    expect(promptStatus('d', { exists: true, digest: 'd' } satisfies RemotePromptFact)).toBe('same')
    expect(promptStatus('d', { exists: true, digest: 'e' } satisfies RemotePromptFact)).toBe('diff')
    expect(promptStatus('d', { exists: true, digest: null } satisfies RemotePromptFact)).toBe('unknown')
  })
})

describe('compareDshVersion', () => {
  it('核心段按数值比较，前导 v 与 build 元数据不参与', () => {
    expect(compareDshVersion('0.2.10', '0.2.9')).toBe(1)
    expect(compareDshVersion('v0.2.0', '0.2.0')).toBe(0)
    expect(compareDshVersion('0.2.0+build.7', '0.2.0')).toBe(0)
    expect(compareDshVersion('1.0.0', '0.9.9')).toBe(1)
  })

  it('prerelease 照 npm 语义：无 prerelease > 有；数字标识按数值、数字 < 字母数字、短的在前', () => {
    expect(compareDshVersion('0.2.1', '0.2.1-rc.2')).toBe(1)
    expect(compareDshVersion('0.2.1-rc.1', '0.2.1-rc.2')).toBe(-1)
    expect(compareDshVersion('0.2.1-rc.2', '0.2.1-rc.10')).toBe(-1)
    expect(compareDshVersion('0.2.1-1', '0.2.1-rc.1')).toBe(-1)
    expect(compareDshVersion('0.2.1-alpha', '0.2.1-beta')).toBe(-1)
    expect(compareDshVersion('0.2.1-rc.1', '0.2.1-rc.1.1')).toBe(-1)
    expect(compareDshVersion('0.1.7-rc.2', '0.1.7-rc.2')).toBe(0)
  })

  it('任一侧解析不了回 null——畸形输出不当成某个方向的版本', () => {
    expect(compareDshVersion('0.2.0', '')).toBeNull()
    expect(compareDshVersion('bash: dsh: command not found', '0.2.0')).toBeNull()
    expect(compareDshVersion('0.2', '0.2.0')).toBeNull()
  })
})

describe('dshDrift', () => {
  it('远端旧于本机 = remote-behind，远端新于本机 = local-behind', () => {
    expect(dshDrift('0.2.0', '0.1.7-rc.2')).toBe('remote-behind')
    expect(dshDrift('0.1.7-rc.2', '0.3.0')).toBe('local-behind')
  })

  it('相等或任一侧读不到 = null（无法判定不驱动动作）', () => {
    expect(dshDrift('0.2.0', '0.2.0')).toBeNull()
    expect(dshDrift('v0.2.0', '0.2.0')).toBeNull()
    expect(dshDrift(null, '0.2.0')).toBeNull()
    expect(dshDrift('0.2.0', null)).toBeNull()
    expect(dshDrift('garbage', '0.2.0')).toBeNull()
  })
})

describe('accessHostDisplay', () => {
  it('IPv6 字面量加方括号（URL 权威形态），其余原样', () => {
    expect(accessHostDisplay('192.168.1.5')).toBe('192.168.1.5')
    expect(accessHostDisplay('dev.example.com')).toBe('dev.example.com')
    expect(accessHostDisplay('fd00::5')).toBe('[fd00::5]')
  })
})
