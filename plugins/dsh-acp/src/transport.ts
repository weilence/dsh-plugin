import { createHash, randomBytes } from 'node:crypto'
import { chmod, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { AUTH_LINE_LIMIT_BYTES, HANDSHAKE_TAG, HANDSHAKE_VERSION, isRecord } from './shared'

export interface AuthorizedStreams {
  input: ReadableStream<Uint8Array>
  output: WritableStream<Uint8Array>
}

export interface LocalServerOptions {
  endpoint: string
  maxConnections: number
  maxFrameBytes: number
  handshakeTimeoutMs: number
  writeTimeoutMs: number
  verifyToken: (token: string) => Promise<boolean>
  onAuthorized: (streams: AuthorizedStreams) => void
}

export function createEndpoint(stateDir: string, platform: NodeJS.Platform = process.platform): string {
  const nonce = randomBytes(8).toString('hex')
  if (platform === 'win32') return `\\\\.\\pipe\\dsh-acp-server-${nonce}`
  const candidate = join(stateDir, `acp-${nonce}.sock`)
  if (Buffer.byteLength(candidate) <= 96) return candidate
  const tag = createHash('sha256').update(stateDir).digest('hex').slice(0, 12)
  return join(tmpdir(), `dsh-acp-${tag}-${nonce}.sock`)
}

function isPipeEndpoint(endpoint: string): boolean {
  return endpoint.startsWith('\\\\.\\pipe\\')
}

function handshakeResponse(ok: boolean, error?: string): string {
  return `${JSON.stringify({ [HANDSHAKE_TAG]: HANDSHAKE_VERSION, ...(ok ? { ok: true } : { ok: false, error: error ?? 'unauthorized' }) })}\n`
}

function readHandshakeLine(
  socket: Socket,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ line: string; leftover: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
    }
    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      socket.pause()
      settle()
    }
    const onError = (error: Error): void => finish(() => reject(error))
    const onClose = (): void => finish(() => reject(new Error('连接在握手完成前关闭')))
    const onData = (chunk: Buffer): void => {
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(0x0a)
      if (newline === -1) {
        if (buffer.length > maxBytes) finish(() => reject(new Error('握手帧超过上限')))
        return
      }
      if (newline > maxBytes) {
        finish(() => reject(new Error('握手帧超过上限')))
        return
      }
      const line = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '')
      const leftover = Buffer.from(buffer.subarray(newline + 1))
      finish(() => resolve({ line, leftover }))
    }
    const timer = setTimeout(() => finish(() => reject(new Error('握手超时'))), timeoutMs)
    timer.unref?.()
    socket.on('data', onData)
    socket.on('error', onError)
    socket.on('close', onClose)
    socket.resume()
  })
}

function writeWithTimeout(socket: Socket, data: Buffer, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed || !socket.writable) {
      reject(new Error('连接已关闭'))
      return
    }
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.off('close', onClose)
      socket.off('error', onError)
      if (error === undefined) resolve()
      else reject(error)
    }
    const onClose = (): void => finish(new Error('连接已关闭'))
    const onError = (error: Error): void => finish(error)
    const timer = setTimeout(() => {
      finish(new Error('连接写入超时'))
      socket.destroy()
    }, timeoutMs)
    timer.unref?.()
    socket.once('close', onClose)
    socket.once('error', onError)
    socket.write(data, (error) => {
      finish(error ?? undefined)
    })
  })
}

function createSocketOutput(socket: Socket, writeTimeoutMs: number): WritableStream<Uint8Array> {
  return new WritableStream<Uint8Array>({
    async write(chunk) {
      await writeWithTimeout(socket, Buffer.from(chunk), writeTimeoutMs)
    },
    close() {
      if (!socket.destroyed) socket.end()
    },
    abort() {
      socket.destroy()
    },
  })
}

function createBoundedInput(socket: Socket, maxFrameBytes: number): ReadableStream<Uint8Array> {
  const web = Readable.toWeb(socket) as ReadableStream<Uint8Array>
  const reader = web.getReader()
  let lineBytes = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        if (value === undefined) return
        for (const byte of value) {
          if (byte === 0x0a) {
            lineBytes = 0
            continue
          }
          lineBytes += 1
          if (lineBytes > maxFrameBytes) {
            controller.error(new Error('ACP 帧超过 maxFrameBytes'))
            void reader.cancel().catch(() => {})
            socket.destroy()
            return
          }
        }
        controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } catch {
        // 连接已由对端关闭。
      }
      socket.destroy()
    },
  })
}

export class LocalAcpServer {
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  private closed = false

  constructor(private readonly options: LocalServerOptions) {
    this.server = createServer({ pauseOnConnect: true }, (socket) => {
      this.handle(socket)
    })
    // 监听期间的 accept 错误不应击穿宿主进程；单连接错误由 socket 监听器吸收。
    this.server.on('error', () => {})
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        this.server.off('error', onError)
        resolve()
      }
      this.server.once('error', onError)
      this.server.once('listening', onListening)
      this.server.listen(this.options.endpoint)
    })
    if (!isPipeEndpoint(this.options.endpoint)) {
      await chmod(this.options.endpoint, 0o600)
    }
  }

  dropConnections(): void {
    for (const socket of this.sockets) socket.destroy()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.dropConnections()
    if (this.server.listening) {
      await new Promise<void>((resolve) => {
        this.server.close(() => {
          resolve()
        })
      })
    }
    if (!isPipeEndpoint(this.options.endpoint)) {
      await rm(this.options.endpoint, { force: true }).catch(() => {})
    }
  }

  private handle(socket: Socket): void {
    socket.on('error', () => {})
    this.sockets.add(socket)
    socket.once('close', () => {
      this.sockets.delete(socket)
    })
    if (this.closed) {
      socket.destroy()
      return
    }
    if (this.sockets.size > this.options.maxConnections) {
      this.reject(socket, 'busy')
      return
    }
    void this.accept(socket)
  }

  private reject(socket: Socket, error: string): void {
    socket.on('error', () => {})
    socket.resume()
    socket.end(handshakeResponse(false, error))
    const timer = setTimeout(() => {
      socket.destroy()
    }, 1000)
    timer.unref?.()
    socket.once('close', () => {
      clearTimeout(timer)
    })
  }

  private async accept(socket: Socket): Promise<void> {
    try {
      const handshake = await readHandshakeLine(
        socket,
        AUTH_LINE_LIMIT_BYTES,
        this.options.handshakeTimeoutMs,
      )
      let authorized = false
      try {
        const parsed: unknown = JSON.parse(handshake.line)
        if (
          isRecord(parsed) &&
          parsed[HANDSHAKE_TAG] === HANDSHAKE_VERSION &&
          typeof parsed.token === 'string' &&
          (await this.options.verifyToken(parsed.token))
        )
          authorized = true
      } catch {
        authorized = false
      }
      if (!authorized) {
        await writeWithTimeout(
          socket,
          Buffer.from(handshakeResponse(false, 'unauthorized')),
          this.options.writeTimeoutMs,
        ).catch(() => {})
        if (!socket.destroyed) socket.end()
        return
      }
      await writeWithTimeout(socket, Buffer.from(handshakeResponse(true)), this.options.writeTimeoutMs)
      if (socket.destroyed || this.closed) {
        socket.destroy()
        return
      }
      if (handshake.leftover.length > 0) socket.unshift(handshake.leftover)
      const input = createBoundedInput(socket, this.options.maxFrameBytes)
      const output = createSocketOutput(socket, this.options.writeTimeoutMs)
      this.options.onAuthorized({ input, output })
    } catch {
      socket.destroy()
    }
  }
}
