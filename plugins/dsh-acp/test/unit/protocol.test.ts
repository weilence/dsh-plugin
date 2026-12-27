import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  AcpInputError,
  admitPromptContent,
  assistantUpdates,
  decodeSessionListCursor,
  encodeSessionListCursor,
  isAfterSessionListCursor,
  sameDirectory,
  toolCallUpdate,
  toolResultUpdate,
  turnEndToStopReason,
  validateAbsoluteCwd,
} from '../../src/protocol'
import {
  HANDSHAKE_TAG,
  STATE_DIR_NAME,
  STATE_VERSION,
  isRecord,
  parsePersistedOwned,
  parsePersistedState,
  resolveStateDir,
  tokensEqual,
} from '../../src/shared'

describe('prompt 内容收窄', () => {
  it('拼接文本并把 resource_link 降级为带标记文本', () => {
    const text = admitPromptContent([
      { type: 'text', text: 'hello ' },
      { type: 'resource_link', name: 'README.md', uri: 'file:///repo/README.md', mimeType: 'text/markdown' },
      { type: 'text', text: 'world' },
    ])
    expect(text).toContain('hello ')
    expect(text).toContain('[resource_link name="README.md" uri="file:///repo/README.md"]')
    expect(text.endsWith('world')).toBe(true)
  })

  it('拒绝空提示、图片、音频和嵌入资源', () => {
    expect(() => admitPromptContent([{ type: 'text', text: '   ' }])).toThrow(AcpInputError)
    expect(() =>
      admitPromptContent([
        {
          type: 'image',
          data: 'aGVsbG8=',
          mimeType: 'image/png',
        },
      ]),
    ).toThrow('inline image prompts are not supported')
    expect(() => admitPromptContent([{ type: 'audio', data: 'AA==', mimeType: 'audio/wav' }])).toThrow(
      'audio prompt content is not supported',
    )
    expect(() =>
      admitPromptContent([
        {
          type: 'resource',
          resource: { text: 'x', uri: 'file:///x' },
        },
      ]),
    ).toThrow('embedded resource prompt content is not supported')
  })
})

describe('会话事件投影', () => {
  it('assistant 消息只输出非空 reasoning/text 块', () => {
    const event = {
      type: 'assistant/message',
      seq: 1,
      time: 1,
      data: {
        turn: 1,
        step: 1,
        message: {
          id: 'assistant-1',
          content: [
            { type: 'reasoning', text: 'think' },
            { type: 'reasoning', text: '' },
            { type: 'text', text: 'answer' },
            { type: 'text', text: '' },
          ],
        },
        stream: [],
      },
    } as unknown as SessionEvent<'assistant/message'>
    expect(assistantUpdates(event)).toEqual([
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'assistant-1',
        content: { type: 'text', text: 'think' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'assistant-1',
        content: { type: 'text', text: 'answer' },
      },
    ])
  })

  it('工具调用与结果映射为标准更新', () => {
    const call = {
      type: 'tool/call',
      seq: 2,
      time: 2,
      data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{"cmd":"dir"}' },
    } as unknown as SessionEvent<'tool/call'>
    expect(toolCallUpdate(call)).toEqual({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'bash',
      kind: 'other',
      status: 'in_progress',
      rawInput: { cmd: 'dir' },
    })
    const badArgs = {
      ...call,
      data: { ...call.data, arguments: '{not-json' },
    } as unknown as SessionEvent<'tool/call'>
    expect((toolCallUpdate(badArgs) as { rawInput?: unknown }).rawInput).toBe('{not-json')
    const result = {
      type: 'tool/result',
      seq: 3,
      time: 3,
      data: {
        turn: 1,
        step: 1,
        message: {
          toolCallId: 'call-1',
          isError: true,
          content: [
            { type: 'text', text: 'failed' },
            { type: 'reasoning', text: 'ignored' },
          ],
        },
      },
    } as unknown as SessionEvent<'tool/result'>
    expect(toolResultUpdate(result)).toEqual({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'failed' } }],
    })
  })

  it('回合结束原因映射与官方一致', () => {
    expect(turnEndToStopReason({ kind: 'completed' } as never)).toBe('end_turn')
    expect(turnEndToStopReason({ kind: 'max-tokens' } as never)).toBe('max_tokens')
    expect(turnEndToStopReason({ kind: 'interrupted' } as never)).toBe('cancelled')
    expect(turnEndToStopReason({ kind: 'aborted', reason: 'user' } as never)).toBe('end_turn')
    expect(turnEndToStopReason({ kind: 'blocked' } as never)).toBe('end_turn')
    expect(turnEndToStopReason({ kind: 'error', error: { message: 'x' } } as never)).toBe('end_turn')
    expect(turnEndToStopReason({ kind: 'forked' } as never)).toBe('end_turn')
  })
})

