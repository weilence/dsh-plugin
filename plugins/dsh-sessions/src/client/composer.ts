/** 会话输入框的 DOM 写入通道：`[data-composer-input]` contenteditable，按会话根定位。 */

const COMPOSER_EDITABLE_SELECTOR = '[data-composer-input]'
const CONVERSATION_SESSION_SELECTOR = '[data-conversation-session]'

/** 找到指定会话的 composer 可编辑面；另一挂载视图的 composer 永不命中。 */
export function composerSurface(sessionId: string): HTMLElement | null {
  for (const surface of document.querySelectorAll(COMPOSER_EDITABLE_SELECTOR)) {
    const owner = surface.closest(CONVERSATION_SESSION_SELECTOR)
    if (owner instanceof HTMLElement && owner.dataset.conversationSession === sessionId) {
      return surface as HTMLElement
    }
  }
  return null
}

/**
 * 把目标消息文本写回 composer：走原生编辑管线（全选 + insertText，等价用户键入，
 * 会触发 Lexical 采纳）；execCommand 不可用时退化为直接写 textContent。
 * 尽力而为：找不到 composer 返回 false，绝不抛出。
 */
export function fillComposer(text: string, sessionId: string): boolean {
  const editable = composerSurface(sessionId)
  if (editable === null) return false
  editable.focus()
  const selection = document.getSelection()
  if (selection !== null) {
    const range = document.createRange()
    range.selectNodeContents(editable)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  let ok = false
  try {
    ok = document.execCommand('insertText', false, text)
  } catch {
    ok = false
  }
  if (ok) return true
  editable.textContent = text
  editable.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

/** composer 当前草稿文本（未挂载时为空串）：回填的「非空不覆盖」守卫用。 */
export function composerText(sessionId: string): string {
  const surface = composerSurface(sessionId)
  return surface === null ? '' : (surface.textContent ?? '')
}
