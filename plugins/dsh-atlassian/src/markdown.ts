/**
 * Jira 评论写方向的轻量 Markdown 转换。
 * 支持常用子集：标题、段落、粗体 / 斜体 / 删除线 / 行内代码 / 链接、
 * 有序 / 无序列表、引用、围栏代码块与分隔线。表格、图片等未识别的 Markdown
 * 按普通文本发送；读取方向的往返保真不在目标内。
 */

type InlineMark = 'strong' | 'em' | 'strike' | 'code'

interface InlineText {
  text: string
  marks: InlineMark[]
  link?: string
}

interface InlineBreak {
  break: true
}

type Inline = InlineText | InlineBreak

type MarkdownBlock =
  | { type: 'paragraph'; lines: Inline[][] }
  | { type: 'heading'; level: number; lines: Inline[] }
  | { type: 'code'; language?: string; text: string }
  | { type: 'bulletList'; items: Inline[][] }
  | { type: 'orderedList'; items: Inline[][] }
  | { type: 'blockQuote'; children: MarkdownBlock[] }
  | { type: 'rule' }

interface AdfMark {
  type: string
  attrs?: Record<string, unknown>
}

interface AdfNode {
  type: string
  version?: number
  attrs?: Record<string, unknown>
  text?: string
  marks?: AdfMark[]
  content?: AdfNode[]
}

function withMark(spans: Inline[], mark: InlineMark): Inline[] {
  return spans.map((span) => ('break' in span ? span : { ...span, marks: [...span.marks, mark] }))
}

function withLink(spans: Inline[], href: string): Inline[] {
  return spans.map((span) => ('break' in span ? span : { ...span, link: href }))
}

function findUnescaped(text: string, token: string, from: number): number {
  let index = from
  while (index < text.length) {
    const found = text.indexOf(token, index)
    if (found < 0) return -1
    let slashes = 0
    for (let cursor = found - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) slashes += 1
    if (slashes % 2 === 0) return found
    index = found + token.length
  }
  return -1
}

function parseInline(text: string): Inline[] {
  const spans: Inline[] = []
  let buffer = ''
  const flush = (): void => {
    if (buffer !== '') {
      spans.push({ text: buffer, marks: [] })
      buffer = ''
    }
  }

  let index = 0
  while (index < text.length) {
    const char = text[index] ?? ''
    if (char === '\\' && index + 1 < text.length) {
      buffer += text[index + 1] ?? ''
      index += 2
      continue
    }
    if (char === '\n') {
      flush()
      spans.push({ break: true })
      index += 1
      continue
    }
    if (char === '`') {
      const end = findUnescaped(text, '`', index + 1)
      if (end > index + 1) {
        flush()
        spans.push({ text: text.slice(index + 1, end), marks: ['code'] })
        index = end + 1
        continue
      }
    }
    if (char === '[') {
      const labelEnd = findUnescaped(text, '](', index + 1)
      if (labelEnd > index + 1) {
        const urlEnd = text.indexOf(')', labelEnd + 2)
        if (urlEnd > labelEnd + 2) {
          flush()
          spans.push(
            ...withLink(parseInline(text.slice(index + 1, labelEnd)), text.slice(labelEnd + 2, urlEnd)),
          )
          index = urlEnd + 1
          continue
        }
      }
    }
    let matchedMark = false
    for (const [token, mark] of [
      ['**', 'strong'],
      ['~~', 'strike'],
      ['*', 'em'],
    ] as const) {
      if (!text.startsWith(token, index)) continue
      const end = findUnescaped(text, token, index + token.length)
      if (end > index + token.length) {
        flush()
        spans.push(...withMark(parseInline(text.slice(index + token.length, end)), mark))
        index = end + token.length
        matchedMark = true
        break
      }
    }
    if (matchedMark) continue
    buffer += char
    index += 1
  }
  flush()
  return spans
}

