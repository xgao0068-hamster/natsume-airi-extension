import type { ClothLines, ClothState } from './cloth-field'
import type { BodyValues, Point } from './figure-motion'

import { describe, expect, it } from 'vitest'

import { ACTION_MS } from '../../shared/performances'
import { createClothDeform } from './cloth-field'
import { createClothSwing, createSkirtBlend } from './cloth-swing'
import { BELT, createDeform, deformSpecOf, DESIGN_SIZE, figureTransform } from './figure-motion'
import { createGroove } from './groove'
import { createPerformer } from './performer'
import { createSoftBody } from './soft'
import { SKIRT } from './softness'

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

/**
 * Her skirt while her body moves as `body` says for `ms`, at 60 frames a second: how far the hem goes to the
 * side. Measure the waist as the stage does, including its travel over the ankles.
 */
function follow(body: (atMs: number) => BodyValues, ms: number): Array<{ at: number, hem: number }> {
  const swing = createClothSwing()
  const soft = createSoftBody()
  return Array.from({ length: Math.round(ms * 60 / 1000) + 1 }, (_, i) => {
    const at = i * 1000 / 60
    const { bend, dip, sway, shift } = figureTransform(body(at), DESIGN_SIZE.height, 'feet', 129.6, 261)
    const spec = deformSpecOf('feet', { x: 43.2, y: 49, width: 129.6, height: 261 }, undefined)
    const waist = { x: spec.x, y: spec.y - BELT * spec.length }
    const now = createDeform(spec, bend, dip, sway, shift)?.(waist) ?? waist
    swing.step({ nowMs: at, moved: { x: now.x - waist.x, y: now.y - waist.y }, speed: NONE, turn: bend + (shift ?? 0) })
    soft.step({ nowMs: at, swing: { long: 0, short: 0, lift: 0 }, skirt: swing.value, calm: false, allow: { segments: true, breeze: false } })
    const deform = createClothDeform(LINES, { ...swing.value, hair: 0, soft: soft.cloth }, 1)
    const hem = deform ? deform({ ...PLACES.hemLeft! }).x - PLACES.hemLeft!.x : 0
    return { at, hem }
  })
}

describe('the skirt and a turn of her upper body (PRO-1345)', () => {
  it('moves with a sway to music, and swings back once at the most when she stops', () => {
    const groove = createGroove()
    groove.set({ move: 'sway', level: 1, relax: 0 })
    let held: BodyValues | undefined
    const frames = follow((at) => {
      // A steady beat at 90 a minute, every second one strong: with no beat she does not move.
      const period = 60_000 / 90
      groove.sync({ in: 2 * period - at % (2 * period), period, accent: 0, size: 1 }, at)
      const { body } = groove.step(at)
      // She stops dead in the middle of a move, which is the hardest stop there is.
      if (at >= 6000)
        held ??= body
      return held ?? body
    }, 9000)
    const dancing = frames.filter(frame => frame.at >= 2000 && frame.at < 6000).map(frame => frame.hem)
    expect(Math.max(...dancing)).toBeGreaterThanOrEqual(1)
    expect(Math.min(...dancing)).toBeLessThanOrEqual(-1)
    // The side that the hem is on, and one back.
    expect(swings(frames.filter(frame => frame.at >= 6000).map(frame => frame.hem), 0.25)).toBeLessThanOrEqual(2)
    expect(Math.abs(frames.at(-1)!.hem)).toBeLessThan(0.1)
  })

  it('moves with a tilt of her body, and swings back once at the most when she is up again', () => {
    const performer = createPerformer({ random: () => 0.5 })
    let played = false
    const frames = follow((at) => {
      if (!played && at >= 500) {
        played = true
        performer.play('tiltLeft', at)
      }
      return performer.step(at).body
    }, 500 + ACTION_MS.tiltLeft + 3000)
    expect(Math.max(...frames.map(frame => Math.abs(frame.hem)))).toBeGreaterThanOrEqual(1.5)
    const after = frames.filter(frame => frame.at >= 500 + ACTION_MS.tiltLeft).map(frame => frame.hem)
    expect(swings(after, 0.25)).toBeLessThanOrEqual(2)
    expect(Math.abs(frames.at(-1)!.hem)).toBeLessThan(0.1)
  })
})

