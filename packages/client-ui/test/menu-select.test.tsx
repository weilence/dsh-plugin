import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MenuSelect } from '../src'

// Menu 桩：open 时在锚点旁渲染行按钮，选中项以 data-selected 标出——与真实组件的契约一致。
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  IconChevronDownOutlineRegular: () => createElement('span', { 'data-chevron': '' }),
  Menu: (props: {
    open: boolean
    anchor: React.ReactNode
    items?: readonly { id: string; label: React.ReactNode; disabled?: boolean }[]
    selectedId?: string
    onSelect?: (id: string) => void
  }) =>
    createElement(
      'span',
      null,
      props.anchor,
      props.open
        ? createElement(
            'div',
            { 'data-menu': '', 'data-selected': props.selectedId ?? '' },
            props.items?.map((item) =>
              createElement(
                'button',
                {
                  key: item.id,
                  'data-item': item.id,
                  disabled: item.disabled,
                  onClick: () => props.onSelect?.(item.id),
                },
                item.label,
              ),
            ),
          )
        : null,
    ),
}))

const OPTIONS = [
  { value: 'global', label: '全局（~/.dsh）' },
  { value: 'workspace', label: '工作区（demo）' },
] as const

const renderers: ReactTestRenderer[] = []
afterEach(() => {
  act(() => renderers.splice(0).forEach((renderer) => renderer.unmount()))
})

describe('菜单选择器（对齐官方语言选择器）', () => {
  it('锚点显示当前项文案，带可访问名与菜单态标记；未展开时不渲染列表', () => {
    const html = renderToStaticMarkup(
      createElement(MenuSelect, {
        label: '选择编辑哪个文件',
        value: 'global',
        options: OPTIONS,
        onChange: () => {},
      }),
    )
    expect(html).toContain('aria-label="选择编辑哪个文件"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('全局（~/.dsh）')
    expect(html).not.toContain('data-menu')
  })

  it('展开后列出选项并标出选中项；点选触发 onChange 且收起', () => {
    const onChange = vi.fn()
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MenuSelect, { label: 'scope', value: 'global', options: OPTIONS, onChange }),
      )
    })
    renderers.push(renderer)
    act(() => renderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.onClick())
    expect(renderer.root.findByProps({ 'data-menu': '' }).props['data-selected']).toBe('global')
    act(() => renderer.root.findByProps({ 'data-item': 'workspace' }).props.onClick())
    expect(onChange).toHaveBeenCalledWith('workspace')
    expect(renderer.root.findAllByProps({ 'data-menu': '' })).toEqual([])
  })

  it('禁用项下传给 Menu 行；整体 disabled 时锚点禁用', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MenuSelect, {
          label: 'scope',
          value: 'global',
          options: [OPTIONS[0], { ...OPTIONS[1], disabled: true }],
          onChange: () => {},
        }),
      )
    })
    renderers.push(renderer)
    act(() => renderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.onClick())
    expect(renderer.root.findByProps({ 'data-item': 'workspace' }).props.disabled).toBe(true)
    let disabledRenderer!: ReactTestRenderer
    act(() => {
      disabledRenderer = create(
        createElement(MenuSelect, {
          label: 'scope',
          value: 'global',
          options: OPTIONS,
          disabled: true,
          onChange: () => {},
        }),
      )
    })
    renderers.push(disabledRenderer)
    expect(disabledRenderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.disabled).toBe(true)
  })

  it('invalid 时锚点带 aria-invalid 非法标记；缺省不带', () => {
    const html = renderToStaticMarkup(
      createElement(MenuSelect, {
        label: 'scope',
        value: 'global',
        options: OPTIONS,
        invalid: true,
        onChange: () => {},
      }),
    )
    expect(html).toContain('aria-invalid="true"')
    expect(
      renderToStaticMarkup(
        createElement(MenuSelect, { label: 'scope', value: 'global', options: OPTIONS, onChange: () => {} }),
      ),
    ).not.toContain('aria-invalid')
  })
})