const UNORDERED = /^\s*[-+*]\s+(.*)$/
const ORDERED = /^\s*\d+\.\s+(.*)$/
const FENCE = /^\s*```(.*)$/
const HEADING = /^\s*(#{1,6})\s+(.*)$/
const RULE = /^\s*(?:---+|\*\*\*+|___+)\s*$/
const QUOTE = /^\s*>\s?(.*)$/

function isBlockStart(line: string): boolean {
  return (
    line.trim() === '' ||
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    UNORDERED.test(line) ||
    ORDERED.test(line)
  )
}

function parseBlocks(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }

    const fence = FENCE.exec(line)
    if (fence !== null) {
      const language = (fence[1] ?? '').trim().split(/\s+/)[0] || undefined
      const body: string[] = []
      index += 1
      let closed = false
      while (index < lines.length) {
        if (/^\s*```\s*$/.test(lines[index] ?? '')) {
          closed = true
          index += 1
          break
        }
        body.push(lines[index] ?? '')
        index += 1
      }
      if (!closed) throw new Error('Markdown 代码块未闭合（缺少结尾的 ```）')
      blocks.push({ type: 'code', language, text: body.join('\n') })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading !== null) {
      blocks.push({
        type: 'heading',
        level: (heading[1] ?? '#').length,
        lines: parseInline((heading[2] ?? '').trim()),
      })
      index += 1
      continue
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (index < lines.length && QUOTE.test(lines[index] ?? '')) {
        inner.push(QUOTE.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ type: 'blockQuote', children: parseBlocks(inner) })
      continue
    }

    if (UNORDERED.test(line)) {
      const items: Inline[][] = []
      while (index < lines.length && UNORDERED.test(lines[index] ?? '')) {
        items.push(parseInline(UNORDERED.exec(lines[index] ?? '')?.[1] ?? ''))
        index += 1
      }
      blocks.push({ type: 'bulletList', items })
      continue
    }

    if (ORDERED.test(line)) {
      const items: Inline[][] = []
      while (index < lines.length && ORDERED.test(lines[index] ?? '')) {
        items.push(parseInline(ORDERED.exec(lines[index] ?? '')?.[1] ?? ''))
        index += 1
      }
      blocks.push({ type: 'orderedList', items })
      continue
    }

    const paragraph: Inline[][] = [parseInline(line)]
    index += 1
    while (index < lines.length && !isBlockStart(lines[index] ?? '')) {
      paragraph.push(parseInline(lines[index] ?? ''))
      index += 1
    }
    blocks.push({ type: 'paragraph', lines: paragraph })
  }
  return blocks
}

function adfInline(spans: Inline[]): AdfNode[] {
  const nodes: AdfNode[] = []
  for (const span of spans) {
    if ('break' in span) {
      nodes.push({ type: 'hardBreak' })
      continue
    }
    if (span.text === '') continue
    const marks: AdfMark[] = span.marks.map((mark) => ({ type: mark }))
    if (span.link !== undefined) marks.push({ type: 'link', attrs: { href: span.link } })
    nodes.push({
      type: 'text',
      text: span.text,
      ...(marks.length > 0 ? { marks } : {}),
    })
  }
  return nodes
}

function adfParagraph(lines: Inline[][]): AdfNode {
  const content: AdfNode[] = []
  lines.forEach((line, index) => {
    if (index > 0) content.push({ type: 'hardBreak' })
    content.push(...adfInline(line))
  })
  return { type: 'paragraph', ...(content.length > 0 ? { content } : {}) }
}

function toAdfBlock(block: MarkdownBlock): AdfNode {
  switch (block.type) {
    case 'paragraph':
      return adfParagraph(block.lines)
    case 'heading':
      return {
        type: 'heading',
        attrs: { level: block.level },
        content: adfInline(block.lines),
      }
    case 'code':
      return {
        type: 'codeBlock',
        ...(block.language === undefined ? {} : { attrs: { language: block.language } }),
        content: block.text === '' ? [] : [{ type: 'text', text: block.text }],
      }
    case 'bulletList':
    case 'orderedList':
      return {
        type: block.type,
        ...(block.type === 'orderedList' ? { attrs: { order: 1 } } : {}),
        content: block.items.map((item) => ({
          type: 'listItem',
          content: [adfParagraph([item])],
        })),
      }
    case 'blockQuote':
      return { type: 'blockQuote', content: block.children.map(toAdfBlock) }
    case 'rule':
      return { type: 'rule' }
  }
}

/** Markdown → Jira Cloud ADF（doc v1，常用块与行内标记子集）。 */
export function markdownToAdf(markdown: string): AdfNode {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  return { type: 'doc', version: 1, content: parseBlocks(lines).map(toAdfBlock) }
}

function escapeWiki(text: string): string {
  return text.replace(/[\\{}[\]*_~^|]/g, '\\$&')
}

function wikiInline(spans: Inline[]): string {
  return spans
    .map((span) => {
      if ('break' in span) return '\n'
      if (span.marks.includes('code')) return `{{${span.text}}}`
      let text = escapeWiki(span.text)
      if (span.marks.includes('strike')) text = `-${text}-`
      if (span.marks.includes('em')) text = `_${text}_`
      if (span.marks.includes('strong')) text = `*${text}*`
      if (span.link !== undefined) text = `[${text}|${span.link}]`
      return text
    })
    .join('')
}

function wikiBlocks(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'paragraph':
          return block.lines.map((line) => wikiInline(line)).join('\n')
        case 'heading':
          return `h${block.level}. ${wikiInline(block.lines)}`
        case 'code':
          return `{code${block.language === undefined ? '' : `:${block.language}`}}\n${block.text}\n{code}`
        case 'bulletList':
          return block.items.map((item) => `* ${wikiInline(item)}`).join('\n')
        case 'orderedList':
          return block.items.map((item) => `# ${wikiInline(item)}`).join('\n')
        case 'blockQuote':
          return `{quote}\n${wikiBlocks(block.children)}\n{quote}`
        case 'rule':
          return '----'
      }
    })
    .join('\n\n')
}

/** Markdown → Jira Server / DC wiki markup。 */
export function markdownToWiki(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  return wikiBlocks(parseBlocks(lines))
}
