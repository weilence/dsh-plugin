import { describe, expect, it } from 'vitest'
import { isContentFilterRejection, isTransientUpstreamFailure } from '../src/web/retry'

describe('智谱网页瞬时失败分类', () => {
  it('识别 5xx、平台网络错误与传输类异常', () => {
    expect(
      isTransientUpstreamFailure(
        'MCP error -500: 500 Internal Server Error: "{"error":{"code":"1234","message":"网络错误，错误id：abc，请稍后重试"}}"',
      ),
    ).toBe(true)
    expect(isTransientUpstreamFailure('MCP error -502: 502 Bad Gateway')).toBe(true)
    expect(isTransientUpstreamFailure('网络错误，错误id：abc，请稍后重试')).toBe(true)
    expect(isTransientUpstreamFailure(Object.assign(new Error('x'), { status: 503 }))).toBe(true)
    expect(isTransientUpstreamFailure(new TypeError('fetch failed'))).toBe(true)
    expect(isTransientUpstreamFailure(Object.assign(new Error('x'), { code: 'REQUEST_TIMEOUT' }))).toBe(true)
  })

  it('4xx、协议错误与内容过滤不视为瞬时失败', () => {
    const filtered =
      'MCP error -400: {"contentFilter":[{"level":1,"role":"search"}],"error":{"code":"1301","message":"系统检测到不安全内容"}}'
    expect(isContentFilterRejection(filtered)).toBe(true)
    expect(isTransientUpstreamFailure(filtered)).toBe(false)
    expect(isTransientUpstreamFailure(Object.assign(new Error('x'), { status: 401 }))).toBe(false)
    expect(isTransientUpstreamFailure(new Error('智谱搜索结果不是来源列表'))).toBe(false)
    expect(isContentFilterRejection('MCP error -400: 参数错误')).toBe(false)
  })
})
