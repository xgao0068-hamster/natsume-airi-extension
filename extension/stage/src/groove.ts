/**
 * How she moves to what she hears: a nod, a sway, a tap, her shoulders, or a swing on her seat, at a tempo
 * that the main layer gives. It goes on until it is told otherwise, so it is no action. Each move comes and
 * goes softly, and one can take over from another. When the beat of the song is known, the moves come to
 * land on it. It does not touch Live2D, so a test can run it.
 */

import type { GrooveMove } from '../../shared/performances'
import type { BodyValues } from './figure-motion'
import type { ChannelValues } from './performance-data'

import { GROOVE_MOVES } from '../../shared/performances'
import { REDUCED_FIGURE_SCALE } from './figure-motion'

export interface GrooveInput {
  move: GrooveMove | 'none'
  bpm: number
  level: number
  relax: number
}

/** A strong beat comes `in` milliseconds from now, and she moves every `period` milliseconds. */
export interface GrooveBeat {
  in: number
  period: number
  accent: number
  size: number
}

export interface GrooveFrame {
  /** Shares of the range of a parameter, to add to it. */
  values: ChannelValues
  /** Offsets of the whole figure, as an action has them. */
  body: BodyValues
}

/** A new move comes over, and the old one goes, in about this long. */
export const BLEND_TAU_MS = 350
/** Below this share a move is over. */
const GONE = 0.002
/** How much larger a move gets when she has let herself go. */
const RELAXED_MORE = 0.35
/** A play asks for this level or less: its moves stay small. */
const QUIET_LEVEL = 0.3
/** How much larger her head and body go to music (PRO-1272), and how much of that leaves as she relaxes. */
const MUSIC_MORE = 0.7
const MUSIC_SOFTER = 0.3
/** How late her head comes after her body in a move from side to side, to music, in beats. */
const HEAD_LAG = 0.35
/** What music does not make larger: her arms, and what would take her feet off their place. */
const AS_THEY_ARE: ReadonlySet<string> = new Set(['armL', 'armR', 'x', 'lift'])

/** 0 for a play, 1 for music at its full level. */
function musicOf(level: number): number {
  return Math.max(0, Math.min(1, (level - QUIET_LEVEL) / (1 - QUIET_LEVEL)))
}
/** A beat that was not said again for this long is over. */
export const BEAT_LOST_MS = 5000
/** She comes onto the beat in about this long, and not with a jump. */
const PHASE_TAU_MS = 400

/** `lag`: how late the head is, in beats. */
type Shape = (beat: number, lag: number) => GrooveFrame

/** How far each move is from landing on the beat, in beats, when it runs from 0. */
const LANDS_AT: Readonly<Record<GrooveMove, number>> = Object.freeze({ nod: 0.25, tap: 0.25, sway: 0, seat: 0, shoulder: 0.5 })

/** 0 to 1 and back within each beat, down quickly and up slowly. */
function pulse(beat: number): number {
  const u = beat - Math.floor(beat)
  return Math.sin(Math.PI * Math.sqrt(u)) ** 2
}

/** From -1 to 1 and back over `beats` beats. */
const wave = (beat: number, beats: number): number => Math.sin(2 * Math.PI * beat / beats)

const SHAPES: Readonly<Record<GrooveMove, Shape>> = Object.freeze({
  nod: (beat: number) => {
    const down = pulse(beat)
    return { values: { headY: -0.35 * down, bodyY: -0.08 * down }, body: { dip: 0.007 * down } }
  },
  sway: (beat: number, lag: number) => {
    const side = wave(beat, 4)
    return {
      values: { bodyZ: 0.3 * side, headZ: 0.2 * wave(beat - lag, 4), armL: 0.2 * side, armR: -0.2 * side },
      body: { bend: 3 * side },
    }
  },
  tap: (beat: number) => {
    const up = pulse(beat)
    return {
      values: { headY: 0.14 * up, headZ: 0.12 * wave(beat, 4) },
      body: { dip: -0.004 * up, lift: 0.006 * up, x: 1.5 * wave(beat, 4) },
    }
  },
  shoulder: (beat: number) => {
    const side = wave(beat, 2)
    return {
      values: { armL: 0.4 * Math.max(0, side), armR: 0.4 * Math.max(0, -side), bodyZ: 0.12 * side },
      body: { bend: 1.2 * side },
    }
  },
  seat: (beat: number, lag: number) => {
    const side = wave(beat, 4)
    // The tilt is about the seat, so what hangs below it swings the other way.
    return { values: { bodyZ: 0.3 * side, headZ: -0.2 * wave(beat - lag, 4) }, body: { tilt: 2.2 * side, bend: 1.5 * side } }
  },
})

