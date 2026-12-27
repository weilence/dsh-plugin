import type { ComponentProps, ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { ImportDialog } from '../../src/client/ImportDialog'
import { createPluginNavigationSource } from '../../src/client/navigation-source'
import { createRequestsBridge } from '../../src/client/requests'
import { makeT } from '../i18n'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: (props: { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" onClick={props.onClick} disabled={props.disabled}>
      {props.children}
    </button>
  ),
}))

vi.mock('@dsh-plugins/client-ui', () => ({
  Dialog: (props: { children?: ReactNode; actions?: ReactNode }) => (
    <div role="dialog">
      {props.children}
      {props.actions}
    </div>
  ),
  IssueList: () => null,
  TextAreaField: (props: { label: string; value: string; onChange: (value: string) => void }) => (
    <textarea
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}))

const t = makeT('zh')

function buttonWith(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  return renderer.root
    .findAll((node) => node.type === 'button' && node.children.includes(label))
    .find(Boolean)!
}

describe('ImportDialog', () => {
  it('导入完成后点「在 Connectors 中查看」会关闭弹窗并跳到对应服务器详情', async () => {
    const bridge = createRequestsBridge()
    bridge.open()
    const navigation = createPluginNavigationSource()
    const openSection = vi.fn()
    navigation.set({ openSection } as never)
    const connectors = {
      async *watchServers() {
        yield { available: true, revision: 1, servers: [] }
      },
      saveServer: vi.fn(async () => ({ ok: true })),
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <ImportDialog
          {...({
            t,
            bridge,
            connectors,
            navigation,
          } as unknown as ComponentProps<typeof ImportDialog>)}
        />,
      )
    })
    act(() => {
      renderer.root
        .findByProps({ 'aria-label': t('dialog.pasteLabel') })
        .props.onChange({ target: { value: '{"mcpServers":{"demo":{"command":"npx"}}}' } })
    })
    await act(async () => {
      buttonWith(renderer, t('dialog.parse')).props.onClick()
    })
    await act(async () => {
      buttonWith(renderer, t('dialog.import')).props.onClick()
    })
    await act(async () => {})
    expect(connectors.saveServer).toHaveBeenCalledOnce()
    const inspect = buttonWith(renderer, t('import.viewInConnectors'))
    act(() => {
      inspect.props.onClick()
    })
    expect(openSection).toHaveBeenCalledExactlyOnceWith('connectors', 'server:mcp-server-demo')
    expect(bridge.getOpen()).toBe(false)
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })
})
