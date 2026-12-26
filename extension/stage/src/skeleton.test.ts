import type { Performance } from '../../main/triggers'
import type { BreathFrame } from './breath'
import type { BodyValues, Point, Support } from './figure-motion'
import type { ChannelValues } from './performance-data'
import type { StandingHands } from './standing-hands'
import type { WalkLook } from './walk-view'

import { describe, expect, it } from 'vitest'

import { Accompany } from '../../main/life/accompany'
import { DAILY_SCENES, NAP_SCENE, skyScene, sulkScene, WAKE_SCENE, WAKE_SHORT_SCENE } from '../../main/life/scenes'
import { FakeClock } from '../../main/test-support'
import { TRIGGERS } from '../../main/triggers'
import { ACCOMPANY_ACTS, ACTION_MS, ACTION_NAMES, FACE_NAMES, GROOVE_MOVES } from '../../shared/performances'
import { createBreath, writeBreath } from './breath'
import { createDeform, deformSpecOf, figureTransform, partOfMesh, pivotOf, shiftAngle, transformPoint } from './figure-motion'
import fixture from './fixtures/shift.json'
import { createFlight } from './flight'
import { createGroove } from './groove'
import { createHeadLimits } from './head-limits'
import { apply } from './mesh-deform'
import { createPerformer, writePerformance } from './performer'
import { dressDeform, measureSkeleton, supportBody } from './skeleton'
import { coverLimits } from './standing-hands'
import { createWalkView, writeWalkBody, writeWalkStep } from './walk-view'

const dt = 1000 / 60
const rect = { x: 43, y: 49, width: 130, height: 261 }
const matrix = { a: 211, b: 0, c: 0, d: -211, tx: 108, ty: 179 }
const geometry = { sit: { seatY: 247, bottom: 306 }, grip: { x: 108, y: 163 } }
const meshes = ['LegwearL', 'LegwearR', 'Bottomwear', 'Topwear', 'Topwear2', 'Face']
const axis = ([a, b]: Point[]) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI
const length = (p: Point[][]) => Math.hypot(...(['x', 'y'] as const).map(k => p[3][0][k] + p[3][1][k] - p[4][0][k] - p[4][1][k]))