describe('the change to the physics of the model and back (PRO-1345)', () => {
  const OUT: ClothState = { puff: 0.5, sway: 3, hair: 0.2 }
  const REST: ClothState = { puff: 0, sway: 0, hair: 0 }

  /**
   * The share of the model and the sway that shows, at `hz` frames a second. The springs have `OUT` until the
   * stage is first not to swing the skirt, and rest from then on, as they do in the scene.
   */
  function run(wanted: (atMs: number) => boolean, hz = 60): Array<{ at: number, model: number, sway: number, moving: boolean }> {
    const blend = createSkirtBlend()
    let stopped = false
    return Array.from({ length: 2 * hz + 1 }, (_, i) => {
      const at = i * 1000 / hz
      blend.step(wanted(at), at)
      stopped ||= !wanted(at)
      const sway = blend.share > 0 ? blend.show(stopped ? REST : OUT).sway : 0
      return { at, model: blend.model, sway, moving: blend.moving }
    })
  }

  /** The most that a value changes from one frame to the next. */
  function jump(values: readonly number[]): number {
    return Math.max(...values.slice(1).map((value, i) => Math.abs(value - values[i]!)))
  }

  /** No frame may take more than this share of the whole way, at 60 frames a second. */
  const step = 1.6 * 1000 / 60 / SKIRT.handoverMs

  it('takes the first frame as it is', () => {
    expect(run(() => true)[0]).toMatchObject({ model: 0, sway: 3, moving: false })
    expect(run(() => false)[0]).toMatchObject({ model: 1, sway: 0, moving: false })
  })

  it('lets the picture go and the model come in, with no jump', () => {
    const frames = run(at => at < 1000)
    expect(jump(frames.map(frame => frame.sway))).toBeLessThanOrEqual(3 * step)
    expect(jump(frames.map(frame => frame.model))).toBeLessThanOrEqual(step)
    expect(frames.find(frame => frame.at >= 1100)!.moving).toBe(true)
    expect(frames.at(-1)).toMatchObject({ model: 1, sway: 0, moving: false })
  })

  it('goes back to the stage with no jump, also when the way out is not at its end', () => {
    for (const back of [1100, 1600]) {
      const frames = run(at => at < 1000 || at >= back)
      expect(jump(frames.map(frame => frame.sway)), `${back}`).toBeLessThanOrEqual(3 * step)
      expect(jump(frames.map(frame => frame.model)), `${back}`).toBeLessThanOrEqual(step)
      expect(frames.at(-1)!.model).toBeCloseTo(0)
    }
  })

  it('takes the same time at 60 and 144 frames a second', () => {
    const at = (hz: number): number => run(time => time < 1000, hz).find(frame => frame.at >= 1200)!.model
    expect(Math.abs(at(60) - at(144))).toBeLessThanOrEqual(0.05)
  })

  it('keeps a copy of what it showed, for the springs reuse their lists', () => {
    const blend = createSkirtBlend()
    const hem = [1, 1, 1, 1, 1]
    const none = { puff: 0, sway: 0 }
    const state: ClothState = { puff: 0, sway: 2, hair: 0, soft: { puff: hem, sway: hem, breeze: hem, frill: none, apron: none, bow: none } }
    blend.step(true, 0)
    blend.show(state)
    hem.fill(0)
    blend.step(false, SKIRT.handoverMs / 2)
    expect(blend.show(REST)).toMatchObject({ sway: 1, soft: { sway: [0.5, 0.5, 0.5, 0.5, 0.5] } })
  })
})
