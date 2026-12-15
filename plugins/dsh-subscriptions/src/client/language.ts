export interface LanguageSource {
  active(): string
  subscribe(listener: () => void): () => void
  /** 与宿主的连接重建后 Host 可能已重启，语言要重新上报。 */
  onReset(listener: () => void): () => void
  report(language: string): Promise<{ changed: boolean }>
  onChanged(): void
}

export function reportUiLanguage(source: LanguageSource): () => void {
  let reported: string | undefined
  let pending: string | undefined
  let tail: Promise<void> = Promise.resolve()
  const report = () => {
    const active = source.active()
    if (active === reported || active === pending) return
    pending = active
    // 串行上报：两次切换并发时保证 Host 收到的顺序与界面一致。
    const run = async () => {
      try {
        const result = await source.report(active)
        reported = active
        if (result.changed) source.onChanged()
      } catch {
        // 失败不记为已上报：下一次语言快照变化或连接重建时重试。
      } finally {
        pending = undefined
      }
    }
    tail = tail.then(run, run)
  }
  report()
  const disposers = [
    source.subscribe(report),
    source.onReset(() => {
      // 在途的那次可能正因宿主重启而失败：清掉去重标记，在它之后再报一次。
      reported = undefined
      pending = undefined
      report()
    }),
  ]
  return () => disposers.forEach((dispose) => dispose())
}
