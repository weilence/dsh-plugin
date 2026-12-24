const RETRY_DELAY_MS = 200
const MAX_ATTEMPTS = 2
// 智谱实测把上游 5xx / 网络错误包进 isError 文本：-5xx 的 MCP error、常见 5xx 文本或平台「网络错误，错误id：」。
const TRANSIENT_MESSAGE =
  /\bMCP error -5\d\d\b|\b5\d\d (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b|网络错误，错误id：/
const TRANSIENT_SDK_CODES = new Set([
  'REQUEST_TIMEOUT',
  'CONNECTION_CLOSED',
  'SEND_FAILED',
  'CLIENT_HTTP_FAILED_TO_OPEN_STREAM',
])

interface ToolResult {
  isError?: boolean
  content: readonly { type: string; text?: string }[]
}

export function toolErrorText(result: ToolResult): string {
  return result.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')
}

/** 内容安全过滤是确定性拒绝，重试无益；识别智谱 1301 的 contentFilter 响应。 */
export function isContentFilterRejection(detail: string): boolean {
  return detail.includes('contentFilter') && /"code"\s*:\s*"?1301"?/.test(detail)
}

/** 只把上游 5xx 与传输类失败视为瞬时故障；4xx、协议/解析错误与内容安全拒绝不重试。 */
export function isTransientUpstreamFailure(value: unknown): boolean {
  if (typeof value === 'string') return TRANSIENT_MESSAGE.test(value)
  if (typeof value !== 'object' || value === null) return false
  const status = (value as { status?: unknown }).status
  if (typeof status === 'number' && status >= 500 && status < 600) return true
  const code = (value as { code?: unknown }).code
  if (typeof code === 'number' && ((code <= -500 && code > -600) || (code >= 500 && code < 600))) return true
  if (typeof code === 'string' && TRANSIENT_SDK_CODES.has(code)) return true
  if (value instanceof TypeError) return true
  return TRANSIENT_MESSAGE.test(value instanceof Error ? value.message : '')
}

/** 同一 MCP 会话内对瞬时失败立即重试一次；等待可被取消，重试仍失败时把最后一次结果 / 异常交回调用方。 */
export async function callWithTransientRetry<T extends ToolResult>(
  call: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let result: T
    try {
      result = await call()
    } catch (error) {
      if (attempt < MAX_ATTEMPTS && !signal?.aborted && isTransientUpstreamFailure(error)) {
        await waitForRetry(RETRY_DELAY_MS, signal)
        continue
      }
      throw error
    }
    if (
      attempt < MAX_ATTEMPTS &&
      result.isError === true &&
      isTransientUpstreamFailure(toolErrorText(result))
    ) {
      await waitForRetry(RETRY_DELAY_MS, signal)
      continue
    }
    return result
  }
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

async function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) {
    await new Promise<void>((resolve) => setTimeout(resolve, ms))
    return
  }
  if (signal.aborted) throw abortError(signal)
  const abortSignal = signal
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      abortSignal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort(): void {
      clearTimeout(timer)
      reject(abortError(abortSignal))
    }
    abortSignal.addEventListener('abort', onAbort, { once: true })
  })
}
