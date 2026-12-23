import { ControlError } from './errors'

/**
 * The commands for the control socket of the Natsume extension: `natsume.sock`.
 *
 * One JSON object per line, and one answer line: `{"v":1,"ok":true}` or
 * `{"v":1,"ok":false,"reason":"..."}`. The shapes are the ones of `controlCommandSchema` in
 * `extension/shared/messages.ts`; a test checks every command here against that schema.
 * There is no command that asks for a state, so a size is always an absolute scale.
 */

export const PROTOCOL_VERSION = 1
/** The longest line that the socket takes, in bytes. A longer line is dropped by the extension. */
export const MAX_LINE_BYTES = 16 * 1024
/** The longest text of a `say` command, in characters. */
export const MAX_SAY_CHARS = 2000
export const SOCKET_FOLDER = 'natsume'
export const SOCKET_FILE = 'natsume.sock'

export type ControlCommand
  = | { v: 1, type: 'show' }
    | { v: 1, type: 'hide' }
    | { v: 1, type: 'home' }
    | { v: 1, type: 'size', scale: number }
    | { v: 1, type: 'say', text: string }
    | { v: 1, type: 'quiet', on: boolean }

export const showCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'show' })
export const hideCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'hide' })
export const homeCommand = (): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'home' })
export const quietCommand = (on: boolean): ControlCommand => ({ v: PROTOCOL_VERSION, type: 'quiet', on })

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

/** The steps of "bigger" and "smaller". The window has no query for the current scale. */
export const SIZE_STEPS: readonly number[] = Object.freeze([0.6, 0.8, 1, 1.25, 1.5, 2])
export const DEFAULT_SCALE = 1

/** The next step above or below the current scale. It is undefined at the end of the list. */
export function nextScale(current: number, direction: 'bigger' | 'smaller'): number | undefined {
  if (direction === 'bigger')
    return SIZE_STEPS.find(step => step > current + 1e-9)
  return [...SIZE_STEPS].reverse().find(step => step < current - 1e-9)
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

export async function sendControl(command: ControlCommand, transport: ControlTransport): Promise<void> {
  const reply = await transport(encodeLine(command))
  checkReply(reply)
}
