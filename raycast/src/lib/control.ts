import { ControlError } from './errors'

/**
 * The commands for the control socket of the Natsume extension: `natsume.sock`.
 *
 * One JSON object per line, and one answer line: `{"v":1,"ok":true}` or
 * `{"v":1,"ok":false,"reason":"..."}`. The shapes are the ones of `controlCommandSchema` in
 * `extension/shared/messages.ts`; a test checks every command here against that schema.
 * A size is always an absolute scale. The questions are `airi-state`, whether the official chat can answer
 * now, and `size-state`, her size of now.
 */

export const PROTOCOL_VERSION = 1
/** The longest line that the socket takes, in bytes. A longer line is dropped by the extension. */
export const MAX_LINE_BYTES = 16 * 1024
/** The longest text of a `say` command, in characters. */
export const MAX_SAY_CHARS = 2000
export const SOCKET_FOLDER = 'natsume'
export const SOCKET_FILE = 'natsume.sock'
/** Open only while she is stopped by herself. It takes `show` and nothing else. */
export const WAKE_SOCKET_FILE = 'natsume-wake.sock'

export type ControlCommand
  = | { v: 1, type: 'show' }
    | { v: 1, type: 'hide' }
    | { v: 1, type: 'home' }
    | { v: 1, type: 'size', scale: number }
    | { v: 1, type: 'say', text: string }
    | { v: 1, type: 'quiet', on: boolean }
    | { v: 1, type: 'airi-state' }
    | { v: 1, type: 'size-state' }
    | { v: 1, type: 'open-chat' }
    | { v: 1, type: 'open-settings' }
    | { v: 1, type: 'used', name: RaycastCommand }

/** The names by which a command tells of its use: `RAYCAST_COMMANDS` of the extension. */
export type RaycastCommand = 'show' | 'hide' | 'bigger' | 'smaller' | 'home' | 'say' | 'quiet' | 'unquiet' | 'shortcut' | 'settings' | 'progress' | 'leaving'

export const showCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'show' })
export const hideCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'hide' })
export const homeCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'home' })
export const quietCommand = (on: boolean): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'quiet', on })

export const airiStateCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'airi-state' })
export const sizeStateCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'size-state' })
export const openChatCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'open-chat' })
export const openSettingsCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'open-settings' })

export const usedCommand = (name: RaycastCommand): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'used', name })

/** The command of Raycast that sends this line. `undefined`: the line does not say which, or it is none. */
export function raycastCommandOf(command: ControlCommand): RaycastCommand | undefined {
  switch (command.type) {
    case 'show':
    case 'hide':
    case 'home':
    case 'say':
      return command.type
    case 'quiet':
      return command.on ? 'quiet' : 'unquiet'
    case 'open-settings':
      return 'settings'
    default:
      return undefined
  }
}

export function sizeCommand(scale: number): ControlCommand {
  if (!Number.isFinite(scale) || scale < 0.1 || scale > 4)
    throw new ControlError('bad-input', 'scale out of range')
  return { v: PROTOCOL_VERSION, type: 'size', scale }
}

/** The bubble shows the text. It does not go to a model. */
export function sayCommand(text: string): ControlCommand {
  if (text.trim() === '')
    throw new ControlError('bad-input', 'empty text')
  if (text.length > MAX_SAY_CHARS)
    throw new ControlError('bad-input', 'text too long')
  return { v: PROTOCOL_VERSION, type: 'say', text }
}

/** The steps of "bigger" and "smaller". */
export const SIZE_STEPS: readonly number[] = Object.freeze([0.6, 0.8, 1, 1.25, 1.5, 2])
export const DEFAULT_SCALE = 1

/**
 * The next step above or below the current scale. It is undefined at the end of the list, and at `max`, the
 * largest that her display has room for: a step above that is `max` itself.
 */
export function nextScale(current: number, direction: 'bigger' | 'smaller', max = Number.POSITIVE_INFINITY): number | undefined {
  if (direction === 'bigger') {
    const step = current < max - 1e-9 ? SIZE_STEPS.find(step => step > current + 1e-9) : undefined
    return step === undefined ? undefined : Math.min(step, max)
  }
  return [...SIZE_STEPS].reverse().find(step => step < current - 1e-9)
}

