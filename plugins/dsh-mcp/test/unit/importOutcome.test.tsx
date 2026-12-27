import type { ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { ImportOutcomeList } from '../../src/client/ImportOutcomeList'
import type { ImportOutcome } from '../../src/importer'
import { fromStandardJson } from '../../src/mcpConfig'
import { makeT } from '../i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: (props: { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={props.onClick}>
      {props.children}
    </button>
  ),
}))

const { rows } = fromStandardJson(
  JSON.stringify({
    mcpServers: {
      first: { type: 'stdio', command: 'npx' },
      second: { type: 'http', url: 'https://example.com/mcp' },
      third: { type: 'http', url: 'https://example.com/other' },
    },
  }),
)
const t = makeT('zh')

function render(outcomes: readonly ImportOutcome[], onInspect?: (name: string) => void) {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(<ImportOutcomeList rows={rows} outcomes={outcomes} t={t} onInspect={onInspect} />)
  })
  return tree
}

describe('ImportOutcomeList', () => {
  it('导入结束后只给成功行提供查看动作，等待与失败行不提供', () => {
    const inspect = vi.fn()
    const tree = render(
      [
        { name: 'first', ok: true },
        { name: 'second', ok: false, message: { text: '官方拒绝' } },
      ],
      inspect,
    )
    const buttons = tree.root.findAll((node) => node.type === 'button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.children).toContain(t('import.viewInConnectors'))
    expect(buttons[0]!.children).toContain('在 Connectors 中查看')
    act(() => {
      buttons[0]!.props.onClick()
    })
    expect(inspect).toHaveBeenCalledExactlyOnceWith('first')
  })

  it('没有导航服务时不渲染查看动作', () => {
    const tree = render([{ name: 'first', ok: true }])
    expect(tree.root.findAll((node) => node.type === 'button')).toHaveLength(0)
    expect(
      tree.root.findAll((node) => typeof node.children[0] === 'string' && node.children[0] === '已写入')
        .length,
    ).toBe(1)
  })
})
