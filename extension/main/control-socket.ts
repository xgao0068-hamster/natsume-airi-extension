import type { Server, Socket } from 'node:net'

import type { ControlCommand } from '../shared'
import type { Guard } from './guard'
import type { LineEvent } from './line-buffer'
import type { Logger } from './ports'
import { chmod, mkdir, stat, unlink } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { dirname } from 'node:path'

import { controlChannel, LIMITS } from '../shared'
import { LineBuffer } from './line-buffer'
import { errorCode, errorName, logLine } from './ports'

export interface ControlSocketOptions {
  /** The socket file. Its folder is made when it is missing. */
  path: string
  logger: Logger
  guard: Guard
  /** Called for each command that passed the whitelist. When it returns `false`, the answer is not ok. */
  onCommand: (command: ControlCommand) => unknown
  /** Connections at the same time. More are closed at once. The default is 8. */
  maxConnections?: number
  /** A connection that sends nothing for this time is closed. The default is 60 seconds. */
  idleMs?: number
}

export interface ControlSocket {
  close: () => Promise<void>
}

export type ControlSocketStart
  = | { ok: true, socket: ControlSocket }
    | { ok: false, reason: 'in-use' | 'listen-failed' | 'bad-permissions' }

/** The permission of the socket file: the owner reads and writes, nobody else does. */
export const SOCKET_MODE = 0o600

/** Tries to connect to an old socket file. It tells whether another process still listens there. */
function probe(path: string): Promise<'alive' | 'stale' | 'absent' | 'error'> {
  return new Promise((resolve) => {
    const socket = connect(path)
    const timer = setTimeout(() => {
      socket.destroy()
      resolve('error')
    }, 500)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve('alive')
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      socket.destroy()
      const code = errorCode(error)
      resolve(code === 'ENOENT' ? 'absent' : (code === 'ECONNREFUSED' || code === 'ENOTSOCK') ? 'stale' : 'error')
    })
  })
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/**
 * Opens the control socket: one JSON command per line, from a fixed list of commands.
 *
 * - The file mode is 0600. The process never changes its `umask`, which the official app
 *   shares. The mode is set after `listen` and checked.
 * - Only the commands of `controlChannel` pass. Anything else is dropped and logged.
 * - A line over 16 KB is dropped while it arrives, and one line is logged for it.
 * - The log has the type or the reason of a command and the size of a line. It never has
 *   the text of a `say` command.
 * - An old socket file is removed only when no process answers on it. A live one is left alone.
 */
export async function openControlSocket(options: ControlSocketOptions): Promise<ControlSocketStart> {
  const { path, logger, guard } = options
  const maxConnections = options.maxConnections ?? 8
  const idleMs = options.idleMs ?? 60_000

  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  }
  catch (error) {
    logger.warn(logLine('control-socket-failed', { step: 'mkdir', code: errorCode(error) }))
    return { ok: false, reason: 'listen-failed' }
  }

  const existing = await probe(path)
  if (existing === 'alive') {
    logger.warn(logLine('control-socket-in-use'))
    return { ok: false, reason: 'in-use' }
  }
  if (existing === 'stale') {
    try {
      await unlink(path)
    }
    catch (error) {
      logger.warn(logLine('control-socket-failed', { step: 'unlink', code: errorCode(error) }))
      return { ok: false, reason: 'listen-failed' }
    }
  }
  else if (existing === 'error') {
    logger.warn(logLine('control-socket-failed', { step: 'probe' }))
    return { ok: false, reason: 'listen-failed' }
  }

  const connections = new Set<Socket>()
  function reply(socket: Socket, body: Record<string, string | boolean>): void {
    if (!socket.destroyed && socket.writable)
      socket.write(`${JSON.stringify({ v: 1, ...body })}\n`)
  }

  const server = createServer(guard('control-connection', (socket: Socket) => {
    if (connections.size >= maxConnections) {
      socket.destroy()
      logger.warn(logLine('control-connection-refused', { reason: 'too-many' }))
      return
    }
    connections.add(socket)
    socket.setTimeout(idleMs, () => socket.destroy())
    const lines = new LineBuffer(LIMITS.controlLineBytes)

    // One guard for a whole chunk: parse, run the commands, write the replies.
    const consume = guard('control-data', (events: LineEvent[]): void => {
      for (const event of events) {
        if (event.kind === 'overflow') {
          logger.warn(logLine('control-line-dropped', { reason: 'too-large', limitBytes: LIMITS.controlLineBytes }))
          reply(socket, { ok: false, reason: 'too-large' })
          continue
        }
        const parsed = controlChannel.parse(event.text)
        if (!parsed.ok) {
          logger.warn(logLine('control-line-rejected', { reason: parsed.reason, detail: parsed.detail, bytes: Buffer.byteLength(event.text) }))
          reply(socket, { ok: false, reason: parsed.reason })
          continue
        }
        const done = options.onCommand(parsed.value)
        reply(socket, done === false ? { ok: false, reason: 'not-ready' } : { ok: true })
      }
    })

    socket.on('data', chunk => consume(lines.push(chunk)))
    socket.on('end', () => consume(lines.end()))
    socket.on('error', error => logger.warn(logLine('control-connection-error', { code: errorCode(error), error: errorName(error) })))
    socket.on('close', () => connections.delete(socket))
  }))

  try {
    await listen(server, path)
  }
  catch (error) {
    logger.warn(logLine('control-socket-failed', { step: 'listen', code: errorCode(error) }))
    return { ok: false, reason: 'listen-failed' }
  }

  try {
    await chmod(path, SOCKET_MODE)
    const mode = (await stat(path)).mode & 0o777
    if (mode !== SOCKET_MODE)
      throw new Error('mode')
  }
  catch {
    logger.warn(logLine('control-socket-failed', { step: 'chmod' }))
    await closeServer(server, connections, path)
    return { ok: false, reason: 'bad-permissions' }
  }

  logger.info(logLine('control-socket-listening'))
  return { ok: true, socket: { close: () => closeServer(server, connections, path) } }
}

async function closeServer(server: Server, connections: Set<Socket>, path: string): Promise<void> {
  for (const socket of connections)
    socket.destroy()
  await new Promise<void>(resolve => server.close(() => resolve()))
  // `server.close` removes the file on most systems. Remove it again when it stayed.
  await unlink(path).catch(() => {})
}
