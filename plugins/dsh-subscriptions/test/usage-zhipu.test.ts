import { describe, expect, it, vi } from 'vitest'
import { fetchZhipuQuota, parseQuota, type QuotaWireBody } from '../src/usage/zhipu'

function okBody(): QuotaWireBody {
  return {
    success: true,
    data: {
      limits: [
        { type: 'TOKENS_LIMIT', unit: 3, percentage: 25, nextResetTime: 1730000000000 },
        { type: 'TOKENS_LIMIT', unit: 6, percentage: 40, nextResetTime: 1730600000000 },
        { type: 'TIME_LIMIT', unit: 5, percentage: 7, usageDetails: [] },
      ],
    },
  }
}

function jsonResponse(body: QuotaWireBody): Response {
  return Response.json(body)
}

describe('parseQuota', () => {
  it('正常三窗口：标签、已用百分比、重置时间', () => {
    const windows = parseQuota(okBody())
    expect(windows.map((w) => w.label)).toEqual([
      { kind: 'window', windowMins: 300 },
      { kind: 'window', windowMins: 10080 },
      { kind: 'toolCalls' },
    ])
    expect(windows.map((w) => w.usedPct)).toEqual([25, 40, 7])
    expect(windows[0].resetMs).toBe(1730000000000)
    expect(windows.map((w) => w.id)).toEqual(['TOKENS_LIMIT#3', 'TOKENS_LIMIT#6', 'TIME_LIMIT#5'])
  })

  it('未知 type 原样保留，label 回退为 type', () => {
    const windows = parseQuota({ data: { limits: [{ type: 'NEW_LIMIT', unit: 9 }] } })
    expect(windows).toHaveLength(1)
    expect(windows[0].label).toEqual({ kind: 'text', text: 'NEW_LIMIT' })
    expect(windows[0].usedPct).toBeNull()
    expect(windows[0].resetMs).toBeNull()
  })

  it('success:false 抛出接口 msg', () => {
    expect(() => parseQuota({ success: false, msg: '配额服务不可用' })).toThrow('配额服务不可用')
  })

  it('缺少 data 字段抛错', () => {
    expect(() => parseQuota({ success: true })).toThrow('响应缺少 data 字段')
  })

  it('limits 为空抛错', () => {
    expect(() => parseQuota({ data: { limits: [] } })).toThrow('响应缺少配额条目')
  })

  it('percentage 越界钳制到 [0,100]', () => {
    const windows = parseQuota({
      data: {
        limits: [
          { type: 'TOKENS_LIMIT', unit: 3, percentage: 150 },
          { type: 'TOKENS_LIMIT', unit: 6, percentage: -5 },
        ],
      },
    })
    expect(windows.map((w) => w.usedPct)).toEqual([100, 0])
  })

  it('unit 缺失时 id 以 ? 占位', () => {
    const windows = parseQuota({ data: { limits: [{ type: 'TIME_LIMIT' }] } })
    expect(windows[0].id).toBe('TIME_LIMIT#?')
  })
})

describe('fetchZhipuQuota', () => {
  it('请求额度接口并携带裸 token，成功返回窗口与查询时间', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(okBody()))
    const res = await fetchZhipuQuota('test-key', { fetch: fetchMock })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://open.bigmodel.cn/api/monitor/usage/quota/limit')
    expect(init).toMatchObject({ method: 'GET' })
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('test-key')
    expect(headers.get('accept')).toBe('application/json')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.windows.map((w) => w.id)).toEqual(['TOKENS_LIMIT#3', 'TOKENS_LIMIT#6', 'TIME_LIMIT#5'])
      expect(typeof res.queriedAt).toBe('number')
    }
  })

  it('非 2xx 归为 unknown 失败并携带状态码', async () => {
    const fetchMock = vi.fn(async () => new Response('no', { status: 401 }))
    const res = await fetchZhipuQuota('test-key', { fetch: fetchMock })
    expect(res).toMatchObject({ ok: false, code: 'unknown' })
    if (!res.ok) expect(res.error).toContain('401')
  })

  it('业务失败（success:false）透传 msg 并归 unknown', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ success: false, msg: '限流' }))
    const res = await fetchZhipuQuota('test-key', { fetch: fetchMock })
    expect(res).toMatchObject({ ok: false, code: 'unknown', error: '限流' })
  })

  it('非传输类异常（拿到应答后的解析失败等）归为 unknown', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('网络中断')
    })
    const res = await fetchZhipuQuota('test-key', { fetch: fetchMock })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('网络中断')
  })

  it('传输类失败（断连 / 超时）原样抛出，交由服务层降级', async () => {
    const disconnect = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(fetchZhipuQuota('test-key', { fetch: disconnect })).rejects.toThrow(TypeError)
    const timeout = vi.fn(async () => {
      throw new DOMException('The operation was timed out', 'TimeoutError')
    })
    await expect(fetchZhipuQuota('test-key', { fetch: timeout })).rejects.toMatchObject({
      name: 'TimeoutError',
    })
  })
})
