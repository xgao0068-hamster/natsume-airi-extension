import type { ClothLines } from './cloth-field'
import type { Point } from './figure-motion'
import type { SoftBody, SoftInput } from './soft'

import { describe, expect, it } from 'vitest'

import { createClothDeform } from './cloth-field'
import { RATES } from './governor'
import { createHairDeform, hairLines } from './hair-field'
import type { HairPose } from './hair-field'
import { STILL_HAIR } from './hair-swing'
import { createPress, createSoftBody, gustAt, pressShare, wearLayer, wornParts } from './soft'
import { BREEZE, LANES, PRESS } from './softness'

const DEGREE = Math.PI / 180
const FRAME_MS = 1000 / 60
/** A time in the calm between two gusts, with 3 seconds of calm from here on. */
const CALM_AT = BREEZE.gustMs + 100
/** A time at the height of a gust. */
const GUST_AT = BREEZE.gustMs / 2

const AT_REST = { swing: STILL_HAIR, skirt: { puff: 0, sway: 0 }, calm: false, allow: { segments: true, breeze: false } }

interface Frame {
  atMs: number
  back: readonly (readonly number[])[]
  front: readonly (readonly number[])[]
  puff: readonly number[]
  bow: number
  lace: number
  awake: boolean
}

/** Steps at 60 frames a second from `from` for `ms`, and gives what each frame had. */
function run(soft: SoftBody, from: number, ms: number, input: (atMs: number) => Partial<SoftInput> = () => ({})): Frame[] {
  const frames: Frame[] = []
  for (let at = from; at <= from + ms; at += FRAME_MS) {
    soft.step({ ...AT_REST, ...input(at - from), nowMs: at })
    const strands = soft.strands
    const cloth = soft.cloth
    frames.push({
      atMs: at - from,
      back: strands ? strands.back.map(side => [...side]) : [],
      front: strands ? strands.front.map(side => [...side]) : [],
      puff: cloth ? [...cloth.puff] : [],
      bow: cloth?.bow.puff ?? 0,
      lace: soft.worn.lace,
      awake: soft.awake,
    })
  }
  return frames
}

/** A body that has stood still long enough to take the soft motion. */
function standing(options: { reducedMotion?: boolean } = {}): SoftBody {
  const soft = createSoftBody(options)
  run(soft, 0, 100)
  return soft
}

const swung = (angle: number) => ({ swing: { short: angle, long: angle, lift: 0 } })

/** When a value first reaches half of where it ends. */
function halfway(frames: readonly Frame[], value: (frame: Frame) => number): number {
  const end = value(frames.at(-1)!)
  return frames.find(frame => Math.abs(value(frame)) >= Math.abs(end) / 2)!.atMs
}

describe('the pieces of a lock (PRO-1261)', () => {
  it('follow from the root to the tip, each one later and wider than the one above', () => {
    const frames = run(standing(), 116, 3000, () => swung(10 * DEGREE))
    for (const kind of ['back', 'front'] as const) {
      const at = [0, 1, 2, 3].map(piece => halfway(frames, frame => frame[kind][1]![piece]!))
      expect(at[1]!).toBeGreaterThan(at[0]!)
      expect(at[2]!).toBeGreaterThan(at[1]!)
      expect(at[3]!).toBeGreaterThan(at[2]!)
      const end = frames.at(-1)![kind][1]!
      expect(end[3]!).toBeGreaterThan(end[0]! * 1.2)
    }
    // The long hair behind is slower than the fine locks in front.
    const tip = (kind: 'back' | 'front') => halfway(frames, frame => frame[kind][1]![3]!)
    expect(tip('back')).toBeGreaterThan(tip('front') + 50)
    expect(tip('back') - halfway(frames, frame => frame.back[1]![0]!)).toBeGreaterThan(150)
  })

  it('carry a bend from the root to the tip after a flick', () => {
    const frames = run(standing(), 116, 2000, atMs => swung(atMs < 300 ? 15 * DEGREE : 0))
    // The roots are back while the tips are still out.
    expect(frames.some(frame => frame.atMs > 300 && frame.back[1]![3]! - frame.back[1]![0]! > 5 * DEGREE)).toBe(true)
  })

  it('come to rest slowly, with no quick to and fro, and then are exactly still', () => {
    const soft = standing()
    run(soft, 116, 600, () => swung(15 * DEGREE))
    const frames = run(soft, 732, 5000)
    const tip = frames.map(frame => ({ atMs: frame.atMs, value: frame.back[1]![3]! }))
    const crossings: number[] = []
    let side = Math.sign(tip[0]!.value)
    for (const { atMs, value } of tip) {
      if (Math.abs(value) > 0.5 * DEGREE && Math.sign(value) !== side) {
        side = Math.sign(value)
        crossings.push(atMs)
      }
    }
    expect(crossings.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < crossings.length; i += 1)
      expect(crossings[i]! - crossings[i - 1]!).toBeGreaterThan(200)
    expect(tip.at(-1)!.value).toBe(0)
    expect(frames.at(-1)!.awake).toBe(false)
  })

  it('are not in step on the left, in the middle, and on the right', () => {
    const frames = run(standing(), 116, 1500, () => swung(15 * DEGREE))
    const most = (a: number, b: number) => Math.max(...frames.map(frame => Math.abs(frame.back[a]![3]! - frame.back[b]![3]!)))
    expect(most(0, 1)).toBeGreaterThan(0.5 * DEGREE)
    expect(most(2, 1)).toBeGreaterThan(0.5 * DEGREE)
    for (const frame of frames) {
      for (const lanes of [frame.back, frame.front]) {
        for (const side of [0, 2]) {
          for (const [piece, value] of lanes[side]!.entries())
            expect(Math.abs(value - lanes[1]![piece]!)).toBeLessThanOrEqual(LANES.apart + 1e-9)
        }
      }
    }
  })
})

