/**
 * What the watch process reads from the system: the battery, which application came to the front, the facts of
 * `natsume-sense`, and the file of do-not-disturb.
 */
import type { WatchContext } from './context'
import type { FailEntry } from './observers/notice'
import type { Scheduler } from './say'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

/** The files of `dir` that Hammerspoon reads and writes too. A write takes the place of the file at once. */
export function fileCache(dir: string): WatchContext['cache'] {
  return {
    read(name) {
      try {
        return readFileSync(join(dir, name), 'utf8')
      }
      catch {
        return undefined
      }
    },
    write(name, text) {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, `${name}.tmp`), text)
        renameSync(join(dir, `${name}.tmp`), join(dir, name))
      }
      catch {
        // The disk is full, or the folder may not be written. The next write tries again.
      }
    },
  }
}

/** The sources of `natsume-sense`. Each runs in a process of its own. */
export type SenseMode = 'front' | 'meeting' | 'volume' | 'theme' | 'music' | 'audio'

/** One line of `natsume-sense`. */
export type SenseFact
  = | { kind: 'front', bundle?: string, category?: string }
    | { kind: 'meeting', camera: boolean, mic: boolean, app: boolean }
    | { kind: 'volume', volume?: number, muted?: boolean, reset: boolean }
    | { kind: 'theme', dark: boolean }
    /** The music applications that run. */
    | { kind: 'music', apps: string[], followable?: string[] }
    /** The message of Apple Music after each change. */
    | { kind: 'musicNote', playing: boolean }
    /** The processes that put out sound, and those that use the microphone. */
    | { kind: 'audio', output: string[], input: string[] }

const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 200
const texts = (value: unknown): string[] => Array.isArray(value) ? value.filter(text).slice(0, 20) : []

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
      return {
        kind: 'music',
        apps: texts(value.apps),
        ...(Array.isArray(value.followable) && value.followable.length > 0 ? { followable: texts(value.followable) } : {}),
      }
    case 'musicNote':
      return { kind: 'musicNote', playing: value.playing === true }
    case 'audio':
      return { kind: 'audio', output: texts(value.output), input: texts(value.input) }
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

/** A line of `nowplaying.js`. */
export interface NowPlaying {
  playing: boolean
  client?: string
  /** The application that a helper process plays for. */
  parent?: string
  /** The system says that the item is music. */
  music?: boolean
  /** A number for the song. */
  track?: number
}

/** `undefined` for a line that says nothing. */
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
    ...(text(value.parent) ? { parent: value.parent } : {}),
    ...(value.music === true ? { music: true } : {}),
    ...(typeof value.track === 'number' && Number.isFinite(value.track) ? { track: value.track } : {}),
  }
}

/** With a shutdown timeout, request EOF and report close even for a requested stop. */
export function streamLines(executable: string, args: string[], onLine: (line: string) => void, ended: () => void, shutdownMs?: number): () => void {
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = new LineBuffer(4096)
  let done = false
  let fallback: ReturnType<typeof setTimeout> | undefined
  const over = (): void => {
    clearTimeout(fallback)
    if (!done) {
      done = true
      ended()
    }
  }
  // A spawn error is followed by close. A pipe error alone does not prove exit.
  child.on('error', shutdownMs ? () => {} : over)
  child.stdin.on('error', () => {
    if (!shutdownMs)
      child.kill('SIGKILL')
  })
  child.stdout.on('data', (chunk: Buffer) => {
    for (const line of lines.push(chunk)) {
      if (!done && !fallback && line.kind === 'line')
        onLine(line.text)
    }
  })
  child.once('close', over)
  return () => {
    if (done || fallback)
      return
    if (shutdownMs) {
      fallback = setTimeout(() => child.kill('SIGKILL'), shutdownMs)
      child.stdin.end()
      return
    }
    done = true
    child.kill('SIGKILL')
  }
}

/** It prints at least every 30 seconds. After this long without a line it hangs. */
export const SONG_SILENT_SECONDS = 90
/** A script that ended, or hung, is started again after this long. It also ends by itself after ten minutes. */
export const SONG_RESTART_SECONDS = 3

/**
 * Keeps the script of "now playing" while there is a listener, and passes on what each line says. `undefined`:
 * it says nothing. After the function that `start` returns was called, neither of its two callbacks is.
 */
export function createNowPlayingSource(
  time: Scheduler,
  start: (onLine: (line: string) => void, ended: () => void) => () => void,
) {
  let listener: ((now: NowPlaying | undefined) => void) | undefined
  let kill: (() => void) | undefined
  /** The wait for the next line, or for the next start. */
  let cancel: (() => void) | undefined

  const quit = (): void => {
    cancel?.()
    cancel = undefined
    kill?.()
    kill = undefined
  }
  const restart = (): void => {
    quit()
    cancel = time.after(SONG_RESTART_SECONDS, run)
  }
  const listenForSilence = (): void => {
    cancel?.()
    cancel = time.after(SONG_SILENT_SECONDS, () => {
      restart()
      listener?.(undefined)
    })
  }
  function run(): void {
    let said = false
    kill = start(
      (line) => {
        said = true
        listenForSilence()
        listener?.(parseNowPlaying(line))
      },
      () => {
        restart()
        // One that said something ended as it should, and the next one says what is new.
        if (!said)
          listener?.(undefined)
      },
    )
    listenForSilence()
  }

  return (next: typeof listener): void => {
    listener = next
    if (!next)
      quit()
    else if (!cancel)
      run()
  }
}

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

/** `undefined` for a line that `zsh-hook.zsh` does not write into `fail.log`. */
export function parseFail(line: string): FailEntry | undefined {
  try {
    const value = JSON.parse(line) as Record<string, unknown>
    if ((value?.ev !== 'fail' && value?.ev !== 'ok') || !text(value.tty))
      return undefined
    return {
      ev: value.ev,
      tty: value.tty,
      ...(text(value.cmd) ? { cmd: value.cmd } : {}),
      ...(typeof value.code === 'number' && Number.isFinite(value.code) ? { code: value.code } : {}),
      ...(typeof value.t === 'number' && Number.isFinite(value.t) ? { t: value.t } : {}),
    }
  }
  catch {
    return undefined
  }
}
