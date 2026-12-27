import { connect, type Socket } from 'node:net'
import { Readable, Writable } from 'node:stream'
import {
  client as createAcpClient,
  methods,
  ndJsonStream,
  type ClientConnection,
  type RequestPermissionOutcome,
  type RequestPermissionRequest,
  type SessionNotification,
  type Stream,
} from '@agentclientprotocol/sdk'
import { HANDSHAKE_TAG, HANDSHAKE_VERSION } from '../../src/shared'

interface HandshakeResponse {
  ok: boolean
  error?: string
}

function readLine(socket: Socket, timeoutMs = 3000): Promise<{ line: string; leftover: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer: Buffer = Buffer.alloc(0)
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
    const onClose = (): void => {
      finish(() => reject(new Error('socket closed before handshake response')))
    }
    const onData = (chunk: Buffer): void => {
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(0x0a)
      if (newline === -1) return
      const line = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '')
      const leftover = Buffer.from(buffer.subarray(newline + 1))
      finish(() => resolve({ line, leftover }))
    }
    const timer = setTimeout(() => finish(() => reject(new Error('handshake response timeout'))), timeoutMs)
    timer.unref?.()
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('close', onClose)
    socket.resume()
  })
}

function connectEndpoint(endpoint: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint)
    const onError = (error: Error): void => {
      socket.off('connect', onConnect)
      reject(error)
    }
    const onConnect = (): void => {
      socket.off('error', onError)
      resolve(socket)
    }
    socket.once('error', onError)
    socket.once('connect', onConnect)
  })
}

export interface AuthAttempt {
  socket: Socket
  response: HandshakeResponse
  leftover: Buffer
}

export async function attemptAuth(
  endpoint: string,
  token: string | undefined,
  options: { malformed?: boolean } = {},
): Promise<AuthAttempt> {
  const socket = await connectEndpoint(endpoint)
  socket.on('error', () => {})
  const payload =
    options.malformed === true
      ? 'not-json\n'
      : token === undefined
        ? `${JSON.stringify({ [HANDSHAKE_TAG]: HANDSHAKE_VERSION })}\n`
        : `${JSON.stringify({ [HANDSHAKE_TAG]: HANDSHAKE_VERSION, token })}\n`
  socket.write(payload)
  const { line, leftover } = await readLine(socket)
  let parsed: unknown
  try {
    parsed = JSON.parse(line) as unknown
  } catch {
    socket.destroy()
    throw new Error(`bridge handshake response was not JSON: ${line}`)
  }
  const record = parsed as Record<string, unknown>
  if (record[HANDSHAKE_TAG] !== HANDSHAKE_VERSION) {
    socket.destroy()
    throw new Error('bridge handshake response tag mismatch')
  }
  return {
    socket,
    response: {
      ok: record.ok === true,
      ...(typeof record.error === 'string' ? { error: record.error } : {}),
    },
    leftover,
  }
}

function toWebStream(socket: Socket, leftover: Buffer): Stream {
  socket.pause()
  if (leftover.length > 0) socket.unshift(leftover)
  const input = Readable.toWeb(socket) as ReadableStream<Uint8Array>
  const output = Writable.toWeb(socket) as WritableStream<Uint8Array>
  return ndJsonStream(output, input)
}

export type PermissionAnswer = RequestPermissionOutcome

export interface TestClientOptions {
  endpoint: string
  token: string
  label?: string
  permissionAnswer?:
    PermissionAnswer | ((request: RequestPermissionRequest) => PermissionAnswer | Promise<PermissionAnswer>)
  onUpdate?: (notification: SessionNotification) => void
}