/** The places of the front model in a window of the design size. */
const SKIRT: ClothLines = { x: 108, half: 70, waist: 178, hem: 254, sole: 283, legs: 16, chin: undefined, hairSide: 0, bow: { x: 108, y: 165, radius: 9 } }
/** A head of 100 points. */
const HEAD_LINES = hairLines({ top: 20, eye: 100, chin: 120 })

function upright(more: Partial<HairPose>): HairPose {
  const middle = { x: 108, y: 90 }
  return { head: { now: middle, rest: middle, turn: 0 }, lines: HEAD_LINES, swing: STILL_HAIR, own: () => 0, outer: () => 0, ...more }
}

describe('a body that is at rest (PRO-1261)', () => {
  it('moves no point of the hair or the skirt, and asks for no frames', () => {
    const soft = createSoftBody()
    run(soft, CALM_AT, 1000, () => ({ allow: RATES.full }))
    const strands = soft.strands!
    expect(soft.breeze).toBeUndefined()
    for (const kind of ['back', 'front'] as const)
      expect(createHairDeform(kind, upright({ strands: strands[kind] }))).toBeUndefined()
    expect(createClothDeform(SKIRT, { puff: 0, sway: 0, hair: 0, soft: soft.cloth }, 1)).toBeUndefined()
    expect(soft.worn).toEqual({ cuff: 0, lace: 0 })
    expect(soft.press).toBeUndefined()
    expect(soft.seat).toBe(0)
    expect(soft.awake).toBe(false)
  })

  it('has its hair tips and its hem moved a little by a gust of air, which asks for no frames', () => {
    const soft = createSoftBody()
    run(soft, GUST_AT - 500, 500, () => ({ allow: RATES.full }))
    expect(gustAt(GUST_AT)).toBeGreaterThan(0.8)
    expect(soft.awake).toBe(false)

    const tip: Point = { x: 80, y: HEAD_LINES.root + HEAD_LINES.free * 3 }
    const root: Point = { x: 80, y: HEAD_LINES.root }
    const hair = createHairDeform('back', upright({ strands: soft.strands!.back, breeze: soft.breeze!.back }))!
    expect(Math.abs(hair(tip).x - tip.x)).toBeLessThan(4)
    expect(hair(root)).toEqual(root)

    const skirt = createClothDeform(SKIRT, { puff: 0, sway: 0, hair: 0, soft: soft.cloth }, 1)!
    const moved = [-60, -30, 0, 30, 60].map(dx => skirt({ x: SKIRT.x + dx, y: SKIRT.hem }).x - (SKIRT.x + dx))
    expect(Math.max(...moved.map(Math.abs))).toBeGreaterThan(0.1)
    expect(Math.max(...moved.map(Math.abs))).toBeLessThanOrEqual(BREEZE.hem)
    // The two sides are not in step, and nothing above the waist moves.
    expect(moved[0]!).not.toBeCloseTo(moved[4]!, 2)
    expect(skirt({ x: 60, y: SKIRT.waist })).toEqual({ x: 60, y: SKIRT.waist })
    expect(skirt.top).toBe(SKIRT.waist)
  })
})

