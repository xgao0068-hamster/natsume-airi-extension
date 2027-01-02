/**
 * The beat of the sound that the Mac plays. `natsume-beats` gives the loudness of each short piece of it (see
 * `beats.swift`); `beat-tracker.ts` finds the beat in them, and here it is decided when the program runs at
 * all, and what of the beat is told. Short gaps in demand keep the same stream. Silence ends it after a few seconds.
 *
 * Without a permission, or without a beat that is clear enough, nothing is told, and she listens quietly: she
 * moves to no beat of her own.
 */
import type { BeatEstimate, BeatPermission } from '../shared/desk'
import type { Tracked } from './beat-tracker'
import type { Scheduler } from './say'

import { MARKS } from './beat-side'
import { BeatTracker } from './beat-tracker'
import { createSteady } from './browser-beat'
import { MusicDynamics } from './music-dynamics'

const START_DELAY_SECONDS = 1
const STOP_DELAY_SECONDS = 3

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
/** While she speaks the beat is carried on for this long at most: her lines are short. */
export const HOLD_COAST_MS = 12_000
/** The beat that has not changed is told again this often. */
export const RETELL_MS = 1000
/** A device that says it is later than this is not believed. */
const MAX_LATENCY_MS = 3000

export type BeatLine
  = | { kind: 'permission', granted: boolean }
    | { kind: 'sound', t: number, hop: number, full: number[], marks: number[][], latency?: number }
    | { kind: 'failed' }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const loudness = (value: unknown): value is number[] => Array.isArray(value) && value.length <= 64 && value.every(finite)
/** The numbers of each piece that say where something begins (see `beats.swift`). */
const marked = (value: unknown, pieces: number): value is number[][] => Array.isArray(value) && value.length === pieces && value.every(item => loudness(item) && item.length === MARKS)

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
  const { t, hop, full, marks, latency } = value
  if (finite(t) && finite(hop) && hop > 5 && hop < 100 && loudness(full) && marked(marks, full.length))
    return { kind: 'sound', t, hop, full, marks, ...(finite(latency) && latency > 0 && latency <= MAX_LATENCY_MS ? { latency } : {}) }
  return undefined
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export interface BeatState {
  listening: boolean
  permission: BeatPermission
  failed: boolean
}

export interface BeatsDeps {
  /** In seconds, as the watchers have it. */
  time: Scheduler
  /** Runs `natsume-beats --listen`. The returned function asks it to stop. `ended` always reports close. */
  listen: (onLine: (line: string) => void, ended: () => void) => () => void
  /** Runs `natsume-beats --check`. `undefined` when it cannot say. */
  check: () => Promise<string | undefined>
  beat: (estimate: BeatEstimate | undefined) => void
  state: (state: BeatState) => void
}