// Use the two signed endpoint samples of each actual model parameter. This
// approximates simultaneous controls without loading Cubism in the test run.
function rig(support: Support = 'feet') {
  const pose = support === 'seat' ? 'sit' : 'standing'
  const { rest, samples } = fixture[pose]
  const ids = [...new Set(samples.map(s => s.id))]
  const values = new Map<string, number>()
  const get = (id: string) => values.get(id) ?? 0
  const high = ids.map(id => Math.max(0, ...samples.filter(s => s.id === id).map(s => s.value)))
  const low = ids.map(id => Math.min(0, ...samples.filter(s => s.id === id).map(s => s.value)))
  const vertices = meshes.map((_, i) => Float32Array.from(rest.slice(4 * i, 4 * i + 4), (v, j) => v / (j % 2 ? -1e6 : 1e6)))
  const core = {
    getDrawableCount: () => meshes.length,
    getDrawableId: (i: number) => 'ArtMesh' + meshes[i],
    getDrawableVertices: (i: number) => vertices[i],
    getParameterCount: () => ids.length,
    getParameterIndex: (id: string) => ids.indexOf(id),
    getParameterMaximumValue: (i: number) => high[i],
    getParameterMinimumValue: (i: number) => low[i],
    getParameterDefaultValue: () => 0,
    getParameterValueById: get,
    setParameterValueById: (id: string, v: number) => values.set(id, v),
    addParameterValueById: (id: string, v: number) => values.set(id, get(id) + v),
  }
  const actor = createPerformer({ random: () => 0.5 })
  actor.setStance(pose)
  actor.step(0)
  const withoutTransfer = createHeadLimits()
  let expressionRoll = 0
  const reference = {
    getParameterValueById: (id: string) => id === 'ParamAngleZ' ? get(id) : 0,
    setParameterValueById(id: string, value: number) {
      if (id === 'ParamAngleZ')
        expressionRoll = value
    },
  }
  const skeleton = measureSkeleton(core, pose, true)
  const neutral = vertices.map(v => [apply(matrix, v[0], v[1]), apply(matrix, v[2], v[3])])
  const pivot = pivotOf(support, rect, geometry)
  const spec = deformSpecOf(support, rect, geometry)
  const parts = meshes.map((_, i) => partOfMesh(core.getDrawableId(i), pose))
  const peaks = { legs: 0, waist: 0, spine: 0, length: 0, neck: 0, roll: 0 }
  function frame(at: number, body: BodyValues, channels: ChannelValues, balance: boolean, layers: { breath?: BreathFrame, walk?: WalkLook, hands?: StandingHands } = {}) {
    const { breath, walk, hands } = layers
    const limits = hands && coverLimits(hands)
    values.clear()
    writePerformance(core, channels, false)
    if (breath)
      writeBreath(core, breath)
    withoutTransfer(reference, at, limits)
    actor.limitPose(core, at, limits, balance ? (pose === 'sit' ? shiftAngle(body.shift ?? 0, true) : 0) : undefined)
    if (walk) {
      writeWalkBody(core, walk, true)
      writeWalkStep(core, walk)
    }
    const raw = rest.slice()
    for (const { id, value, delta } of samples) {
      const weight = Math.min(1, get(id) / value)
      if (weight > 0) {
        for (let j = 0; j < raw.length; j++)
          raw[j] += weight * delta[j]
      }
    }
    for (let j = 0; j < raw.length; j++)
      vertices[j >> 2][j % 4] = raw[j] / (j % 2 ? -1e6 : 1e6)
    const layer = skeleton(matrix, undefined)
    const offsets = supportBody(body, support, actor.deepDip)
    const f = figureTransform(offsets, 312, support, rect.width, rect.height)
    const deform = createDeform(spec, f.bend, f.dip, f.sway, f.shift)
    const transfer = support === 'feet' && !f.sway && !f.bend ? deform?.arm?.({ x: 0, y: 0 }) : undefined
    const draw = dressDeform(parts, deform, undefined, transfer)
    const points = vertices.map((v, i) => {
      const local = layer?.(i)
      const move = draw?.forMesh?.(i)
      return [0, 1].map((j) => {
        const p = apply(matrix, v[j * 2], v[j * 2 + 1])
        const q = local ? local(p, j) : p
        const drawn = move ? move(q) : q
        return transformPoint(f, pivot, transfer ? { x: drawn.x + transfer.x, y: drawn.y + transfer.y } : drawn)
      })
    })
    const [left, right, hip, lower, upper, head] = points.map((p, i) => axis(p) - axis(neutral[i]))
    peaks.legs = Math.max(peaks.legs, Math.abs(left - hip), Math.abs(right - hip))
    peaks.waist = Math.max(peaks.waist, Math.abs(hip - lower))
    peaks.spine = Math.max(peaks.spine, Math.abs(lower - upper))
    peaks.length = Math.max(peaks.length, Math.abs(length(points) / length(neutral) - 1))
    // Subtract only the intentional tilt, including the tail of its easing.
    // Check every frame of the transfer, even during a wink or a hiccup.
    if (balance) {
      peaks.neck = Math.max(peaks.neck, Math.abs(head - expressionRoll - upper))
      peaks.roll = Math.max(peaks.roll, Math.abs(head - expressionRoll))
    }
    // The bow moves with the rigid bodice, including its translation from yaw.
    return (points[4][0].x + points[4][1].x) / 2
  }
  function check() {
    expect(peaks.spine, 'lower to upper torso').toBeLessThanOrEqual(0.5)
    expect(peaks.length, 'torso length').toBeLessThan(0.01)
    expect(peaks.waist, 'hip to torso').toBeLessThanOrEqual(3)
    if (support === 'feet' || support === 'seat')
      expect(peaks.legs, 'shin to hip').toBeLessThanOrEqual(6.5)
    expect(peaks.neck, 'torso to head').toBeLessThanOrEqual(support === 'seat' ? 4.6 : 3)
    expect(peaks.roll, 'head in the window').toBeLessThanOrEqual(2)
  }
  return { actor, frame, check }
}

function play(steps: readonly (Performance & { ms: number })[]) {
  const { actor, frame, check } = rig()
  let at = 0
  for (const { action, face, ms, intensity } of steps) {
    if (action)
      actor.play(action, at)
    if (face)
      actor.setFace(face, at, { intensity, holdMs: ms })
    for (const end = at + ms; at < end; at += dt) {
      const { body, values, hands } = actor.step(at)
      frame(at, body, values, body.shift !== undefined, { hands })
    }
  }
  check()
}