describe('the hem and the small cloth (PRO-1261)', () => {
  const sway = (value: number) => () => ({ skirt: { puff: value, sway: 0 } })

  it('carry a wave along the hem, from the side that she turned from', () => {
    const soft = standing()
    soft.turn(10 * DEGREE)
    const frames = run(soft, 116, 2000, sway(0.6))
    const at = [0, 1, 2, 3, 4].map(column => halfway(frames, frame => frame.puff[column]!))
    for (let column = 1; column < 5; column += 1)
      expect(at[column]!).toBeGreaterThan(at[column - 1]!)
    expect(at[4]! - at[0]!).toBeGreaterThan(100)
  })

  it('carry a wave from the middle to both sides on a landing', () => {
    const soft = standing()
    soft.land()
    const frames = run(soft, 116, 2000, sway(0.6))
    const at = [0, 1, 2, 3, 4].map(column => halfway(frames, frame => frame.puff[column]!))
    expect(at[0]!).toBeGreaterThan(at[2]! + 50)
    expect(at[4]!).toBeGreaterThan(at[2]! + 50)
  })

  it('stop the lighter the later', () => {
    const soft = standing()
    run(soft, 116, 200, sway(0.8))
    const frames = run(soft, 332, 5000)
    const last = (value: (frame: Frame) => number) => frames.findLast(frame => Math.abs(value(frame)) > 0.01)!.atMs
    const hem = last(frame => frame.puff[2]!)
    const bow = last(frame => frame.bow)
    const lace = last(frame => frame.lace)
    expect(bow).toBeGreaterThan(hem)
    expect(lace).toBeGreaterThan(bow)
    expect(frames.at(-1)!.awake).toBe(false)
  })

  it('move the cuffs and the headband as whole meshes, and no other mesh', () => {
    const ids = ['ArtMeshFace', 'ArtMeshHeadwear2', 'ArtMeshHandwearL2', 'ArtMeshHandwearL3']
    expect(wornParts(ids, 'standing')).toEqual([undefined, 'lace', 'cuff', undefined])
    // In the other poses a cuff is painted on the forearm.
    expect(wornParts(ids, 'sit')).toEqual([undefined, 'lace', undefined, undefined])
    const layer = wearLayer(wornParts(ids, 'standing'), undefined, { cuff: 1, lace: -0.5 }, undefined, 2)!
    expect(layer(0)).toBeUndefined()
    expect(layer(3)).toBeUndefined()
    expect(layer(1)!({ x: 5, y: 9 }, 0)).toEqual({ x: 5, y: 8 })
    expect(layer(2)!({ x: 5, y: 9 }, 0)).toEqual({ x: 5, y: 11 })
    expect(wearLayer(wornParts(ids, 'standing'), undefined, { cuff: 0, lace: 0 }, undefined, 2)).toBeUndefined()
  })
})

describe('a touch and a change of pose (PRO-1261)', () => {
  it('presses the hair under a hand down, lets it bounce back, and leaves it as it was', () => {
    expect(pressShare(PRESS.downMs)).toBeCloseTo(1)
    const later = Array.from({ length: 40 }, (_, i) => pressShare(PRESS.downMs + i * 19)!)
    expect(Math.min(...later)).toBeLessThan(-0.05)
    expect(pressShare(PRESS.wholeMs)).toBeUndefined()

    const at = { x: 108, y: 40 }
    const dent = createPress(at, 1, 1)
    expect(dent(at).y).toBeCloseTo(40 + PRESS.depth)
    expect(dent({ x: 108 + PRESS.radius, y: 40 })).toEqual({ x: 108 + PRESS.radius, y: 40 })
    for (let x = 60; x < 160; x += 3) {
      for (let y = 0; y < 90; y += 3) {
        const [p, q, r] = [dent({ x, y }), dent({ x: x + 1, y }), dent({ x, y: y + 1 })]
        expect((q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)).toBeGreaterThan(0.6)
      }
    }

    const soft = standing()
    soft.pressHead(108, 40, 1, 110)
    run(soft, 116, PRESS.downMs)
    expect(soft.press!(at).y).toBeGreaterThan(at.y + 2)
    expect(soft.awake).toBe(true)
    run(soft, 116 + PRESS.downMs + FRAME_MS, PRESS.wholeMs)
    expect(soft.press).toBeUndefined()
    expect(soft.awake).toBe(false)
  })

  it('lets the skirt fall in and spread as she sits down', () => {
    const soft = standing()
    soft.sit()
    const seen: number[] = []
    for (let at = 116; at < 3000; at += FRAME_MS) {
      soft.step({ ...AT_REST, nowMs: at })
      seen.push(soft.seat)
    }
    const low = Math.min(...seen)
    expect(low).toBeLessThan(-0.3)
    expect(Math.max(...seen.slice(seen.indexOf(low)))).toBeGreaterThan(0.05)
    expect(seen.at(-1)).toBe(0)
  })
})

