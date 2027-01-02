import type { Server, Socket } from 'node:net'

import type { AiriChatState, AskEvent, ControlCommand, ControlEvent, DeskEvent, FallEntry, ListenEvent, SettingsEvent, ShowBlocked, StageStats, VoiceEvent } from '../shared'
import type { Guard } from './guard'
import type { RoamingStatus } from './life/roaming'
import type { LineEvent } from './line-buffer'
import type { Logger } from './ports'
import { chmod, mkdir, stat, unlink } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { dirname } from 'node:path'

import { ASK_PROTOCOL, controlChannel, FACING_REFUSALS, LIMITS, SILENT_REASONS } from '../shared'
import { LineBuffer } from './line-buffer'
import { errorCode, errorName, logLine } from './ports'

export interface ControlSocketOptions {
  /** The socket file. Its folder is made when it is missing. */
  path: string
  logger: Logger
  guard: Guard
  /**
   * Takes one question of `ask`. `tell` gets its events, also before this returns. The function that comes back is
   * called when the connection closes before `done` or `failed`. Nothing comes back when too many wait already.
   */
  onAsk?: (question: { text: string, opened?: boolean }, tell: (event: AskEvent) => void) => (() => void) | undefined
  /**
   * Called for each command that passed the whitelist, except `subscribe` and `ask`. When it returns `false`, the answer
   * is not ok. When it returns one of `SILENT_REASONS` or `FACING_REFUSALS`, the answer is not ok with that reason.
   * `{ blocked }` of a `show` makes an ok answer that has it.
   */
  onCommand: (command: ControlCommand) => unknown
  /** Answers `airi-state`. Without it the answer is `unknown`. */
  readAiriState?: () => Promise<AiriChatState>
  /** Answers `size-state`. */
  readScale?: () => number | undefined
  /** The largest size that her display has room for. */
  readMaxScale?: () => number | undefined
  /** Answers `falls`. Without it the list is empty. */
  readFalls?: () => readonly FallEntry[]
  /** Read-only snapshot shared by both queries. */
  readMoved?: () => readonly string[]
  /** Only the original Hammerspoon request confirms the handoff. */
  onMoved?: (items: readonly string[]) => void
  /** Answers `stage-process`: the process id of her page, when she has one. */
  readStageProcess?: () => number | undefined
  /** Goes with the answer of `stage-process`: her background processes, by id and name. */
  readProcesses?: () => readonly { pid: number, name: string }[]
  /** Answers `stage-stats`, after the time that the stage counts for. `undefined` when it cannot. */
  readStageStats?: () => Promise<StageStats | undefined>
  /** Answers `snapshot`: her window as PNG. `undefined` when it cannot be seen now. */
  readSnapshot?: () => Promise<Uint8Array | undefined>
  /** The places that you put her at, for the question `places`. */
  readPlaces?: () => RoamingStatus
  /** Answers `beats`: whether the beat of the sound is listened to, and whether it may be. */
  readBeats?: () => Record<string, unknown>
  /** The subscriber is gone and no other one took its place. */
  onSubscriberGone?: () => void
  /** A connection subscribed. */
  onSubscribed?: () => void
  /**
   * Connections at the same time. One more gets the answer `too-many` and is closed, and its line is not run.
   * The default is `LIMITS.controlConnections`.
   */
  maxConnections?: number
  /** A connection that sends nothing for this time is closed. The default is 60 seconds. */
  idleMs?: number
}

export interface ControlSocket {
  /** Writes the event to the subscriber. It returns `false` when there is none. */
  publish: (event: ControlEvent) => boolean
  /** Writes a voice event to the subscriber, if there is one. */
  publishVoice: (event: VoiceEvent) => void
  /** Writes an event of the watchers to the subscriber, if there is one. `false` when nobody listens. */
  publishDesk: (event: DeskEvent) => boolean
  /** Writes an event of the settings to the subscriber. It returns `false` when there is none. */
  publishSettings: (event: SettingsEvent) => boolean
  /** Writes an event of listening to the subscriber. It returns `false` when there is none. */
  publishListen: (event: ListenEvent) => boolean
  /** Whether there is a subscriber. */
  subscribed: () => boolean
  close: () => Promise<void>
}