describe('joint angles and torso length after model parameters (PRO-1492)', () => {
  it.each(ACTION_NAMES)('action or gesture %s', action => play([{ action, ms: ACTION_MS[action] + 600 }]))
  it.each(FACE_NAMES)('expression %s', face => play([{ face, ms: 2500 }]))
  it.each([...DAILY_SCENES, sulkScene(1), skyScene(-1, 3000), NAP_SCENE, WAKE_SCENE, WAKE_SHORT_SCENE])('scene $name', scene => play(scene.steps))
  it.each(['tapHead', 'tapBody', 'tapStreak3', 'tapStreak5', 'rub'] as const)('touch %s', (name) => {
    for (const p of TRIGGERS[name].candidates)
      play([{ ...p, ms: 3000 }])
  })

  it.each(ACCOMPANY_ACTS)('accompany %s', (name) => {
    const clock = new FakeClock()
    const steps: Array<Performance & { ms: number }> = []
    const noop = () => {}
    const accompany = new Accompany({
      clock, guard: (_, fn) => fn, random: () => 0.5, still: () => false, osuStill: () => false,
      sitting: () => false, inward: () => -1, groove: noop, listenBeats: noop, keepBeat: noop,
      playing: noop, facing: noop, glance: noop, bubble: noop, hideBubble: noop, goHome: noop,
      perform: p => steps.push({ ...p, ms: p.action ? ACTION_MS[p.action] : 2000 }),
    })
    accompany.demo(name)
    clock.advance(8000)
    play(steps.length ? steps : [{ ms: 1000 }])
  })

  it.each(GROOVE_MOVES)('every beat of %s', (move) => {
    for (const energy of ['quiet', 'normal', 'lively'] as const) {
      const { frame, check } = rig(move === 'seat' ? 'seat' : 'feet')
      const groove = createGroove()
      groove.set({ move, level: 1, relax: 0, energy })
      for (let at = 0; at < 8000; at += dt) {
        groove.sync({ in: 1000 - at % 1000, period: 500, accent: 0, size: 1 }, at)
        const { body, values } = groove.step(at)
        frame(at, body, values, true)
      }
      check()
    }
  })

  it.each([
    ['sway', 'quiet', 8, 'feet'], ['sway', 'normal', 13, 'feet'], ['step', 'lively', 18, 'feet'],
    ['tap', 'normal', 9, 'feet'], ['shoulder', 'normal', 8, 'feet'],
    ['seat', 'normal', 11, 'seat'], ['seat', 'quiet', 11, 'seat'],
    ['shoulder', 'lively', 11, 'seat'], ['sway', 'normal', 11, 'seat'],
  ] as const)('moves the bow through the design window for %s at %s energy (%i px, %s)', (move, energy, span, support) => {
    const groove = createGroove()
    groove.set({ move, level: 1, relax: 0, energy })
    const spec = deformSpecOf(support, rect, geometry)
    const pivot = pivotOf(support, rect, geometry)
    const bow = { x: pivot.x, y: 172 }
    const xs: number[] = []
    for (let at = 0; at < 8000; at += dt) {
      groove.sync({ in: 1000 - at % 1000, period: 500, accent: 0.2, size: 1 }, at)
      const { body } = groove.step(at, false, support === 'seat')
      const f = figureTransform(body, 312, support, rect.width, rect.height)
      const draw = createDeform(spec, f.bend, f.dip, f.sway, f.shift)
      xs.push(transformPoint(f, pivot, draw?.(bow) ?? bow).x)
    }
    const travel = Math.max(...xs) - Math.min(...xs)
    expect(travel).toBeGreaterThanOrEqual(Math.max(7, span - 2))
    expect(travel).toBeLessThanOrEqual(span + 2)
  })

  it.each([
    ['sway', 18], ['stepDance', 18], ['squirm', 13], ['dizzySway', 13], ['lookAround', 11], ['wave', 8],
  ] as const)('moves the bodice across the design window in %s (about %i px)', (name, span) => {
    const { actor, frame, check } = rig()
    actor.play(name, 0)
    const xs: number[] = []
    for (let at = 0; at < ACTION_MS[name] + 600; at += dt) {
      const { body, values, hands } = actor.step(at)
      xs.push(frame(at, body, values, body.shift !== undefined, { hands }))
    }
    check()
    const travel = Math.max(...xs) - Math.min(...xs)
    expect(travel).toBeGreaterThanOrEqual(span - 2)
    expect(travel).toBeLessThanOrEqual(span + 2)
  })

  it('transfers weight through two idle breath cycles', () => {
    const { frame, check } = rig()
    const breath = createBreath({ random: () => 0.5 })
    for (let at = 0; at < 50000; at += dt) {
      const b = breath.step(at, { face: undefined, mayShift: true })
      frame(at, { shift: b?.shift }, {}, true, { breath: b })
    }
    check()
  })

  it.each([-1, 1] as const)('walks, turns and settles toward %s', (dir) => {
    const { frame, check } = rig()
    const walk = createWalkView()
    for (let i = 0; i < 210; i++) {
      const at = i * dt
      if (i < 120)
        walk.set(dir, i % 40 / 40, 45, at, { loop: true, fromYawDeg: 0 })
      if (i === 120)
        walk.finish(at)
      const look = walk.step(at)
      frame(at, { tilt: look.tilt, bend: look.bend }, {}, false, { walk: look })
    }
    check()
  })

  it.each(['feet', 'seat', 'grip'] as const)('stands, sits, swings or hangs from %s', (support) => {
    const { frame, check } = rig(support)
    for (let at = 0; at < 5000; at += dt) {
      const phase = Math.sin(at / 500)
      frame(at, { tilt: support === 'feet' ? 0 : phase * 12, shift: 1.5 * phase }, { lean: phase, bodyY: 0.1 * phase }, false)
    }
    check()
  })

  it.each([
    ['short', 200, -600], ['high', 120, -1800], ['drop', 0, 0], ['soft', 0, 500],
    ['hard', 0, 2200], ['wall', 2800, -900], ['caught', 300, -1400], ['cross', 3600, -1100],
    ['roof', 250, -2600], ['slide', 1000, -200], ['seat', 0, 100], ['off the seat', 0, 1200],
  ] as const)('flight and recovery: %s', (name, vx, vy) => {
    const flight = createFlight()
    const landing = rig()
    const air = rig('air')
    const down = rig(name === 'caught' ? 'grip' : name === 'seat' ? 'seat' : 'feet')
    flight.set('air', 0, { vx, vy })
    for (let i = 0; i < 120; i++) {
      const at = i * dt
      if (i === 15 && (name === 'wall' || name === 'roof'))
        flight.set('air', at, { vx: -vx, vy: 300, impact: { kind: name === 'wall' ? 'wall' : 'ceiling', vx, vy } })
      if (i === 42)
        flight.set(name === 'caught' ? 'held' : 'landing', at, { impact: { kind: 'land', vx, vy: Math.abs(vy) } })
      if (i === 60)
        flight.set(name === 'seat' ? 'sitting' : 'standing', at, {})
      const f = flight.step(at)
      const model = f.airborne ? air : i < 60 && name !== 'caught' ? landing : down
      model.frame(at, f.body, f.values, false)
    }
    landing.check()
    air.check()
    down.check()
  })

  it('leaves shoes planted while a dip carries the belt and hem past the legs', () => {
    const figure = createDeform(deformSpecOf('feet', rect, geometry), 0, 11, 0, 0.045)!
    const transfer = figure.arm!({ x: 0, y: 0 })
    const draw = dressDeform(['shoe', 'leg', 'torso', undefined], figure, p => ({ x: p.x + 2, y: p.y }), transfer)!
    const at = (i: number, p: Point) => {
      const q = draw.forMesh!(i)?.(p) ?? p
      return { x: q.x + transfer.x, y: q.y + transfer.y }
    }
    expect(at(0, { x: 100, y: 310 })).toEqual({ x: 100, y: 310 })
    expect(at(1, { x: 108, y: 250 }).x).toBeGreaterThan(108)
    expect(at(2, { x: 108, y: 186 })).toEqual({ x: 108 + transfer.x, y: 197 })
    expect(at(3, { x: 108, y: 265 })).toEqual({ x: 110 + transfer.x, y: 276 })
  })

  it('swings both tiles of a free leg together while the dress stays separate', () => {
    const ids = ['ArtMesh_dress_0_0', 'ArtMesh_legL_0_0', 'ArtMesh_legL_1_0']
    const v = [new Float32Array([0, 0]), new Float32Array([0.05, -0.3, 0.05, -0.4]), new Float32Array([0.05, -0.4, 0.05, -0.5])]
    const skeleton = measureSkeleton({ getDrawableCount: () => 3, getDrawableId: i => ids[i], getDrawableVertices: i => v[i] }, 'fall_flail', true)
    v[2][2] += 0.1
    const layer = skeleton(matrix, undefined)!
    const at = (i: number, j: number) => layer(i)!(apply(matrix, v[i][j * 2], v[i][j * 2 + 1]), j)
    expect(at(1, 1)).toEqual(at(2, 0))
    expect(at(1, 0).x).toBeGreaterThan(matrix.tx + 0.05 * matrix.a)
    expect(Math.hypot(at(1, 0).x - at(2, 1).x, at(1, 0).y - at(2, 1).y)).toBeCloseTo(0.2 * matrix.a, 4)
  })
})
