/**
 * What the watch process reads from the system: the battery, which application came to the front, the facts of
 * `natsume-sense`, and the file of do-not-disturb.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, watch } from 'node:fs'
import { dirname } from 'node:path'
import process from 'node:process'

import { LineBuffer } from '../main/line-buffer'

/** The answer of `pmset -g batt`. A Mac without a battery has none. */
export function parseBattery(text: string): { percent: number, onPower: boolean } | undefined {
  const percent = /InternalBattery[^\n]*?\s(\d{1,3})%/.exec(text)
  if (!percent)
    return undefined
  return { percent: Number(percent[1]), onPower: text.includes('\'AC Power\'') }
}

/** Whether a line of `natsume-windows --apps` says that an application came to the front. Only that is read. */
export function isActivation(line: string): boolean {
  try {
    return (JSON.parse(line) as { kind?: unknown }).kind === 'activated'
  }
  catch {
    return false
  }
}

/** The sources of `natsume-sense`. Each runs in a process of its own. */
export type SenseMode = 'front' | 'meeting' | 'volume' | 'theme' | 'music'

/** One line of `natsume-sense`. */
export type SenseFact
  = | { kind: 'front', bundle?: string, category?: string }
    | { kind: 'meeting', camera: boolean, mic: boolean, app: boolean }
    | { kind: 'volume', volume?: number, muted?: boolean, reset: boolean }
    | { kind: 'theme', dark: boolean }
    /** The music applications that run. */
    | { kind: 'music', apps: string[] }
    /** The message of Apple Music after each change. */
    | { kind: 'musicNote', playing: boolean }

const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 200

/** `undefined` for a line that is not one of the facts. */
export function parseFact(line: string): SenseFact | undefined {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(line) as Record<string, unknown>
  }
  catch {
    return undefined
  }
  switch (value?.kind) {
    case 'front':
      return {
        kind: 'front',
        ...(text(value.bundle) ? { bundle: value.bundle } : {}),
        ...(text(value.category) ? { category: value.category } : {}),
      }
    case 'meeting':
      return { kind: 'meeting', camera: value.camera === true, mic: value.mic === true, app: value.app === true }
    case 'volume':
      return {
        kind: 'volume',
        ...(typeof value.volume === 'number' && value.volume >= 0 && value.volume <= 100 ? { volume: value.volume } : {}),
        ...(typeof value.muted === 'boolean' ? { muted: value.muted } : {}),
        reset: value.reset === true,
      }
    case 'theme':
      return { kind: 'theme', dark: value.dark === true }
    case 'music':
      return { kind: 'music', apps: Array.isArray(value.apps) ? value.apps.filter(text).slice(0, 20) : [] }
    case 'musicNote':
      return { kind: 'musicNote', playing: value.playing === true }
    default:
      return undefined
  }
}

const RETRY_MS = 1000
const MAX_FAILURES = 5

/** Runs a helper and reads its lines. It starts it again when it ends, and calls `gaveUp` when it ends too often. */
function runLines(executable: string, args: string[], onLine: (line: string) => void, gaveUp: () => void): () => void {
  let stopped = false
  let failures = 0
  let kill = (): void => {}
  let retry: ReturnType<typeof setTimeout> | undefined
  const run = (): void => {
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = new LineBuffer(4096)
    child.on('error', () => {})
    child.stdin.on('error', () => child.kill('SIGKILL'))
    kill = () => void child.kill('SIGKILL')
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of lines.push(chunk)) {
        if (line.kind === 'line')
          onLine(line.text)
      }
    })
    child.once('close', () => {
      failures += 1
      if (stopped)
        return
      if (failures < MAX_FAILURES)
        retry = setTimeout(run, RETRY_MS)
      else
        gaveUp()
    })
  }
  run()
  return () => {
    stopped = true
    clearTimeout(retry)
    kill()
  }
}

/** Calls `activated` when another application comes to the front. No name leaves this function. */
export function watchActivation(executable: string, activated: () => void): () => void {
  return runLines(executable, ['--apps', String(process.pid)], (line) => {
    if (isActivation(line))
      activated()
  }, () => {})
}

/** The facts of one source of `natsume-sense`. */
export function watchSense(executable: string, mode: SenseMode, fact: (fact: SenseFact) => void, gaveUp: () => void): () => void {
  return runLines(executable, [`--${mode}`, String(process.pid)], (line) => {
    const parsed = parseFact(line)
    if (parsed && (parsed.kind === mode || (mode === 'music' && parsed.kind === 'musicNote')))
      fact(parsed)
  }, gaveUp)
}

/** What `nowplaying.js` answers, and whether NetEase holds the sound output. */
export interface NowPlaying {
  playing: boolean
  client?: string
  /** The system says that the item is music. */
  music?: boolean
  /** A number for the song. */
  track?: number
  netease?: boolean
}

/** `undefined` for an answer that says nothing. */
export function parseNowPlaying(output: string | undefined): NowPlaying | undefined {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(output ?? '') as Record<string, unknown>
  }
  catch {
    return undefined
  }
  if (typeof value?.playing !== 'boolean')
    return undefined
  return {
    playing: value.playing,
    ...(text(value.client) ? { client: value.client } : {}),
    ...(value.music === true ? { music: true } : {}),
    ...(typeof value.track === 'number' && Number.isFinite(value.track) ? { track: value.track } : {}),
  }
}

/** The answer of `pmset -g assertions`: NetEase has its own line while it plays. */
export const neteasePlays = (output: string | undefined): boolean => output?.includes('NetEase CloudMusic is playing music') === true

/** Whether the text of the file of do-not-disturb says that it is on. No file: off. */
export const focusOn = (content: string | undefined): boolean => content !== undefined && /^\s*on/.test(content)

/**
 * Follows the file that the two shortcuts of do-not-disturb write (`on` or `off`), as `watch/focus.lua` does.
 * It calls `changed` at once, and then after each change.
 */
export function watchFocusFile(file: string, changed: (on: boolean) => void, gaveUp: () => void): () => void {
  let last: boolean | undefined
  const read = (): void => {
    let content: string | undefined
    try {
      content = readFileSync(file, 'utf8')
    }
    catch {
      content = undefined
    }
    const on = focusOn(content)
    if (on !== last) {
      last = on
      changed(on)
    }
  }
  try {
    mkdirSync(dirname(file), { recursive: true })
    const watcher = watch(dirname(file), read)
    watcher.on('error', gaveUp)
    read()
    return () => watcher.close()
  }
  catch {
    gaveUp()
    return () => {}
  }
}