describe('列表游标与路径校验', () => {
  it('游标可往返且拒绝非规范/畸形值', () => {
    const cursor = { updatedAt: 1700, sessionId: 'session-a' }
    const encoded = encodeSessionListCursor(cursor)
    expect(decodeSessionListCursor(encoded)).toEqual(cursor)
    expect(decodeSessionListCursor(undefined)).toBeUndefined()
    expect(decodeSessionListCursor(null)).toBeUndefined()
    expect(() => decodeSessionListCursor('bad cursor!')).toThrow(AcpInputError)
    expect(() => decodeSessionListCursor('e30')).toThrow(AcpInputError)
    expect(() => decodeSessionListCursor(Buffer.from('{"a":1}').toString('base64url'))).toThrow(AcpInputError)
    expect(
      isAfterSessionListCursor({ updatedAt: 100, sessionId: 'b' }, { updatedAt: 100, sessionId: 'a' }),
    ).toBe(true)
    expect(
      isAfterSessionListCursor({ updatedAt: 99, sessionId: 'z' }, { updatedAt: 100, sessionId: 'a' }),
    ).toBe(true)
    expect(
      isAfterSessionListCursor({ updatedAt: 101, sessionId: 'z' }, { updatedAt: 100, sessionId: 'a' }),
    ).toBe(false)
  })

  it('cwd 必须是绝对路径', () => {
    expect(() => validateAbsoluteCwd('relative/path')).toThrow('cwd must be an absolute path')
    expect(() => validateAbsoluteCwd(42)).toThrow('cwd must be an absolute path')
    expect(() => validateAbsoluteCwd(process.platform === 'win32' ? 'C:\\repo' : '/repo')).not.toThrow()
  })

  it('sameDirectory 比较真实路径并拒绝 undefined', async () => {
    expect(await sameDirectory(undefined, '/repo')).toBe(false)
    expect(await sameDirectory('/definitely/missing/a', '/definitely/missing/a')).toBe(true)
    expect(await sameDirectory('/definitely/missing/a', '/definitely/missing/b')).toBe(false)
  })
})

describe('状态文件解析与路径', () => {
  const valid = {
    version: STATE_VERSION,
    token: 'a'.repeat(43),
    generation: 1,
    enabled: true,
    endpoint: '',
    pid: 123,
  }

  it('解析合法状态且错误信息不回显原始内容', () => {
    expect(parsePersistedState(JSON.stringify(valid), 'state.json')).toEqual(valid)
    const secret = 'super-secret-token-value'
    let message = ''
    try {
      parsePersistedState(`{"token":"${secret}"}`, 'state.json')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('状态文件损坏')
    expect(message).not.toContain(secret)
    expect(() => parsePersistedState('not-json', 'state.json')).toThrow('状态文件损坏')
    expect(() => parsePersistedState(JSON.stringify({ ...valid, generation: 0 }), 'state.json')).toThrow(
      'generation 无效',
    )
    expect(() => parsePersistedState(JSON.stringify({ ...valid, enabled: 'yes' }), 'state.json')).toThrow(
      'enabled 无效',
    )
  })

  it('归属文件解析去重并拒绝损坏', () => {
    expect(
      parsePersistedOwned(JSON.stringify({ version: 1, sessionIds: ['a', 'b', 'a'] }), 'owned.json'),
    ).toEqual({ version: 1, sessionIds: ['a', 'b'] })
    expect(() => parsePersistedOwned('{', 'owned.json')).toThrow('会话归属文件损坏')
    expect(() => parsePersistedOwned(JSON.stringify({ version: 2, sessionIds: [] }), 'owned.json')).toThrow(
      'version 无效',
    )
    expect(() => parsePersistedOwned(JSON.stringify({ version: 1, sessionIds: [''] }), 'owned.json')).toThrow(
      'sessionIds 无效',
    )
  })

  it('stateDir 优先显式配置，其次 DSH_HOME，最后 ~/.dsh', () => {
    expect(resolveStateDir('/tmp/custom', { DSH_HOME: '/tmp/home' })).toContain('custom')
    expect(STATE_DIR_NAME).toBe('dsh-acp-server')
    expect(resolveStateDir(undefined, { DSH_HOME: '/tmp/home' })).toContain(STATE_DIR_NAME)
    expect(resolveStateDir(undefined, { DSH_HOME: '   ' })).toContain('.dsh')
  })

  it('令牌定长摘要比较与基础类型守卫', () => {
    expect(tokensEqual('token-a', 'token-a')).toBe(true)
    expect(tokensEqual('token-a', 'token-b')).toBe(false)
    expect(tokensEqual('short', 'a-much-longer-token')).toBe(false)
    expect(isRecord({})).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(HANDSHAKE_TAG).toBe('dshAcpServer')
  })
})