/**
 * Her size of now: a scroll and another display change it too. `max` is the largest that her display has room
 * for. With an older extension, or no answer, the size is the last one that Raycast sent, else the size that
 * she starts with, and no `max` is known.
 */
export async function currentSize(transport: ControlTransport, lastSent: string | undefined): Promise<{ scale: number, max?: number }> {
  const known = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  try {
    const reply = await transport(encodeLine(sizeStateCommand()))
    checkReply(reply)
    const { scale, max } = JSON.parse(reply) as { scale?: unknown, max?: unknown }
    if (known(scale))
      return known(max) ? { scale, max } : { scale }
  }
  catch {}
  const stored = Number(lastSent)
  return { scale: known(stored) ? stored : DEFAULT_SCALE }
}

/** The line to write on the socket, with its line end. */
export function encodeLine(command: ControlCommand): string {
  const line = `${JSON.stringify(command)}\n`
  if (new TextEncoder().encode(line).byteLength > MAX_LINE_BYTES)
    throw new ControlError('too-large')
  return line
}

/** The `reason` of a `say` that did nothing because she is hidden or quiet. */
export function silentReason(error: unknown): 'hidden' | 'quiet' | undefined {
  if (!(error instanceof ControlError) || error.code !== 'rejected')
    return undefined
  return error.message === 'hidden' || error.message === 'quiet' ? error.message : undefined
}

/** Reads the answer line of the extension. */
export function checkReply(line: string): void {
  let value: unknown
  try {
    value = JSON.parse(line)
  }
  catch {
    throw new ControlError('bad-reply')
  }
  if (typeof value !== 'object' || value === null || !('ok' in value))
    throw new ControlError('bad-reply')
  if (value.ok === true)
    return
  const reason = 'reason' in value && typeof value.reason === 'string' ? value.reason.slice(0, 40) : 'unknown'
  throw new ControlError('rejected', reason)
}

/** Writes one line and gives back the answer line. The real one is in `control-net.ts`. */
export type ControlTransport = (line: string) => Promise<string>

/**
 * When nothing answers on the control socket, the line goes to the wake socket. When that is not there
 * either, the first error stands.
 */
export function withWake(control: ControlTransport, wake: ControlTransport): ControlTransport {
  return async (line) => {
    try {
      return await control(line)
    }
    catch (error) {
      if (!(error instanceof ControlError) || error.code !== 'not-running')
        throw error
      return await wake(line).catch(() => {
        throw error
      })
    }
  }
}

/** It gives back the answer line of a command that was taken. */
export async function sendControl(command: ControlCommand, transport: ControlTransport): Promise<string> {
  const reply = await transport(encodeLine(command))
  checkReply(reply)
  return reply
}

/** What hides her still, in the ok answer of a `show`. */
export function showBlocked(reply: string): 'dnd' | 'meeting' | undefined {
  try {
    const { blocked } = JSON.parse(reply) as { blocked?: unknown }
    return blocked === 'dnd' || blocked === 'meeting' ? blocked : undefined
  }
  catch {
    return undefined
  }
}

/** The words that `airi-state` answers. The same list as `AIRI_CHAT_STATES` of the extension. */
export const AIRI_STATES = ['idle', 'answering', 'no-model', 'no-session', 'unknown'] as const
export type AiriState = typeof AIRI_STATES[number]

/**
 * Asks whether the official chat can answer now. It never fails: without the extension, with an older one,
 * or with an answer that cannot be read, the state is `unknown`, and the caller waits as it did before.
 */
export async function queryAiriState(transport: ControlTransport): Promise<AiriState> {
  try {
    const reply = await transport(encodeLine(airiStateCommand()))
    checkReply(reply)
    const { state } = JSON.parse(reply) as { state?: unknown }
    return AIRI_STATES.find(word => word === state) ?? 'unknown'
  }
  catch {
    return 'unknown'
  }
}
