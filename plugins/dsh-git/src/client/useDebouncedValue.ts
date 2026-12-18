import { useEffect, useState } from 'react'

/** 值稳定 delayMs 后才更新：输入即时回显，派生计算（过滤、重排泳道）按防抖后的值走。 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}
