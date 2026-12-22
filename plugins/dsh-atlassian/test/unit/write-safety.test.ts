import { describe, expect, it } from 'vitest'
import {
  assertConfirmation,
  assertRequestBodyBounded,
  assertWritesEnabled,
  confirmationOf,
  needsHostApproval,
  normalizeApiPath,
  stableStringify,
} from '../../src/write-safety'
import type { ProductSite, SiteDraft } from '../../src/shared'

const server: ProductSite = {
  name: 'intra',
  kind: 'server',
  url: 'http://jira.intra:8080/jira',
}

const site: SiteDraft = {
  name: 'intra',
  kind: 'server',
  jiraUrl: server.url,
  confluenceUrl: 'http://conf.intra:8090',
  allowWrites: true,
}

describe('normalizeApiPath', () => {
  it('保留 Server 上下文路径，返回可用于请求与预览的 canonical path', () => {
    expect(normalizeApiPath(server, '/rest/api/2/issue/P-1?fields=status')).toEqual({
      path: '/rest/api/2/issue/P-1?fields=status',
      url: 'http://jira.intra:8080/jira/rest/api/2/issue/P-1?fields=status',
    })
  })

  it('拒绝绝对 URL、协议相对路径、反斜杠与片段', () => {
    for (const path of [
      'https://evil.example/rest',
      '//evil.example/rest',
      '/rest\\..\\x',
      '/rest#x',
      '/rest/a b',
    ]) {
      expect(() => normalizeApiPath(server, path)).toThrow(/path/)
    }
  })

  it('拒绝离开已配置 base path 的路径（包括 %2e%2e 编码变体）', () => {
    expect(() => normalizeApiPath(server, '/../other')).toThrow(/base path|同源/)
    expect(() => normalizeApiPath(server, '/a/%2e%2e/%2e%2e/other')).toThrow(/base path/)
  })
})

describe('写保护', () => {
  it('allowWrites 默认关闭，只有显式 true 才放行', () => {
    expect(() => assertWritesEnabled({ ...site, allowWrites: undefined })).toThrow(/未开启写操作/)
    expect(() => assertWritesEnabled({ ...site, allowWrites: false })).toThrow(/未开启写操作/)
    expect(() => assertWritesEnabled(site)).not.toThrow()
  })

  it('confirmation 绑定站点地址、方法、路径与 body，且与对象键顺序无关', () => {
    const base = {
      product: 'jira' as const,
      site: server,
      method: 'POST' as const,
      path: '/rest/api/2/issue/P-1/transitions',
      body: { transition: { id: '5' }, fields: { fixVersions: [{ name: 'RC7' }] } },
    }
    const same = {
      ...base,
      body: { fields: { fixVersions: [{ name: 'RC7' }] }, transition: { id: '5' } },
    }
    const changed = {
      ...base,
      body: { transition: { id: '5' }, fields: { fixVersions: [{ name: 'RC8' }] } },
    }
    expect(confirmationOf(base)).toBe(confirmationOf(same))
    expect(confirmationOf(base)).not.toBe(confirmationOf(changed))
    expect(stableStringify({ a: 1, b: [2, 3] })).toBe('{"a":1,"b":[2,3]}')
    expect(() => assertConfirmation(base, confirmationOf(changed))).toThrow(/不匹配/)
    expect(() => assertConfirmation(base, undefined)).toThrow(/dryRun/)
  })

  it('请求体超过 64 KiB 显式拒绝', () => {
    expect(() => assertRequestBodyBounded({ body: 'x'.repeat(70 * 1024) })).toThrow(/上限/)
  })
})

describe('needsHostApproval', () => {
  it('只对带 confirmation 的真实写调用返回 true；dryRun 与 GET 不打扰宿主', () => {
    expect(needsHostApproval('jira_update_issue', { confirm: 'x' })).toBe(true)
    expect(needsHostApproval('jira_update_issue', { confirm: 'x', dryRun: true })).toBe(false)
    expect(needsHostApproval('jira_update_issue', {})).toBe(false)
    expect(needsHostApproval('jira_request', { method: 'POST', confirm: 'x' })).toBe(true)
    expect(needsHostApproval('jira_request', { method: 'GET', confirm: 'x' })).toBe(false)
    expect(needsHostApproval('jira_search', { confirm: 'x' })).toBe(false)
  })
})