export function createBeats(deps: BeatsDeps) {
  const tracker = new BeatTracker()
  const dynamics = new MusicDynamics()
  let allowed = true
  /** The sound is listened to: the main layer asks for the beat, or a picked application is on trial. */
  let wanted = false
  /** The main layer asks. Only then is it told of the beat. */
  let asked = false
  /** Who hears whether the beat of a picked application holds. */
  let trial: ((steady: boolean) => void) | undefined
  const steady = createSteady(deps.time, now => trial?.(now))
  let checking: Promise<void> | undefined
  let draining: Promise<void> | undefined
  let manual = false
  let retryWanted = false
  let running: { stop: () => void, closing: boolean } | undefined
  let startPending = false
  let closed = Promise.resolve()
  let cancelGrace: (() => void) | undefined
  let cancelRetry: (() => void) | undefined
  let retrySeconds = RETRY_SECONDS
  let failures = 0
  let permission: BeatPermission = 'unknown'
  let failed = false
  let cancelQuiet: (() => void) | undefined
  /** She speaks until this time, and what is heard then is not the song. */
  let heldUntil = 0
  let heldFrom = 0
  /** The beat that was told last, with the time at which one hears it, or none. */
  let told: (Tracked & { heardAt: number }) | undefined
  let toldAt = 0
  let last = ''

  const report = (): void => {
    const state: BeatState = { listening: wanted && !!running && !running.closing && permission === 'granted', permission, failed }
    const key = JSON.stringify(state)
    if (key === last)
      return
    last = key
    deps.state(state)
  }

  const untell = (): void => {
    if (!told)
      return
    told = undefined
    deps.beat(undefined)
  }

  const forget = (): void => {
    dynamics.reset()
    tracker.reset()
    untell()
  }

  /** As a time from now, so that the other processes need no clock of their own for it. */
  const tell = (beat: Tracked & { heardAt: number }): void => {
    const now = deps.time.now() * 1000
    // The same beat is said again only now and then: the stage counts on from it by itself.
    if (told && now - toldAt < RETELL_MS && Math.abs(beat.period - told.period) < 2) {
      const round = beat.period * 2
      const moved = (beat.heardAt - told.heardAt) % round
      if (Math.min(Math.abs(moved), round - Math.abs(moved)) < 8)
        return
    }
    told = beat
    toldAt = now
    let soon = beat.heardAt - deps.time.now() * 1000
    // A beat of the past is carried on to the next one.
    if (soon < 0)
      soon += Math.ceil(-soon / (beat.period * 2)) * beat.period * 2
    deps.beat({
      energy: dynamics.energy,
      in: Math.round(soon),
      period: Math.round(clamp(beat.period, 250, 2000)),
      accent: Math.round(beat.accent * 100) / 100,
      size: Math.round(beat.size * 100) / 100,
    })
  }

  const halt = (): void => {
    cancelQuiet?.()
    cancelQuiet = undefined
    cancelGrace?.()
    cancelGrace = undefined
    if (running && !running.closing) {
      running.closing = true
      running.stop()
    }
    forget()
    steady.reset()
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
      if (wanted)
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
      // The song goes on under her voice, so the beat that was followed is still good for a while.
      if (deps.time.now() * 1000 - heldFrom > HOLD_COAST_MS)
        untell()
      else if (told)
        tell(told)
      return
    }
    if (line.full.some(value => value >= SILENCE)) {
      awaitSound(SILENT_MS)
      retrySeconds = RETRY_SECONDS
      failures = 0
    }
    const found = tracker.push(line.t, line.hop, line.full, line.marks)
    dynamics.push(line.hop, line.full, line.marks, found)
    if (found === 'none')
      untell()
    else if (asked && found !== undefined)
      tell({ ...found, heardAt: found.at + (line.latency ?? 0) })
    if (trial && found !== undefined)
      steady.heard(found !== 'none' && tracker.fresh)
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
    if (!wanted)
      return
    if (running) {
      startPending = running.closing
      return
    }
    if (checking) {
      startPending = true
      return
    }
    startPending = false
    let finish!: () => void
    closed = new Promise<void>((resolve) => { finish = resolve })
    const stop = deps.listen(
      (text) => {
        const line = running?.stop === stop && !running.closing ? parseBeatLine(text) : undefined
        if (line)
          heard(line)
      },
      () => {
        finish()
        if (running?.stop !== stop)
          return
        const { closing } = running
        running = undefined
        if (closing) {
          if (startPending)
            start()
        }
        else if (permission === 'missing') {
          halt()
          report()
        }
        else {
          broke()
        }
      },
    )
    running = { stop, closing: false }
    failed = false
    awaitSound(START_MS + SILENT_MS)
    report()
  }

  function check(recheck = false): Promise<void> {
    if (!allowed)
      return Promise.resolve()
    if (recheck) {
      manual = true
      retryWanted = wanted
    }
    if (checking)
      return checking
    // A short-lived preflight from the previous opt-in can still be exiting.
    const result = draining
      ? draining.then(() => checking === request ? deps.check() : undefined)
      : deps.check()
    const request: Promise<void> = result.catch(() => undefined).then((text) => {
      // A later opt-in must not revive a check from before revocation.
      if (checking !== request)
        return
      checking = undefined
      const line = parseBeatLine(text?.trim() ?? '')
      if (line?.kind === 'permission') {
        permission = line.granted ? 'granted' : 'missing'
        if (manual && (!line.granted || (retryWanted && wanted && (!running || running.closing)))) {
          cancelRetry?.()
          cancelRetry = undefined
          if (!line.granted) {
            startPending = false
            halt()
          }
          else {
            // Keep the failure budget exhausted until actual sound arrives.
            failures = MAX_FAILURES
            start()
          }
        }
      }
      else if (manual && !running) {
        permission = 'unknown'
        failed = false
      }
      manual = false
      if (startPending && !running)
        start()
      report()
    })
    checking = request
    return request
  }

  /** Starts or ends the listening, after one of the two askers changed. */
  function listenFor(on: boolean): void {
    if (on === wanted)
      return
    wanted = on
    retryWanted = false
    cancelRetry?.()
    cancelRetry = undefined
    retrySeconds = RETRY_SECONDS
    failures = 0
    startPending = false
    cancelGrace?.()
    cancelGrace = undefined
    if (on) {
      if (!running || running.closing)
        retry(START_DELAY_SECONDS)
    }
    else {
      untell()
      if (running && !running.closing)
        cancelGrace = deps.time.after(STOP_DELAY_SECONDS, halt)
    }
    report()
  }

  return {
    /** Drop the old grid and energy without interrupting the stream. */
    forget,
    /** Explicit revocation bypasses the grace period, even during a pause. */
    allow(on: boolean): void {
      if (allowed === on)
        return
      allowed = on
      if (on)
        return
      if (checking || running) {
        // Reopening may race both a permission reply and listener shutdown.
        const pending = Promise.all([draining, checking, closed]).then(() => {
          if (draining === pending)
            draining = undefined
        })
        draining = pending
        checking = undefined
      }
      manual = false
      retryWanted = false
      permission = 'unknown'
      failed = false
      // The one on trial asks again after a new opt-in.
      steady.reset()
      trial = undefined
      asked = false
      listenFor(false)
      halt()
      report()
    },
    /** The main layer asks for the beat, or not. */
    want(on: boolean): void {
      if ((!allowed && on) || on === asked)
        return
      asked = on
      if (!on)
        untell()
      listenFor(asked || trial !== undefined)
    },
    /**
     * A picked application plays, or no more. `listener` hears whether its beat holds, and nothing is told to
     * the main layer for it. Without one the trial ends, and the old listener is not called again.
     */
    audition(listener: ((steady: boolean) => void) | undefined): void {
      if ((!allowed && listener) || listener === trial)
        return
      trial = undefined
      steady.reset()
      trial = listener
      listenFor(asked || trial !== undefined)
    },
    /** She speaks for this long. 0: she stopped. */
    hold(ms: number): void {
      const now = deps.time.now() * 1000
      if (now >= heldUntil)
        heldFrom = now
      heldUntil = ms > 0 ? now + ms : 0
    },
    /** Whether the permission is there, without asking for it. */
    check: () => check(),
    /** Only an explicit request may resume a stopped listener. */
    recheck: () => check(true),
    /** Says the state again, for a new listener. */
    sync(): void {
      last = ''
      report()
    },
    stop(): Promise<void> {
      this.allow(false)
      return closed
    },
  }
}

export type Beats = ReturnType<typeof createBeats>
