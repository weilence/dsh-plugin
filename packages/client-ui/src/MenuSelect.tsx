import { useCallback, useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './menu-select.module.css'

/** 下拉选项；value 即官方 Menu 的行 id。 */
export interface MenuSelectOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
  /** 分组标题：同组连续排列的选项共用一行标题，标题前画一条分隔线；无组选项不画。 */
  group?: string
}

/**
 * 选项列表 → 官方 Menu 条目：组名变化处插入分隔线与标题行（官方 MenuLabel）；无组选项只在
 * 前面已有条目时画分隔线。
 */
function toMenuEntries<T extends string>(
  options: readonly MenuSelectOption<T>[],
  disabled: boolean | undefined,
): MenuEntry[] {
  const entries: MenuEntry[] = []
  let group: string | undefined
  options.forEach((option, index) => {
    if (option.group !== group) {
      if (entries.length > 0) entries.push({ type: 'separator', id: `separator-${index}` })
      if (option.group !== undefined)
        entries.push({ type: 'label', id: `label-${index}`, text: option.group })
      group = option.group
    }
    entries.push({ id: option.value, label: option.label, disabled: disabled || option.disabled })
  })
  return entries
}

// 对齐官方语言选择器的形态（client-locale LanguageRow）：选择器药丸锚点 +
// 官方 Menu portal 浮层；颜色尺寸取官方同名 token，主题升级自动跟随。
export function MenuSelect<T extends string>(props: {
  /** 可访问名（aria-label；工具行裸控件没有可见标签）。 */
  label: string
  value: T
  options: readonly MenuSelectOption<T>[]
  disabled?: boolean
  /** 附加类挂在锚点按钮上，只管按钮自身的皮肤（如筛选生效的底色）。 */
  className?: string
  /**
   * 附加类挂在 Menu 的锚点包裹层上——父级 flex 里真正的 flex 项是它。布局约束（flex / min-width /
   * max-width）必须挂这里：挂在按钮上时百分比相对包裹层求值，会把按钮压成自身宽度的百分比。
   */
  rootClassName?: string
  /** 非法态：锚点以 aria-invalid 标红（红环样式在锚点 CSS），错误文案由调用方的说明槽承载。 */
  invalid?: boolean
  /** 锚点前导图标（如分支图标），紧贴锚点文案。 */
  icon?: ReactNode
  /** 锚点文案覆盖：选中项在菜单里与锚点上要显示的不同时用（如「全部」项在锚点上显示当前分支）。 */
  anchorLabel?: string
  /** 弹窗内作为初始焦点（透传官方 Modal 的 data-modal-autofocus 契约）。 */
  modalAutofocus?: boolean
  onChange(value: T): void
}) {
  const {
    label,
    value,
    options,
    disabled,
    className,
    rootClassName,
    invalid,
    icon,
    anchorLabel,
    modalAutofocus,
    onChange,
  } = props
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const text = anchorLabel ?? options.find((option) => option.value === value)?.label ?? value
  return (
    <Menu
      open={open}
      portal
      className={rootClassName}
      onClose={close}
      items={toMenuEntries(options, disabled)}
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
          data-modal-autofocus={modalAutofocus || undefined}
          disabled={disabled}
          onClick={() => setOpen((previous) => !previous)}
        >
          <span className={css.selectorText}>
            {icon}
            <span className={css.selectorLabel}>{text}</span>
          </span>
          <IconChevronDownOutlineRegular className={css.chevron} />
        </button>
      }
    />
  )
}
