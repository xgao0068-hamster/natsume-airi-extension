/**
 * The small interfaces that the main layer needs from its surroundings.
 *
 * Every module in this folder takes these as arguments. Only `electron-adapter.ts`
 * and `index.ts` touch `electron`. So the rest runs in plain Node, and the tests
 * run without Electron.
 */

export type TimerHandle = unknown

export interface Clock {
  /** A monotonic time in milliseconds. */
  now: () => number
  setTimeout: (callback: () => void, delayMs: number) => TimerHandle
  clearTimeout: (handle: TimerHandle) => void
}

export const systemClock: Clock = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export interface Logger {
  info: (line: string, childEvent?: string) => void
  warn: (line: string) => void
}

export type LogValue = string | number | boolean

/**
 * Builds one log line from an event name and short fields.
 *
 * The caller passes only counts, sizes, enum names, and error class names. Never pass
 * the text of a chat, a window title, or a token: the log is a file that people read.
 */
export function logLine(event: string, fields: Record<string, LogValue> = {}): string {
  const parts = Object.entries(fields).map(([key, value]) => `${key}=${typeof value === 'number' ? Math.round(value * 100) / 100 : String(value)}`)
  return ['[natsume]', event, ...parts].join(' ')
}

/** The name of an error and nothing else. The message of an error can hold the text that failed to parse. */
export function errorName(error: unknown): string {
  if (error instanceof Error)
    return error.name
  return typeof error
}

/** Returns the `code` of a system error, such as `ENOENT`, or `unknown`. */
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string')
    return error.code
  return 'unknown'
}

export interface Point {
  x: number
  y: number
}

export interface Rect extends Point {
  width: number
  height: number
}
