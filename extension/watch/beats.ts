/**
 * The beat of the sound that the Mac plays. `natsume-beats` gives the loudness of each short piece of it (see
 * `beats.swift`); here the pieces become a tempo and the time of a beat, and here it is decided when the
 * program runs at all. It runs only while the main layer asks for it, and it ends after a few seconds of
 * silence, so that the mark of a recording does not stay.
 *
 * Without a permission, or without a beat that is clear enough, nothing is told, and she moves at the easy
 * speed of her own.
 */
import type { BeatEstimate, BeatPermission } from '../shared/desk'
import type { Scheduler } from './say'

/** The loudness below which a piece is silence. */
export const SILENCE = 0.001
/** After this long with no sound the program ends: silence, and also nothing at all. */
export const SILENT_MS = 4000
/** The first sound comes after the start of the program and of the stream. */
export const START_MS = 2000
/** It looks again this soon, then twice as late each time, up to the longest wait. */
export const RETRY_SECONDS = 10
export const RETRY_MAX_SECONDS = 60
/** A program that fails is started again this often, until it is asked anew. */
export const MAX_FAILURES = 3
/** The tempo is looked for in this much of the past. */
export const WINDOW_MS = 8000
export const MIN_MS = 4000
export const ESTIMATE_EVERY_MS = 1000
/** How clear the repeat has to be, from 0 to 1. */
export const MIN_CONFIDENCE = 0.2
/** A sound whose loudness never rises more than this has no beat, however regular it is. */
const MIN_RISE = 0.05
/** Beats closer than this are too many to move to: she takes every second one. */
export const DOUBLE_BELOW_MS = 480
const MIN_PERIOD_MS = 333
const MAX_PERIOD_MS = 1000
/** The tempo that is most likely, about 115 beats in a minute. */
const USUAL_PERIOD_MS = 520

export type BeatLine
  = | { kind: 'permission', granted: boolean }
    | { kind: 'sound', t: number, hop: number, low: number[], full: number[] }
    | { kind: 'failed' }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const loudness = (value: unknown): value is number[] => Array.isArray(value) && value.length <= 64 && value.every(finite)

/** `undefined` for a line that is not one of these. */
export function parseBeatLine(line: string): BeatLine | undefined {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(line) as Record<string, unknown>
  }
  catch {
    return undefined
  }
  if (value?.kind === 'permission' && typeof value.granted === 'boolean')
    return { kind: 'permission', granted: value.granted }
  if (value?.kind === 'failed')
    return { kind: 'failed' }
  if (value?.kind !== 'sound')
    return undefined
  const { t, hop, low, full } = value
  if (finite(t) && finite(hop) && hop > 5 && hop < 100 && loudness(low) && loudness(full) && low.length === full.length)
    return { kind: 'sound', t, hop, low, full }
  return undefined
}

/** What the tracker found. `at` is the time of a strong beat, in milliseconds since 1970. */
export interface Tracked {
  at: number
  period: number
  accent: number
  size: number
}

const mean = (list: readonly number[]): number => list.length === 0 ? 0 : list.reduce((sum, value) => sum + value, 0) / list.length
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
const compress = (value: number): number => Math.log1p(100 * value)

/** Finds the tempo in the rise of the loudness, by how well it repeats. */
export class BeatTracker {
  private onsets: number[] = []
  private recent: number[] = []
  private lastLow = 0
  private lastFull = 0
  /** The loudness of the last half minute or so. */
  private usual: number | undefined
  private hop = 0
  /** The time of the newest piece. */
  private newest = 0
  private sinceEstimate = 0
  private period: number | undefined
  private candidate: number | undefined

  reset(): void {
    this.onsets = []
    this.recent = []
    this.lastLow = 0
    this.lastFull = 0
    this.usual = undefined
    this.sinceEstimate = 0
    this.period = undefined
    this.candidate = undefined
  }

  /** `'none'`: enough was heard and it has no clear beat. `undefined`: there is nothing new to say. */
  push(t: number, hop: number, low: readonly number[], full: readonly number[]): Tracked | 'none' | undefined {
    this.hop = hop
    const keep = Math.round(WINDOW_MS / hop)
    for (let i = 0; i < low.length; i++) {
      const a = compress(low[i]!)
      const b = compress(full[i]!)
      this.onsets.push(Math.max(0, a - this.lastLow) + 0.5 * Math.max(0, b - this.lastFull))
      this.lastLow = a
      this.lastFull = b
      this.recent.push(full[i]!)
      this.usual = this.usual === undefined ? full[i]! : this.usual + (full[i]! - this.usual) * (hop / 30_000)
    }
    this.onsets.splice(0, Math.max(0, this.onsets.length - keep))
    this.recent.splice(0, Math.max(0, this.recent.length - Math.round(2000 / hop)))
    this.newest = t + (low.length - 1) * hop
    this.sinceEstimate += low.length * hop
    if (this.sinceEstimate < ESTIMATE_EVERY_MS || this.onsets.length * hop < MIN_MS)
      return undefined
    this.sinceEstimate = 0
    return this.estimate() ?? 'none'
  }