export function createGroove(options: { reducedMotion?: boolean } = {}) {
  let input: GrooveInput = { move: 'none', bpm: 90, level: 0, relax: 0 }
  const weights = new Map<GrooveMove, number>()
  let beat = 0
  let lastAt: number | undefined
  let heard: (GrooveBeat & { anchor: number, at: number }) | undefined
  /** How much of the way onto the beat she is, from 0 to 1. */
  let locked = 0
  let loud = 1
  let accent = 0
  /** How much of it is to music, and how much she has let herself go there. */
  let music = 0
  let softened = 0

  return {
    set(next: GrooveInput): void {
      // With `none` the tempo of the move that fades stays.
      input = next.move === 'none' ? { ...input, move: 'none' } : next
    },
    /** The beat of the song, as heard at `nowMs`. */
    sync(next: GrooveBeat | undefined, nowMs: number): void {
      heard = next && { ...next, anchor: nowMs + next.in, at: nowMs }
    },
    /** Something of it still shows, or is about to. */
    get awake(): boolean {
      return input.move !== 'none' || weights.size > 0
    },
    /** `held`: she cannot move so now, and it fades. */
    step(nowMs: number, held = false): GrooveFrame {
      const dt = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const frame: GrooveFrame = { values: {}, body: {} }
      if (input.move === 'none' && weights.size === 0) {
        beat = 0
        return frame
      }
      const share = 1 - Math.exp(-dt / BLEND_TAU_MS)
      const on = heard && nowMs - heard.at < BEAT_LOST_MS ? heard : undefined
      if (on) {
        beat += dt / on.period
        // Two beats make one round, so that the strong one stays the even one.
        const off = (nowMs - on.anchor) / on.period - beat
        beat += (((off + 1) % 2 + 2) % 2 - 1) * (1 - Math.exp(-dt / PHASE_TAU_MS))
      }
      else {
        beat += dt * input.bpm / 60_000
      }
      locked += ((on ? 1 : 0) - locked) * share
      loud += ((on?.size ?? 1) - loud) * share
      accent += ((on?.accent ?? 0) - accent) * share
      const strength = 1 + locked * (loud * (1 + accent * Math.cos(Math.PI * beat)) - 1)
      // A move that fades out keeps what it had.
      if (input.move !== 'none') {
        const to = musicOf(input.level)
        const first = weights.size === 0
        music += (to - music) * (first ? 1 : share)
        softened += (input.relax - softened) * (first ? 1 : share)
      }
      const size = (options.reducedMotion ? REDUCED_FIGURE_SCALE : 1) * strength
      const relaxed = 1 + RELAXED_MORE * softened
      /** To music her head and body go farther from the start, and a little softer as she relaxes. */
      const larger = relaxed + music * (1 + MUSIC_MORE - MUSIC_SOFTER * softened - relaxed)
      for (const move of GROOVE_MOVES) {
        const target = !held && input.move === move ? input.level : 0
        const before = weights.get(move) ?? 0
        const weight = before + (target - before) * share
        if (target === 0 && weight < GONE) {
          weights.delete(move)
          continue
        }
        weights.set(move, weight)
        const shape = SHAPES[move](beat + LANDS_AT[move] * locked, HEAD_LAG * music)
        for (const [key, value] of Object.entries(shape.values) as Array<[keyof ChannelValues, number]>)
          frame.values[key] = (frame.values[key] ?? 0) + value * weight * size * (AS_THEY_ARE.has(key) ? relaxed : larger)
        for (const [key, value] of Object.entries(shape.body) as Array<[keyof BodyValues, number]>)
          frame.body[key] = (frame.body[key] ?? 0) + value * weight * size * (AS_THEY_ARE.has(key) ? relaxed : larger)
      }
      return frame
    },
  }
}

export type Groove = ReturnType<typeof createGroove>
