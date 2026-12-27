import { connect, type Socket } from 'node:net'
import {
  AUTH_LINE_LIMIT_BYTES,
  HANDSHAKE_TAG,
  HANDSHAKE_VERSION,
  errorMessage,
  isRecord,
  resolveStateDir,
} from './shared'
import { StateStore } from './store'

const HANDSHAKE_TIMEOUT_MS = 5000

const USAGE = [
  '用法:',
  '  dsh-acp-server [proxy] [--state-dir <目录>]   作为 ACP 客户端的 stdio 代理',
  '  dsh-acp-server rotate [--state-dir <目录>]    轮换本地桥接令牌并踢掉现有连接',
  '  dsh-acp-server enable [--state-dir <目录>]    恢复本地桥接监听',
  '  dsh-acp-server disable [--state-dir <目录>]   停用本地桥接监听并踢掉现有连接',
  '  dsh-acp-server status [--state-dir <目录>]    查看桥接状态（不显示令牌）',
  '',
  '代理只负责连接、认证与标准 NDJSON 转发；不通过参数或环境变量接收令牌，',
  '令牌从状态目录的受保护 state.json 读取，stdout 只承载 ACP 协议帧。',
].join('\n')

interface ParsedArgs {
  command: 'proxy' | 'rotate' | 'enable' | 'disable' | 'status'
  stateDir?: string
  help: boolean
}

function parseArgs(argv: string[]): ParsedArgs {
  let command: ParsedArgs['command'] | undefined
  let stateDir: string | undefined
  let help = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--state-dir') {
      const value = argv[index + 1]
      if (value === undefined || value.trim().length === 0) {
        throw new Error('--state-dir 需要一个目录路径')
      }
      stateDir = value
      index += 1
      continue
    }
    if (arg.startsWith('--state-dir=')) {
      const value = arg.slice('--state-dir='.length)
      if (value.trim().length === 0) throw new Error('--state-dir 需要一个目录路径')
      stateDir = value
      continue
    }
    if (arg.startsWith('-')) throw new Error(`未知选项: ${arg}`)
    if (command !== undefined) throw new Error(`多余的参数: ${arg}`)
    if (arg !== 'proxy' && arg !== 'rotate' && arg !== 'enable' && arg !== 'disable' && arg !== 'status') {
      throw new Error(`未知子命令: ${arg}`)
    }
    command = arg
  }
  return { command: command ?? 'proxy', stateDir, help }
}

interface HandshakeResponse {
  ok: boolean
  error?: string
  leftover: Buffer
}

function readHandshakeResponse(socket: Socket): Promise<HandshakeResponse> {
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
    const onClose = (): void => finish(() => reject(new Error('本地桥接在握手完成前关闭')))
    const parse = (line: string, leftover: Buffer): void => {
      let parsed: unknown
      try {
        parsed = JSON.parse(line) as unknown
      } catch {
        finish(() => reject(new Error('本地桥接握手响应不是有效 JSON')))
        return
      }
      if (!isRecord(parsed) || parsed[HANDSHAKE_TAG] !== HANDSHAKE_VERSION) {
        finish(() => reject(new Error('本地桥接握手响应协议不匹配')))
        return
      }
      finish(() =>
        resolve({
          ok: parsed.ok === true,
          ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
          leftover,
        }),
      )
    }
    const onData = (chunk: Buffer): void => {
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(0x0a)
      if (newline === -1) {
        if (buffer.length > AUTH_LINE_LIMIT_BYTES) finish(() => reject(new Error('握手响应超过上限')))
        return
      }
      if (newline > AUTH_LINE_LIMIT_BYTES) {
        finish(() => reject(new Error('握手响应超过上限')))
        return
      }
      const line = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '')
      const leftover = Buffer.from(buffer.subarray(newline + 1))
      parse(line, leftover)
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error('等待本地桥接握手超时'))),
      HANDSHAKE_TIMEOUT_MS,
    )
    timer.unref?.()
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('close', onClose)
    socket.resume()
  })
}

