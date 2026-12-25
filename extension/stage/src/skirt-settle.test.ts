import type { ClothLines } from './cloth-field'
import type { Point } from './figure-motion'

import { describe, expect, it } from 'vitest'

import { createClothDeform } from './cloth-field'
import { createClothSwing } from './cloth-swing'
import { createSoftBody } from './soft'

/** The places of the front model in a window of the design size. */
const LINES: ClothLines = { x: 108, half: 70, waist: 178, hem: 254, sole: 283, legs: 16, chin: undefined, hairSide: 0, bow: { x: 108, y: 165, radius: 9 } }
const PLACES: Readonly<Record<string, Point>> = {
  hemLeft: { x: 45, y: 254 },
  hemRight: { x: 171, y: 254 },
  frill: { x: 60, y: 245 },
  apron: { x: 100, y: 235 },
  bow: { x: 108, y: 165 },
}
/** These come from 0 to 1 or so. All other signals are in points of the window. */
const SHARES = ['puff', 'cuff', 'lace']
const DEGREE = Math.PI / 180

type Swing = ReturnType<typeof createClothSwing>
interface Kick {
  /** When the force begins, or ends for one that lasts. */
  from: number
  speed: (atMs: number) => { x: number, y: number }
  once?: (swing: Swing) => void
  /** The most that the move of a point may change from one frame to the next, in points, at 60 frames a second. */
  jump: number
  /** The most that 60, 120, and 144 frames a second may differ at the same time, in points. */
  apart: number
}

const NONE = { x: 0, y: 0 }
const KICKS: Readonly<Record<string, Kick>> = {
  'a turn': { from: 500, speed: () => NONE, once: swing => swing.turn(14 * DEGREE), jump: 0.3, apart: 0.1 },
  'a swell': { from: 500, speed: () => NONE, once: swing => swing.swell(0.5), jump: 0.3, apart: 0.05 },
  'a landing': { from: 1000, speed: at => ({ x: 0, y: at < 1000 ? 900 : 0 }), jump: 0.6, apart: 0.35 },
  'a step to the side': { from: 500, speed: at => ({ x: at >= 500 && at < 750 ? 250 : 0, y: 0 }), jump: 0.6, apart: 0.6 },
}

/** Four seconds of the springs after a kick, at `hz` frames a second: every signal of every frame. */
function play(kick: Kick, hz: number): Array<{ at: number, signals: Record<string, number> }> {
  const swing = createClothSwing()
  const soft = createSoftBody()
  let kicked = false
  return Array.from({ length: 4 * hz + 1 }, (_, i) => {
    const nowMs = i * 1000 / hz
    const at = Math.round(nowMs * 1000) / 1000
    swing.step({ nowMs, moved: NONE, speed: kick.speed(at) })
    if (!kicked && at >= kick.from) {
      kicked = true
      kick.once?.(swing)
    }
    soft.step({ nowMs, swing: { long: 0, short: 0, lift: 0 }, skirt: swing.value, calm: false, allow: { segments: true, breeze: false } })
    const deform = createClothDeform(LINES, { ...swing.value, hair: 0, soft: soft.cloth }, 1)
    const signals: Record<string, number> = { puff: swing.value.puff, sway: swing.value.sway, cuff: soft.worn.cuff, lace: soft.worn.lace }
    for (const [name, point] of Object.entries(PLACES)) {
      const moved = deform ? deform({ ...point }) : point
      signals[`${name}X`] = moved.x - point.x
      signals[`${name}Y`] = moved.y - point.y
    }
    return { at, signals }
  })
}

/** How often a signal goes out to one side after `from`, without the moves that are too small to be seen. */
function swings(values: readonly number[], floor: number): number {
  const peaks: number[] = []
  let side = 0
  for (const value of values) {
    if (Math.abs(value) < 1e-9)
      continue
    if (Math.sign(value) !== side) {
      side = Math.sign(value)
      peaks.push(0)
    }
    peaks[peaks.length - 1] = Math.max(peaks.at(-1)!, Math.abs(value))
  }
  return peaks.filter(peak => peak >= floor).length
}

describe.each(Object.entries(KICKS))('the skirt and the small cloth after %s (PRO-1345)', (_, kick) => {
  const usual = play(kick, 60)
  const names = Object.keys(usual[0]!.signals)

  it('goes out, past its rest, and comes back once at the most', () => {
    for (const name of names) {
      const values = usual.filter(frame => frame.at >= kick.from).map(frame => frame.signals[name]!)
      const peak = Math.max(...values.map(Math.abs))
      expect(swings(values, Math.max(SHARES.includes(name) ? 0.06 : 0.25, peak * 0.06)), name).toBeLessThanOrEqual(3)
    }
  })

  it('does not jerk from one frame to the next', () => {
    for (const name of names) {
      const speed = usual.slice(1).map((frame, i) => frame.signals[name]! - usual[i]!.signals[name]!)
      expect(Math.max(...speed.slice(1).map((value, i) => Math.abs(value - speed[i]!))), name).toBeLessThanOrEqual(kick.jump)
    }
  })

  it('moves the same at 60, 120, and 144 frames a second', () => {
    const rates = [usual, play(kick, 120), play(kick, 144)]
    for (let at = 250; at <= 3750; at += 250) {
      for (const name of names) {
        const values = rates.map(frames => frames.find(frame => Math.abs(frame.at - at) < 0.01)!.signals[name]!)
        expect(Math.max(...values) - Math.min(...values), `${name} at ${at}`).toBeLessThanOrEqual(kick.apart)
      }
    }
  })
})