  private estimate(): Tracked | undefined {
    const n = this.onsets.length
    if (Math.max(...this.onsets) < MIN_RISE)
      return undefined
    const soft = this.onsets.map((value, i) => 0.25 * (this.onsets[i - 1] ?? 0) + 0.5 * value + 0.25 * (this.onsets[i + 1] ?? 0))
    const centre = mean(soft)
    const x = soft.map(value => value - centre)
    const power = x.reduce((sum, value) => sum + value * value, 0) / n
    if (power <= 1e-9)
      return undefined
    const repeat = (lag: number): number => {
      let sum = 0
      for (let i = lag; i < n; i++)
        sum += x[i]! * x[i - lag]!
      return sum / (n - lag) / power
    }
    const min = Math.floor(MIN_PERIOD_MS / this.hop)
    const max = Math.ceil(MAX_PERIOD_MS / this.hop)
    let best = 0
    let bestScore = 0
    for (let lag = min; lag <= max; lag++) {
      const score = repeat(lag) * Math.exp(-0.5 * (Math.log2(lag * this.hop / USUAL_PERIOD_MS) / 0.9) ** 2)
      if (score > bestScore) {
        best = lag
        bestScore = score
      }
    }
    const peak = best === 0 ? 0 : repeat(best)
    if (peak < MIN_CONFIDENCE)
      return undefined
    // The true repeat is between two pieces.
    const before = repeat(best - 1)
    const after = repeat(best + 1)
    const curve = before - 2 * peak + after
    const found = (best + (curve < 0 ? clamp(0.5 * (before - after) / curve, -0.5, 0.5) : 0)) * this.hop
    const period = this.settle(found)

    const lag = period / this.hop
    /** The rise at every `step`th beat, from the one `from` pieces back. */
    const beats = (from: number, step: number): number[] => {
      const list: number[] = []
      for (let k = 0; ; k += step) {
        const i = n - 1 - from - Math.round(k * lag)
        if (i < 0)
          return list
        list.push(soft[i]!)
      }
    }
    let phase = 0
    let phaseScore = -1
    for (let offset = 0; offset < Math.round(lag); offset++) {
      const score = mean(beats(offset, 1))
      if (score > phaseScore) {
        phase = offset
        phaseScore = score
      }
    }
    // She moves on every beat, or on every second one when they are close.
    const every = period < DOUBLE_BELOW_MS ? 2 : 1
    const moves = period * every
    // Of two beats of her movement, the stronger one.
    const even = mean(beats(phase, every * 2))
    const odd = mean(beats(phase + Math.round(lag * every), every * 2))
    const strong = odd > even ? phase + Math.round(lag * every) : phase
    const accent = even + odd > 0 ? clamp(Math.abs(even - odd) / (even + odd), 0, 0.35) : 0
    const size = this.usual && this.usual > 0 ? clamp(mean(this.recent) / this.usual, 0.7, 1.4) : 1
    return { at: this.newest - strong * this.hop, period: moves, accent, size }
  }

  /** A tempo that is near the last one moves it a little; another one has to come twice. */
  private settle(found: number): number {
    const near = (a: number, b: number): boolean => Math.abs(a - b) / b < 0.06
    if (this.period === undefined) {
      this.period = found
    }
    else if (near(found, this.period)) {
      this.period = 0.7 * this.period + 0.3 * found
      this.candidate = undefined
    }
    else if (this.candidate !== undefined && near(found, this.candidate)) {
      this.period = found
      this.candidate = undefined
    }
    else {
      this.candidate = found
    }
    return this.period
  }
}

export interface BeatState {
  listening: boolean
  permission: BeatPermission
  failed: boolean
}

export interface BeatsDeps {
  /** In seconds, as the watchers have it. */
  time: Scheduler
  /** Runs `natsume-beats --listen`. The answer ends it. */
  listen: (onLine: (line: string) => void, ended: () => void) => () => void
  /** Runs `natsume-beats --check`. `undefined` when it cannot say. */
  check: () => Promise<string | undefined>
  beat: (estimate: BeatEstimate | undefined) => void
  state: (state: BeatState) => void
}

