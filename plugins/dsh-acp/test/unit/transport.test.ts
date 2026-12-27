import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createEndpoint } from '../../src/transport'

describe('本地 endpoint 命名', () => {
  it('Windows 使用随机命名管道，POSIX 使用状态目录 socket 或 tmp 回退', () => {
    const pipe = createEndpoint('C:\\state', 'win32')
    expect(pipe.startsWith('\\\\.\\pipe\\dsh-acp-server-')).toBe(true)
    expect(createEndpoint('C:\\state', 'win32')).not.toBe(pipe)

    const socket = createEndpoint('/tmp/state', 'linux')
    expect(socket).not.toContain('pipe')
    expect(socket).toContain('acp-')
    expect(socket.endsWith('.sock')).toBe(true)
    expect(createEndpoint('/tmp/state', 'linux')).not.toBe(socket)

    const longDir = join('/tmp', 'x'.repeat(120))
    const fallback = createEndpoint(longDir, 'linux')
    expect(fallback.startsWith(tmpdir())).toBe(true)
    expect(fallback.endsWith('.sock')).toBe(true)
  })
})