export type ControlSocketStart
  = | { ok: true, socket: ControlSocket }
    | { ok: false, reason: 'in-use' | 'listen-failed' | 'bad-permissions' }

/** The permission of the socket file: the owner reads and writes, nobody else does. */
export const SOCKET_MODE = 0o600

/** How long a connection that we ended may stay while it reads the last line. */
const REFUSED_MS = 1000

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
  const maxConnections = options.maxConnections ?? LIMITS.controlConnections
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
  const turnedAway = new Set<Socket>()
  let subscriber: Socket | undefined
  const usable = (socket: Socket): boolean => !socket.destroyed && socket.writable
  function reply(socket: Socket, body: AskEvent | Record<string, string | number | boolean | readonly FallEntry[] | readonly string[] | RoamingStatus['places'] | NonNullable<RoamingStatus['last']> | StageStats | readonly { pid: number, name: string }[]>): void {
    if (usable(socket))
      socket.write(`${JSON.stringify({ v: 1, ...body })}\n`)
  }
  /** The connections that carry a question, and what takes it back. */
  const asking = new Map<Socket, () => void>()
  function takeQuestion(socket: Socket, command: Extract<ControlCommand, { type: 'ask' }>): void {
    if (command.protocol !== ASK_PROTOCOL) {
      reply(socket, { ok: false, reason: 'version', protocol: ASK_PROTOCOL })
      return
    }
    if (asking.has(socket)) {
      reply(socket, { ok: false, reason: 'busy' })
      return
    }
    // A sender that ended its side could not be told anything, so its question is not taken.
    if (!options.onAsk || socket.readableEnded) {
      reply(socket, { ok: false, reason: 'not-ready' })
      return
    }
    asking.set(socket, () => {})
    // A question waits for its turn and for its answer far longer than the time limit of a command.
    socket.setTimeout(0)
    let over = false
    const end = (): void => {
      over = true
      asking.delete(socket)
      socket.setTimeout(REFUSED_MS, () => socket.destroy())
      socket.end()
    }
    const cancel = options.onAsk({ text: command.text, opened: command.opened }, (event) => {
      if (over)
        return
      reply(socket, event)
      if (event.ask === 'done' || event.ask === 'failed')
        end()
    })
    if (!cancel) {
      reply(socket, { ok: false, reason: 'busy' })
      end()
    }
    else if (!over) {
      asking.set(socket, cancel)
    }
  }
  function publish(event: ControlEvent): boolean {
    if (!subscriber || !usable(subscriber))
      return false
    reply(subscriber, { event })
    return true
  }
  function publishVoice(event: VoiceEvent): void {
    if (subscriber && usable(subscriber))
      reply(subscriber, { ...event })
  }
  function publishDesk(event: DeskEvent): boolean {
    if (!subscriber || !usable(subscriber))
      return false
    reply(subscriber, { ...event })
    return true
  }
  const subscribed = (): boolean => subscriber !== undefined && usable(subscriber)
  function publishSettings(event: SettingsEvent): boolean {
    if (!subscriber || !usable(subscriber))
      return false
    reply(subscriber, { ...event })
    return true
  }

  function publishListen(event: ListenEvent): boolean {
    if (!subscriber || !usable(subscriber))
      return false
    reply(subscriber, { ...event })
    return true
  }

  const server = createServer(guard('control-connection', (socket: Socket) => {
    if (connections.size >= maxConnections) {
      // The answer tells the sender that its line was not run, so it can send it again. Only the write side
      // ends here: a sender that has not written yet must not meet a closed socket and lose the answer.
      // No more of them than of the others: past that, the connection is closed without an answer.
      if (turnedAway.size >= maxConnections) {
        socket.destroy()
      }
      else {
        turnedAway.add(socket)
        socket.on('error', () => {})
        socket.on('close', () => turnedAway.delete(socket))
        socket.setTimeout(REFUSED_MS, () => socket.destroy())
        socket.resume()
        socket.end(`${JSON.stringify({ v: 1, ok: false, reason: 'too-many' })}\n`)
      }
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
        if (parsed.value.type === 'subscribe') {
          // The older one goes, so one event never makes two bubbles. A subscriber has no idle time limit.
          if (subscriber !== socket)
            subscriber?.destroy()
          subscriber = socket
          socket.setTimeout(0)
          logger.info(logLine('control-subscribed'))
          reply(socket, { ok: true })
          options.onSubscribed?.()
          continue
        }
        if (parsed.value.type === 'ask') {
          takeQuestion(socket, parsed.value)
          continue
        }
        if (parsed.value.type === 'airi-state') {
          // No log line: the sender asks every few seconds while it waits.
          void Promise.resolve(options.readAiriState?.() ?? 'unknown')
            .catch(() => 'unknown')
            .then(state => reply(socket, { ok: true, state }))
          continue
        }
        if (parsed.value.type === 'size-state') {
          const scale = options.readScale?.()
          const max = options.readMaxScale?.()
          reply(socket, scale === undefined ? { ok: false, reason: 'not-ready' } : { ok: true, scale, ...(max === undefined ? {} : { max }) })
          continue
        }
        if (parsed.value.type === 'falls') {
          reply(socket, { ok: true, falls: options.readFalls?.() ?? [] })
          continue
        }
        if (parsed.value.type === 'places') {
          reply(socket, { ok: true, ...(options.readPlaces?.() ?? { places: [], stay: false }) })
          continue
        }
        if (parsed.value.type === 'beats') {
          reply(socket, { ok: true, ...(options.readBeats?.() ?? { listening: false, permission: 'unknown', failed: false }) })
          continue
        }
        if (parsed.value.type === 'stage-process') {
          const pid = options.readStageProcess?.()
          const processes = options.readProcesses?.()
          const body: Parameters<typeof reply>[1] = pid === undefined ? { ok: false, reason: 'not-ready' } : { ok: true, pid }
          if (processes)
            body.processes = processes
          reply(socket, body)
          continue
        }
        if (parsed.value.type === 'stage-stats') {
          void Promise.resolve(options.readStageStats?.())
            .catch(() => undefined)
            .then(stats => reply(socket, stats ? { ok: true, stats } : { ok: false, reason: 'not-ready' }))
          continue
        }
        if (parsed.value.type === 'snapshot') {
          void Promise.resolve(options.readSnapshot?.())
            .catch(() => undefined)
            .then(png => reply(socket, png ? { ok: true, png: Buffer.from(png).toString('base64') } : { ok: false, reason: 'not-ready' }))
          continue
        }
        if (parsed.value.type === 'moved' || parsed.value.type === 'moved-status') {
          const moved = options.readMoved?.() ?? []
          if (parsed.value.type === 'moved')
            options.onMoved?.(moved)
          reply(socket, { ok: true, moved })
          continue
        }
        const done = options.onCommand(parsed.value)
        const refused = [...SILENT_REASONS, ...FACING_REFUSALS].find(reason => reason === done)
        const blocked = typeof done === 'object' && done !== null && 'blocked' in done ? (done as ShowBlocked).blocked : undefined
        reply(socket, refused ? { ok: false, reason: refused } : done === false ? { ok: false, reason: 'not-ready' } : { ok: true, ...(blocked ? { blocked } : {}) })
      }
    })

    socket.on('data', chunk => consume(lines.push(chunk)))
    socket.on('end', () => consume(lines.end()))
    socket.on('error', error => logger.warn(logLine('control-connection-error', { code: errorCode(error), error: errorName(error) })))
    socket.on('close', () => {
      connections.delete(socket)
      const cancel = asking.get(socket)
      asking.delete(socket)
      cancel?.()
      if (subscriber === socket) {
        subscriber = undefined
        options.onSubscriberGone?.()
      }
    })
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
    await closeServer(server, [...connections, ...turnedAway], path)
    return { ok: false, reason: 'bad-permissions' }
  }

  logger.info(logLine('control-socket-listening'))
  return { ok: true, socket: { publish, publishVoice, publishDesk, publishSettings, publishListen, subscribed, close: () => closeServer(server, [...connections, ...turnedAway], path) } }
}

async function closeServer(server: Server, connections: readonly Socket[], path: string): Promise<void> {
  for (const socket of connections)
    socket.destroy()
  await new Promise<void>(resolve => server.close(() => resolve()))
  // `server.close` removes the file on most systems. Remove it again when it stayed.
  await unlink(path).catch(() => {})
}
