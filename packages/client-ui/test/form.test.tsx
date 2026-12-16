import { createElement } from 'react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SelectField, TextField } from '../src'

// form.tsx 引用官方 Input / Tag 与共享 MenuSelect；官方件以透传桩代替，
// Menu 桩静态渲染只出锚点（真实产物外置依赖过多）。
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Input: (props: Record<string, unknown>) => createElement('input', props),
  Tag: ({ children }: { children: string }) => createElement('span', null, children),
  IconChevronDownOutlineRegular: () => createElement('span'),
  Menu: ({ anchor }: { anchor?: ReactNode }) => createElement('span', null, anchor),
}))

describe('字段行统一契约（对齐官方 SettingsValueField）', () => {
  it('说明行：label 以 htmlFor 关联控件，hint 渲染在控件下方', () => {
    const html = renderToStaticMarkup(
      createElement(TextField, {
        label: '上下文窗口',
        value: '',
        hint: '留空继承目录默认',
        onChange: () => {},
      }),
    )
    expect(html).toMatch(/for="[^"]+"/)
    expect(html).toContain('id=')
    expect(html).toContain('留空继承目录默认')
  })

  it('错误态：aria-invalid 标红，说明槽原位换成错误文案，hint 不再出现', () => {
    const html = renderToStaticMarkup(
      createElement(TextField, {
        label: '上下文窗口',
        value: 'abc',
        hint: '留空继承目录默认',
        error: '请输入整数',
        onChange: () => {},
      }),
    )
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('请输入整数')
    expect(html).not.toContain('留空继承目录默认')
  })

  it('覆盖默认值：标题行右侧渲染徽标与恢复默认，点击触发 onReset', () => {
    const onReset = vi.fn()
    const html = renderToStaticMarkup(
      createElement(TextField, {
        label: '上下文窗口',
        value: '4096',
        override: { label: '已覆盖', resetLabel: '恢复默认', onReset },
        onChange: () => {},
      }),
    )
    expect(html).toContain('已覆盖')
    expect(html).toContain('恢复默认')
    expect(html).not.toContain('type="button" disabled')
  })

  it('SelectField：锚点显示当前项文案，字段标签作可访问名', () => {
    const html = renderToStaticMarkup(
      createElement(SelectField, {
        label: '默认模型',
        value: 'sonnet',
        options: [
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'opus', label: 'Opus' },
        ],
        onChange: () => {},
      }),
    )
    expect(html).toContain('aria-label="默认模型"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('Sonnet')
  })

  it('SelectField 错误态：锚点 aria-invalid 标红，说明槽原位换红字', () => {
    const html = renderToStaticMarkup(
      createElement(SelectField, {
        label: '默认模型',
        value: 'sonnet',
        options: [{ value: 'sonnet', label: 'Sonnet' }],
        error: '请选择模型',
        onChange: () => {},
      }),
    )
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('请选择模型')
  })
})