function connectSocket(endpoint: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint)
    const onError = (error: Error): void => {
      socket.off('connect', onConnect)
      reject(new Error(`无法连接本地桥接: ${error.message}`))
    }
    const onConnect = (): void => {
      socket.off('error', onError)
      resolve(socket)
    }
    socket.once('error', onError)
    socket.once('connect', onConnect)
  })
}

async function runProxy(store: StateStore): Promise<void> {
  const state = await store.readState()
  if (!state.enabled) {
    process.stderr.write(
      'dsh-acp-server: 本地桥接已停用；先执行 dsh-acp-server enable 并在 Desktop 中启用插件。\n',
    )
    process.exitCode = 1
    return
  }
  if (state.endpoint.length === 0) {
    process.stderr.write(
      'dsh-acp-server: 本地桥接尚未就绪；请确认 Desktop 正在运行且已启用 @weilence/dsh-acp-server。\n',
    )
    process.exitCode = 1
    return
  }
  const socket = await connectSocket(state.endpoint)
  socket.on('error', (error: Error) => {
    process.stderr.write(`dsh-acp-server: 本地桥接连接错误: ${error.message}\n`)
    process.exitCode = 1
  })
  socket.write(`${JSON.stringify({ [HANDSHAKE_TAG]: HANDSHAKE_VERSION, token: state.token })}\n`)
  let handshake: HandshakeResponse
  try {
    handshake = await readHandshakeResponse(socket)
  } catch (error) {
    socket.destroy()
    throw error
  }
  if (!handshake.ok) {
    socket.destroy()
    process.stderr.write(`dsh-acp-server: 本地桥接认证失败 (${handshake.error ?? 'unauthorized'})\n`)
    process.exitCode = 1
    return
  }
  if (handshake.leftover.length > 0) process.stdout.write(handshake.leftover)
  socket.pipe(process.stdout)
  process.stdin.pipe(socket)
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0)
  })
  process.stdin.on('error', () => {})
  const stop = (): void => {
    socket.destroy()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  await new Promise<void>((resolve) => {
    socket.once('close', () => {
      process.stdin.unpipe(socket)
      process.stdin.destroy()
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      resolve()
    })
  })
  if (process.exitCode === undefined) process.exitCode = 0
}

async function main(): Promise<void> {
  let args: ParsedArgs
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`dsh-acp-server: ${errorMessage(error)}\n${USAGE}\n`)
    process.exitCode = 2
    return
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const store = new StateStore(resolveStateDir(args.stateDir))
  switch (args.command) {
    case 'rotate': {
      const state = await store.rotate()
      process.stdout.write(
        `已轮换本地桥接令牌（generation ${state.generation}）。已有连接将被断开，代理下次启动自动读取新令牌。\n`,
      )
      return
    }
    case 'enable': {
      const state = await store.setEnabled(true)
      process.stdout.write(
        `已启用本地桥接（generation ${state.generation}，endpoint ${state.endpoint || '等待宿主发布'}）。\n`,
      )
      return
    }
    case 'disable': {
      const state = await store.setEnabled(false)
      process.stdout.write(`已停用本地桥接（generation ${state.generation}）。宿主将关闭监听器与现有连接。\n`)
      return
    }
    case 'status': {
      const state = await store.readState()
      process.stdout.write(
        `${JSON.stringify(
          {
            stateDir: store.stateDir,
            enabled: state.enabled,
            generation: state.generation,
            endpoint: state.endpoint.length > 0 ? state.endpoint : null,
            pid: state.pid,
          },
          null,
          2,
        )}\n`,
      )
      return
    }
    case 'proxy':
      await runProxy(store)
      return
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`dsh-acp-server: ${errorMessage(error)}\n`)
  process.exitCode = 1
})