interface UpdateWaiter {
  predicate: (notification: SessionNotification) => boolean
  resolve: (notification: SessionNotification) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface TestClient {
  socket: Socket
  acp: ClientConnection
  agent: ClientConnection['agent']
  updates: SessionNotification[]
  permissionRequests: RequestPermissionRequest[]
  waitForUpdate(
    predicate: (notification: SessionNotification) => boolean,
    timeoutMs?: number,
  ): Promise<SessionNotification>
  waitForPermission(timeoutMs?: number): Promise<RequestPermissionRequest>
  close(): void
}

export async function createTestClient(options: TestClientOptions): Promise<TestClient> {
  const auth = await attemptAuth(options.endpoint, options.token)
  if (!auth.response.ok) {
    auth.socket.destroy()
    throw new Error(`authentication failed: ${auth.response.error ?? 'unknown'}`)
  }
  const socket = auth.socket
  socket.removeAllListeners('error')
  socket.on('error', () => {})
  const updates: SessionNotification[] = []
  const permissionRequests: RequestPermissionRequest[] = []
  const waiters: UpdateWaiter[] = []
  const permissionWaiters: Array<{
    resolve: (request: RequestPermissionRequest) => void
    reject: (error: Error) => void
    timer: NodeJS.Timeout
  }> = []
  const app = createAcpClient({ name: options.label ?? 'dsh-acp-test-client' })
  app.onNotification(methods.client.session.update, ({ params }) => {
    updates.push(params)
    options.onUpdate?.(params)
    for (const waiter of [...waiters]) {
      if (!waiter.predicate(params)) continue
      clearTimeout(waiter.timer)
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(params)
    }
  })
  app.onRequest(methods.client.session.requestPermission, async ({ params }) => {
    permissionRequests.push(params)
    for (const waiter of [...permissionWaiters]) {
      clearTimeout(waiter.timer)
      permissionWaiters.splice(permissionWaiters.indexOf(waiter), 1)
      waiter.resolve(params)
    }
    const answer =
      typeof options.permissionAnswer === 'function'
        ? await options.permissionAnswer(params)
        : (options.permissionAnswer ?? { outcome: 'selected', optionId: 'allow-once' })
    return { outcome: answer }
  })
  const stream = toWebStream(socket, auth.leftover)
  const acp = app.connect(stream)
  acp.closed.catch(() => {})
  const client: TestClient = {
    socket,
    acp,
    agent: acp.agent,
    updates,
    permissionRequests,
    waitForUpdate(predicate, timeoutMs = 3000) {
      const existing = updates.find(predicate)
      if (existing !== undefined) return Promise.resolve(existing)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`timed out waiting for session/update; saw ${updates.length} updates`))
        }, timeoutMs)
        waiters.push({ predicate, resolve, reject, timer })
      })
    },
    waitForPermission(timeoutMs = 3000) {
      const existing = permissionRequests[0]
      if (existing !== undefined) return Promise.resolve(existing)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = permissionWaiters.findIndex((waiter) => waiter.timer === timer)
          if (index >= 0) permissionWaiters.splice(index, 1)
          reject(new Error('timed out waiting for permission request'))
        }, timeoutMs)
        permissionWaiters.push({ resolve, reject, timer })
      })
    },
    close() {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('client closed'))
      }
      for (const waiter of permissionWaiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('client closed'))
      }
      try {
        acp.close()
      } catch {
        // 连接可能已被对端关闭。
      }
      socket.destroy()
    },
  }
  return client
}

export interface RawClient {
  socket: Socket
  send(line: string): void
  waitForClose(timeoutMs?: number): Promise<void>
  destroy(): void
}

export async function createRawClient(endpoint: string, token: string): Promise<RawClient> {
  const auth = await attemptAuth(endpoint, token)
  if (!auth.response.ok) {
    auth.socket.destroy()
    throw new Error(`authentication failed: ${auth.response.error ?? 'unknown'}`)
  }
  const socket = auth.socket
  socket.removeAllListeners('error')
  socket.on('error', () => {})
  socket.pause()
  if (auth.leftover.length > 0) socket.unshift(auth.leftover)
  return {
    socket,
    send(line: string) {
      socket.write(line)
    },
    waitForClose(timeoutMs = 3000) {
      if (socket.destroyed) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for socket close')), timeoutMs)
        timer.unref?.()
        socket.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        socket.resume()
      })
    },
    destroy() {
      socket.destroy()
    },
  }
}
