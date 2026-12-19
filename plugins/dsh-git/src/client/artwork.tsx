/** 提交图的自绘小图标：官方图标集没有标签与云（远端）图形，与早先的合并图标同款自绘。 */

export function TagIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M2.5 2.5h5.2a1 1 0 0 1 .7.3l5.3 5.3a1 1 0 0 1 0 1.4l-4.2 4.2a1 1 0 0 1-1.4 0L2.8 8.4a1 1 0 0 1-.3-.7V2.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <circle cx="5.5" cy="5.5" r="1.1" fill="currentColor" />
    </svg>
  )
}

export function CloudIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M4.5 12.5a2.8 2.8 0 0 1-.4-5.6 3.8 3.8 0 0 1 7.4-.9 3 3 0 0 1-.4 6.5h-6.6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}