describe('what holds the soft motion back (PRO-1261)', () => {
  it('drops the pieces and the air when the governor steps down, and not while she moves', () => {
    expect(RATES.full).toMatchObject({ segments: true, breeze: true })
    expect(RATES.saving).toMatchObject({ segments: true, breeze: false })
    expect(RATES.low).toMatchObject({ segments: false, breeze: false })
    const soft = standing()
    const low = () => ({ ...swung(15 * DEGREE), allow: RATES.low })
    run(soft, 116, 100, () => swung(15 * DEGREE))
    run(soft, 232, 100, low)
    expect(soft.strands).toBeDefined()
    run(soft, 348, 3000, low)
    expect(soft.strands).toBeUndefined()
    expect(soft.cloth).toBeUndefined()
    expect(soft.breeze).toBeUndefined()
    expect(soft.worn).toEqual({ cuff: 0, lace: 0 })
  })

  it('does nothing while she is quiet, or with reduced motion', () => {
    for (const [soft, calm] of [[standing(), true], [standing({ reducedMotion: true }), false]] as const) {
      soft.sit()
      soft.turn(10 * DEGREE)
      run(soft, GUST_AT, 200, () => ({ calm, allow: RATES.full }))
      soft.pressHead(108, 40, 1, GUST_AT + 200)
      soft.sit()
      run(soft, GUST_AT + 216, 100, () => ({ calm, allow: RATES.full }))
      expect(soft.strands).toBeUndefined()
      expect(soft.breeze).toBeUndefined()
      expect(soft.cloth).toBeUndefined()
      expect(soft.press).toBeUndefined()
      expect(soft.seat).toBe(0)
      expect(soft.awake).toBe(false)
    }
  })

  it('can each be switched off, as the preview does', () => {
    const soft = createSoftBody()
    soft.switches.segments = soft.switches.breeze = soft.switches.touch = false
    run(soft, GUST_AT, 200, () => ({ allow: RATES.full }))
    soft.pressHead(108, 40, 1, GUST_AT + 200)
    expect(soft.strands).toBeUndefined()
    expect(soft.breeze).toBeUndefined()
    expect(soft.cloth).toBeUndefined()
    expect(soft.awake).toBe(false)
  })
})

describe('the soft skirt on the picture (PRO-1261)', () => {
  const extremes = [-1, 1].flatMap(puff => [-4, 4].flatMap(sway => [-0.8, 0.8].map((air) => {
    const turn = [1, -1, 1, -1, 1]
    return {
      puff,
      sway,
      hair: 0,
      soft: {
        puff: turn.map(sign => sign * puff),
        sway: turn.map(sign => sign * sway),
        frill: { puff: -puff, sway: -sway },
        apron: { puff: -puff, sway: -sway },
        bow: { puff, sway },
        breeze: turn.map(sign => sign * air),
      },
    }
  })))

  it('moves nothing above the bow or under the soles, turns no triangle over, and tears nothing', () => {
    for (const state of extremes) {
      const deform = createClothDeform(SKIRT, state, 1)!
      for (let x = 0; x <= 216; x += 3) {
        for (const y of [20, 100, SKIRT.sole, 300])
          expect(deform({ x, y })).toEqual({ x, y })
        for (let y = SKIRT.waist; y < SKIRT.sole; y += 1.5) {
          const here = deform({ x, y })
          const right = deform({ x: x + 0.01, y })
          const down = deform({ x, y: y + 0.01 })
          expect(((right.x - here.x) * (down.y - here.y) - (right.y - here.y) * (down.x - here.x)) / 0.0001).toBeGreaterThan(0.2)
          for (const next of [deform({ x: x + 1, y }), deform({ x, y: y + 1 })])
            expect(Math.hypot(next.x - here.x, next.y - here.y)).toBeLessThan(2.2)
        }
      }
    }
  })

  it('lifts one side of the hem more than the other while the wave runs', () => {
    const rest = { puff: 0, sway: 0 }
    const soft = { puff: [1, 0.8, 0.5, 0.2, 0], sway: [0, 0, 0, 0, 0], frill: rest, apron: rest, bow: rest, breeze: [0, 0, 0, 0, 0] }
    const deform = createClothDeform(SKIRT, { puff: 0, sway: 0, hair: 0, soft }, 1)!
    // Above the band of the frill, which lags on its own.
    const lift = (dx: number) => 220 - deform({ x: SKIRT.x + dx, y: 220 }).y
    expect(lift(-60)).toBeGreaterThan(lift(60) + 1)
  })
})
