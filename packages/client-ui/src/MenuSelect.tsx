import { useCallback, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './menu-select.module.css'

/** 下拉选项；value 即官方 Menu 的行 id。 */
export interface MenuSelectOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
}

// 对齐官方语言选择器的形态（client-locale LanguageRow）：选择器药丸锚点 +
// 官方 Menu portal 浮层；颜色尺寸取官方同名 token，主题升级自动跟随。
export function MenuSelect<T extends string>(props: {
  /** 可访问名（aria-label；工具行裸控件没有可见标签）。 */
  label: string
  value: T
  options: readonly MenuSelectOption<T>[]
  disabled?: boolean
  /** 附加类挂在锚点按钮上（工具行 / 字段行的宽度布局用）。 */
  className?: string
  /** 非法态：锚点以 aria-invalid 标红（红环样式在锚点 CSS），错误文案由调用方的说明槽承载。 */
  invalid?: boolean
  onChange(value: T): void
}) {
  const { label, value, options, disabled, className, invalid, onChange } = props
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const activeLabel = options.find((option) => option.value === value)?.label ?? value
  return (
    <Menu
      open={open}
      portal
      onClose={close}
      items={options.map((option) => ({
        id: option.value,
        label: option.label,
        disabled: disabled || option.disabled,
      }))}
      selectedId={value}
      onSelect={(id) => {
        setOpen(false)
        // 行 id 由 options 的 value 生成，T 之外的值到不了这里
        onChange(id as T)
      }}
      anchor={
        <button
          type="button"
          className={className === undefined ? css.selector : `${css.selector} ${className}`}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          onClick={() => setOpen((previous) => !previous)}
        >
          {activeLabel}
          <IconChevronDownOutlineRegular className={css.chevron} />
        </button>
      }
    />
  )
}
