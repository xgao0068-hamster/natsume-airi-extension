/**
 * How she moves to what she hears: a nod, a sway, a tap, her shoulders, or a swing on her seat. The main layer
 * says which move, and the beat of the song says when. It goes on until it is told otherwise, so it is no
 * action. Each move lands on the beats: it begins on a strong one, changes to another on a strong one, and
 * comes and goes softly. With no beat there is no move: she never keeps a beat of her own. It does not touch
 * Live2D, so a test can run it.
 */

import type { MusicEnergy } from '../../shared/desk'
import type { GrooveMove } from '../../shared/performances'
import type { BodyValues } from './figure-motion'
import type { ChannelValues } from './performance-data'

import { GROOVE_MOVES } from '../../shared/performances'
import { REDUCED_FIGURE_SCALE } from './figure-motion'

export interface GrooveInput {
  energy?: MusicEnergy
  move: GrooveMove | 'none'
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

/** What is not timed by the beat comes and goes in about this long. */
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
/** From the step of a frame until it is seen: the moves are drawn this far ahead. */
export const DISPLAY_LEAD_MS = 20
/** What music does not make larger: her arms, and what would take her feet off their place. */
const AS_THEY_ARE: ReadonlySet<string> = new Set(['armL', 'armR', 'x', 'lift'])

/** 0 for a play, 1 for music at its full level. */
function musicOf(level: number): number {
  return Math.max(0, Math.min(1, (level - QUIET_LEVEL) / (1 - QUIET_LEVEL)))
}
/** A beat that was not said again for this long is over. */
export const BEAT_LOST_MS = 3000
/** A correction of the beat is taken over about this long, and not with a jump. */
const PHASE_TAU_MS = 250

/**
 * `beat` is a whole number on each beat, an even one on a strong one, and there each move is farthest out.
 */
type Shape = (beat: number, seated: boolean) => GrooveFrame

/** 0 to 1 and back within each beat, down quickly and up slowly, and 1 on the beat. */
function pulse(beat: number): number {
  const u = beat + 0.25 - Math.floor(beat + 0.25)
  return Math.sin(Math.PI * Math.sqrt(u)) ** 2
}

/** From one side to the other and back over `beats` beats, farthest out on beat 0. */
const wave = (beat: number, beats: number): number => Math.cos(2 * Math.PI * beat / beats)

// A shorter lever from the seat to the bow needs about four degrees for
// ten points of travel. Keep this arc on quiet songs and slow the pace.
const SEATED_SHIFT = 4.15
const SHAPES: Readonly<Record<GrooveMove, Shape>> = Object.freeze({
  nod: (beat: number) => {
    const down = pulse(beat)
    return { values: { headY: -0.35 * down, bodyY: -0.08 * down }, body: { dip: 0.007 * down } }
  },
  sway: (beat: number, seated: boolean) => {
    const side = wave(beat, 4)
    return {
      values: { armL: 0.2 * side, armR: -0.2 * side },
      body: { shift: (seated ? SEATED_SHIFT : 2) * side },
    }
  },
  tap: (beat: number) => {
    const up = pulse(beat)
    return {
      values: { headY: 0.32 * up, bodyY: 0.16 * up },
      body: { dip: -0.01 * up, shift: 1.55 * wave(beat + 1, 4) },
    }
  },
  shoulder: (beat: number, seated: boolean) => {
    const side = wave(beat, 2)
    return {
      values: { armL: 0.4 * Math.max(0, side), armR: 0.4 * Math.max(0, -side) },
      body: { shift: (seated ? SEATED_SHIFT : 1.2) * side, dip: -0.008 * side * side },
    }
  },
  step: (beat: number) => {
    // Transfer weight over planted shoes. The knees give on each landing.
    const side = wave(beat, 2)
    return {
      values: { armL: -0.28 * side, armR: 0.28 * side },
      body: { shift: 4.9 * side, dip: 0.034 * side * side - 0.004 },
    }
  },
  seat: (beat: number) => {
    const side = wave(beat, 4)
    // The tilt is about the seat, so what hangs below it swings the other way.
    return { values: {}, body: { shift: SEATED_SHIFT * side } }
  },
})

/**
 * How long before the beat each move is at rest, in beats. A move comes in over that time, so that its first
 * landing is whole and on the beat, with nothing before it.
 */
const RISE_BEATS: Readonly<Record<GrooveMove, number>> = Object.freeze({ nod: 0.25, tap: 0.25, sway: 1, seat: 1, shoulder: 0.5, step: 0.5 })
/** A move goes over one beat, from the top of its last landing. */
const FALL_BEATS = 1

/**
 * How large a move is. A change goes from `from` to `to` over `beats` beats from `start` on. It is level at
 * both ends, so the farthest point of a move stays on its beat.
 */
interface Weight { now: number, from: number, to: number, start: number, beats: number, slowAt?: number }

const ease = (share: number): number => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, share)))) / 2