export function createBeats(deps: BeatsDeps) {
  const tracker = new BeatTracker()
  let wanted = false
  let kill: (() => void) | undefined
  let cancelRetry: (() => void) | undefined
  let retrySeconds = RETRY_SECONDS
  let failures = 0
  let permission: BeatPermission = 'unknown'
  let failed = false
  let cancelQuiet: (() => void) | undefined
  /** She speaks until this time, and what is heard then is not the song. */
  let heldUntil = 0
  let told = false
  let last = ''

  const report = (): void => {
    const state: BeatState = { listening: kill !== undefined && permission === 'granted', permission, failed }
    const key = JSON.stringify(state)
    if (key === last)
      return
    last = key
    deps.state(state)
  }

  const forget = (): void => {
    tracker.reset()
    if (!told)
      return
    told = false
    deps.beat(undefined)
  }

  const halt = (): void => {
    cancelQuiet?.()
    cancelQuiet = undefined
    const running = kill
    kill = undefined
    running?.()
    forget()
  }

  const retry = (seconds: number): void => {
    cancelRetry?.()
    cancelRetry = deps.time.after(seconds, () => {
      cancelRetry = undefined
      start()
    })
  }

  /** Ends the program when no sound comes for this long, and looks again later. */
  const awaitSound = (ms: number): void => {
    cancelQuiet?.()
    cancelQuiet = deps.time.after(ms / 1000, () => {
      cancelQuiet = undefined
      halt()
      report()
      retry(retrySeconds)
      retrySeconds = Math.min(RETRY_MAX_SECONDS, retrySeconds * 2)
    })
  }

  function heard(line: BeatLine): void {
    if (line.kind === 'permission') {
      permission = line.granted ? 'granted' : 'missing'
      if (!line.granted)
        halt()
      report()
      return
    }
    if (line.kind === 'failed') {
      broke()
      return
    }
    if (deps.time.now() * 1000 < heldUntil) {
      awaitSound(SILENT_MS)
      return
    }
    if (line.full.some(value => value >= SILENCE)) {
      awaitSound(SILENT_MS)
      retrySeconds = RETRY_SECONDS
      failures = 0
    }
    const found = tracker.push(line.t, line.hop, line.low, line.full)
    if (found === undefined)
      return
    if (found === 'none') {
      if (told) {
        told = false
        deps.beat(undefined)
      }
      return
    }
    told = true
    // As a time from now, so that the other processes need no clock of their own for it. A beat of the past
    // is carried on to the next one.
    let soon = found.at - deps.time.now() * 1000
    if (soon < 0)
      soon += Math.ceil(-soon / (found.period * 2)) * found.period * 2
    deps.beat({
      in: Math.round(soon),
      period: Math.round(clamp(found.period, 250, 2000)),
      accent: Math.round(found.accent * 100) / 100,
      size: Math.round(found.size * 100) / 100,
    })
  }

  function broke(): void {
    halt()
    failed = true
    failures += 1
    report()
    if (wanted && failures < MAX_FAILURES)
      retry(RETRY_SECONDS)
  }

  function start(): void {
    if (!wanted || kill !== undefined)
      return
    // A line or an end of a program that was ended is not heard.
    let current = true
    const end = deps.listen(
      (text) => {
        const line = current ? parseBeatLine(text) : undefined
        if (line)
          heard(line)
      },
      () => {
        if (!current)
          return
        // It ended by itself: without the permission it has said so, and else it failed.
        current = false
        if (permission === 'missing') {
          kill = undefined
          report()
          return
        }
        broke()
      },
    )
    kill = () => {
      current = false
      end()
    }
    failed = false
    awaitSound(START_MS + SILENT_MS)
    report()
  }

  return {
    /** The main layer asks for the beat, or not. */
    want(on: boolean): void {
      if (on === wanted)
        return
      wanted = on
      cancelRetry?.()
      cancelRetry = undefined
      retrySeconds = RETRY_SECONDS
      failures = 0
      if (on) {
        start()
        return
      }
      halt()
      report()
    },
    /** She speaks for this long. 0: she stopped. */
    hold(ms: number): void {
      heldUntil = ms > 0 ? deps.time.now() * 1000 + ms : 0
    },
    /** Whether the permission is there, without asking for it. */
    async check(): Promise<void> {
      const line = parseBeatLine((await deps.check().catch(() => undefined))?.trim() ?? '')
      if (line?.kind === 'permission') {
        permission = line.granted ? 'granted' : 'missing'
        report()
      }
    },
    /** Says the state again, for a new listener. */
    sync(): void {
      last = ''
      report()
    },
    stop(): void {
      wanted = false
      cancelRetry?.()
      cancelRetry = undefined
      halt()
    },
  }
}

export type Beats = ReturnType<typeof createBeats>
