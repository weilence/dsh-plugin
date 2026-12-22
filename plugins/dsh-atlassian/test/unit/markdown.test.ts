import { describe, expect, it } from 'vitest'
import { markdownToAdf, markdownToWiki } from '../../src/markdown'

describe('markdown → Jira 正文', () => {
  it('Cloud 转 ADF：标题、段落、行内标记、列表与链接', () => {
    const doc = markdownToAdf(
      '# 标题\n\n**粗体** 与 *斜体*、`code`、~~删除~~ 和 [链接](https://x.test)\n\n- 一\n- 二\n\n1. 甲\n2. 乙',
    ) as {
      type: string
      version: number
      content: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }[]
    }
    expect(doc.type).toBe('doc')
    expect(doc.version).toBe(1)
    expect(doc.content.map((node) => node.type)).toEqual([
      'heading',
      'paragraph',
      'bulletList',
      'orderedList',
    ])
    expect(doc.content[0]?.attrs).toEqual({ level: 1 })
    const paragraph = doc.content[1]?.content as {
      text?: string
      marks?: { type: string }[]
    }[]
    expect(paragraph.some((node) => node.marks?.some((mark) => mark.type === 'strong'))).toBe(true)
    expect(paragraph.some((node) => node.marks?.some((mark) => mark.type === 'link'))).toBe(true)
  })

  it('Server 转 wiki markup，且代码块 / 引用 / 分隔线可往返形态', () => {
    const wiki = markdownToWiki(
      '## 标题\n\n**粗体** 与 *斜体*、`code`、[链接](https://x.test)\n\n- 一\n- 二\n\n> 引用\n\n```js\nconst x = 1\n```\n\n---',
    )
    expect(wiki).toContain('h2. 标题')
    expect(wiki).toContain('*粗体*')
    expect(wiki).toContain('_斜体_')
    expect(wiki).toContain('{{code}}')
    expect(wiki).toContain('[链接|https://x.test]')
    expect(wiki).toContain('* 一')
    expect(wiki).toContain('{quote}')
    expect(wiki).toContain('{code:js}')
    expect(wiki).toContain('\n----')
  })

  it('未闭合围栏显式失败，不静默发送残块', () => {
    expect(() => markdownToAdf('```js\nconst x = 1')).toThrow(/未闭合/)
    expect(() => markdownToWiki('```\nx')).toThrow(/未闭合/)
  })
})