export function createGroove(options: { reducedMotion?: boolean } = {}) {
  let input: GrooveInput = { move: 'none', level: 0, relax: 0 }
  const weights = new Map<GrooveMove, Weight>()
  let beat = 0
  /** Whether `beat` is on the beat that is heard. */
  let following = false
  let lastAt: number | undefined
  let heard: (GrooveBeat & { anchor: number, at: number }) | undefined
  /** From one move to the next, as the last beat had it. */
  let period = 600
  let loud = 1
  let accent = 0
  /** How much of it is to music, and how much she has let herself go there. */
  let music = 0
  let softened = 0

  const beatAt = (nowMs: number): GrooveBeat & { anchor: number, at: number } | undefined =>
    heard && nowMs - heard.at < BEAT_LOST_MS ? heard : undefined

  return {
    set(next: GrooveInput): void {
      input = next
    },
    /** The beat of the song, as heard at `nowMs`. */
    sync(next: GrooveBeat | undefined, nowMs: number): void {
      heard = next && { ...next, anchor: nowMs + next.in, at: nowMs }
    },
    /** Keep the wrists on the song through the short rests between moves. */
    armSide(nowMs: number): number | undefined {
      const on = input.energy === 'lively' && beatAt(nowMs)
      if (!on)
        return undefined
      const half = weights.get('step')?.slowAt ?? weights.get('shoulder')?.slowAt
      return half === undefined ? wave((nowMs + DISPLAY_LEAD_MS - on.anchor) / on.period, 2)
        : wave(beat + (nowMs - (lastAt ?? nowMs)) / period - half, 4)
    },
    /** Something of it still shows, or is about to. */
    get awake(): boolean {
      return weights.size > 0 || ((input.move !== 'none' || input.energy === 'lively') && beatAt(lastAt ?? 0) !== undefined)
    },
    /** `held`: she cannot move so now, and it fades. */
    step(nowMs: number, held = false, seated = false): GrooveFrame {
      const dt = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const frame: GrooveFrame = { values: {}, body: {} }
      const on = beatAt(nowMs)
      if (!on && weights.size === 0) {
        following = false
        return frame
      }
      const share = 1 - Math.exp(-dt / BLEND_TAU_MS)
      const before = beat
      if (on) {
        period = on.period
        const there = (nowMs + DISPLAY_LEAD_MS - on.anchor) / period
        if (!following && weights.size === 0) {
          // Nothing shows yet, so she is on the beat at once.
          beat = there - 2 * Math.floor(there / 2)
        }
        else {
          beat += dt / period
          // Two beats make one round, so that the strong one stays the even one.
          const off = there - beat
          beat += (off - 2 * Math.round(off / 2)) * (1 - Math.exp(-dt / PHASE_TAU_MS))
        }
        following = true
      }
      else {
        // What fades goes on at the last beat.
        beat += dt / period
        following = false
      }
      /**
       * Changes are decided one beat before a strong beat. A move that is to come is there on that strong beat,
       * and one that is to go is left after it. When one move takes over from another, the old one goes first.
       */
      const turns = on !== undefined && !held && dt > 0 && Math.floor((beat + 1) / 2) > Math.floor((before + 1) / 2)
      const goes = turns && [...weights].some(([move, state]) => state.to > 0 && move !== input.move)
      loud += ((on?.size ?? 1) - loud) * share
      accent += ((on?.accent ?? 0) - accent) * share
      const strength = loud * (1 + accent * Math.cos(Math.PI * beat))
      // A move that fades out keeps what it had.
      if (input.move !== 'none') {
        const to = musicOf(input.level)
        const first = weights.size === 0
        music += (to - music) * (first ? 1 : share)
        softened += (input.relax - softened) * (first ? 1 : share)
      }
      const scale = options.reducedMotion ? REDUCED_FIGURE_SCALE : 1
      const relaxed = 1 + RELAXED_MORE * softened
      /** To music her head and body go farther from the start, and a little softer as she relaxes. */
      const larger = relaxed + music * (1 + MUSIC_MORE - MUSIC_SOFTER * softened - relaxed)
      for (const move of GROOVE_MOVES) {
        let state = weights.get(move)
        const alternating = move === 'step' || move === 'shoulder'
        // Keep the travel at fast tempi. Take two beats to cross and avoid
        // restarting the motion for small tempo fluctuations around 150 bpm.
        const slow = alternating ? period <= (state?.slowAt === undefined ? 400 : 420)
          : input.energy === 'quiet' && (move === 'sway' || move === 'seat')
        // Even when the next move is also a sway, finish the old wave first.
        const changingPace = state && slow !== (state.slowAt !== undefined)
        const target = input.move === move && !changingPace ? input.level : 0
        if (turns && target !== (state?.to ?? 0) && !(goes && target > 0)) {
          const strong = 2 * Math.floor((beat + 1) / 2)
          const from = state?.now ?? 0
          // Alternating moves cross center halfway to the next beat. Finish
          // there so the fading opposite side cannot look like another hit.
          const fall = alternating && state?.slowAt === undefined ? 0.5 : FALL_BEATS
          const beats = target === 0 ? fall : alternating && slow ? 1 : RISE_BEATS[move]
          state = {
            now: from, from, to: target, start: target === 0 ? strong : strong - beats, beats,
            slowAt: target === 0 ? state?.slowAt : slow ? strong : undefined,
          }
          weights.set(move, state)
        }
        if (!state)
          continue
        if (!on || held) {
          // With no beat, or when she cannot move, it goes at once.
          state.now -= state.now * share
          state.from = state.to = state.now < GONE ? 0 : state.now
          if (held)
            state.to = 0
        }
        else {
          state.now = state.from + (state.to - state.from) * ease((beat - state.start) / state.beats)
        }
        const weight = state.now
        if (weight < GONE && (state.to === 0 || !on || held)) {
          weights.delete(move)
          continue
        }
        // Anchor the slower wave to its first landing. Beat accents would
        // put a faster pulse on top of it.
        const pace = state.slowAt === undefined ? 1 : 0.5
        const shape = SHAPES[move]((beat - (state.slowAt ?? 0)) * pace, seated)
        const amount = weight * scale * (state.slowAt === undefined ? strength : alternating ? loud : 0.65)
        for (const [key, value] of Object.entries(shape.values) as Array<[keyof ChannelValues, number]>)
          frame.values[key] = (frame.values[key] ?? 0) + value * amount * (AS_THEY_ARE.has(key) ? relaxed : larger)
        // Leave room for the accent on each landing.
        const travel = move === 'sway' && state.slowAt === undefined ? weight * scale * loud : amount
        const bodySize = move === 'step' ? Math.min(amount, 1.14) : travel * larger
        const seatArc = move === 'seat' || (seated && (move === 'sway' || move === 'shoulder'))
        for (const [key, value] of Object.entries(shape.body) as Array<[keyof BodyValues, number]>) {
          const size = key === 'shift' && seatArc ? weight * scale : AS_THEY_ARE.has(key) ? amount * relaxed : bodySize
          frame.body[key] = (frame.body[key] ?? 0) + value * size
        }
      }
      return frame
    },
  }
}

export type Groove = ReturnType<typeof createGroove>
