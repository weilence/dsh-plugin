import { useEffect, useState } from 'react'

/** 挂载满 ms 毫秒后才为真，卸载即作废：给「读取中」一类的提示用——短暂到看不见的等待不该让提示闪现一下。 */
export function useAfterMount(ms: number): boolean {
  const [elapsed, setElapsed] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setElapsed(true), ms)
    return () => clearTimeout(timer)
  }, [ms])
  return elapsed
}
