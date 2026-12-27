import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MenuSelect } from '../src'

// Menu 桩：锚点包在 className 可指定的根 span 里，open 时在锚点旁渲染行按钮，选中项以 data-selected
// 标出——与真实组件的契约一致（真实根 span 为 inline-flex，是父级 flex 里的 flex 项）。
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  IconChevronDownOutlineRegular: () => createElement('span', { 'data-chevron': '' }),
  Menu: (props: {
    open: boolean
    anchor: React.ReactNode
    className?: string
    items?: readonly (
      | { id: string; label: React.ReactNode; disabled?: boolean }
      | { type: 'separator'; id: string }
      | { type: 'label'; id: string; text: string }
    )[]
    selectedId?: string
    onSelect?: (id: string) => void
  }) =>
    createElement(
      'span',
      { 'data-root': '', className: props.className },
      props.anchor,
      props.open
        ? createElement(
            'div',
            { 'data-menu': '', 'data-selected': props.selectedId ?? '' },
            props.items?.map((item) =>
              'type' in item
                ? item.type === 'separator'
                  ? createElement('div', { key: item.id, 'data-separator': '' })
                  : createElement('div', { key: item.id, 'data-label': item.text })
                : createElement(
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

  it('modalAutofocus 透传官方 Modal 的初始焦点标记，缺省不出现', () => {
    const focused = renderToStaticMarkup(
      createElement(MenuSelect, {
        label: 'scope',
        value: 'global',
        options: OPTIONS,
        modalAutofocus: true,
        onChange: () => {},
      }),
    )
    expect(focused).toContain('data-modal-autofocus')
    const plain = renderToStaticMarkup(
      createElement(MenuSelect, { label: 'scope', value: 'global', options: OPTIONS, onChange: () => {} }),
    )
    expect(plain).not.toContain('data-modal-autofocus')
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

  it('icon 渲染在锚点文案之前；anchorLabel 覆盖锚点文案，菜单项文案不受影响', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MenuSelect, {
          label: 'ref',
          value: '',
          options: [{ value: '', label: '全部提交' }, ...OPTIONS],
          anchorLabel: 'main',
          icon: createElement('i', { 'data-icon': '' }),
          onChange: () => {},
        }),
      )
    })
    renderers.push(renderer)
    const text = renderer.root.findByProps({ 'data-icon': '' }).parent!
    const parts = text.children as ReactTestInstance[]
    expect(parts.map((child) => child.type)).toEqual(['i', 'span'])
    expect(parts[1]!.children).toEqual(['main'])
    act(() => renderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.onClick())
    expect(renderer.root.findByProps({ 'data-item': '' }).children).toEqual(['全部提交'])
  })

  it('className 挂锚点按钮、rootClassName 挂 Menu 的锚点包裹层（父级布局约束的落点）', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MenuSelect, {
          label: 'ref',
          value: '',
          options: OPTIONS,
          className: 'skin',
          rootClassName: 'layout',
          onChange: () => {},
        }),
      )
    })
    renderers.push(renderer)
    const root = renderer.root.findByProps({ 'data-root': '' })
    expect(root.props.className).toBe('layout')
    expect(root.findByProps({ 'aria-haspopup': 'menu' }).props.className).toContain('skin')
  })

  it('带 group 的连续选项前插分隔线与标题行；无组选项只在前有条目时画分隔线', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(MenuSelect, {
          label: 'ref',
          value: '',
          options: [
            { value: '', label: '全部提交' },
            { value: 'main', label: 'main', group: '分支' },
            { value: 'dev', label: 'dev', group: '分支' },
            { value: 'v1', label: 'v1', group: '标签' },
            { value: 'other', label: '其他' },
          ],
          onChange: () => {},
        }),
      )
    })
    renderers.push(renderer)
    act(() => renderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.onClick())
    const menu = renderer.root.findByProps({ 'data-menu': '' })
    // 条目顺序：全部提交 | 分隔线、分支、main、dev | 分隔线、标签、v1 | 分隔线、其他
    const entries = menu.children as ReactTestInstance[]
    expect(entries.map((child) => child.props['data-item'] ?? child.props['data-label'] ?? 'sep')).toEqual([
      '',
      'sep',
      '分支',
      'main',
      'dev',
      'sep',
      '标签',
      'v1',
      'sep',
      'other',
    ])
    expect(menu.findAllByProps({ 'data-separator': '' })).toHaveLength(3)
  })
})
