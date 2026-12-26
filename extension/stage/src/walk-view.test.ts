import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { WALK } from '../../body/walk'
import { Crossfader } from './crossfade'
import { createDeform, deformSpecOf, figureTransform, keepInWindow, transformPoint } from './figure-motion'
import { createMultiAngleSelector, parseMultiAngleManifest, runAngleTurn } from './multi-angle'
import { createWalkView, WALK_VIEW, walkFadeMs, writeWalkBody, writeWalkStep } from './walk-view'

function core(ids: string[]) {
  const values = new Map<string, number>()
  return {
    values,
    getParameterIndex: (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length),
    getParameterCount: () => ids.length,
    setParameterValueById: (id: string, value: number) => values.set(id, value),
    addParameterValueById: (id: string, value: number) => values.set(id, (values.get(id) ?? 0) + value),
  }
}

type View = ReturnType<typeof createWalkView>

/** The look in the loop at a frame of the step, when she has leaned into her walk toward `dir`. */
function leaningAt(phase: number, dir: -1 | 1 = 1, pace: 'usual' | 'hurry' | 'sleepy' = 'usual') {
  const view = createWalkView()
  view.set(dir, phase, 45, 0, { loop: true, pace, fromYawDeg: dir * 90 })
  for (let now = 0; now < WALK_VIEW.leanMs + 100; now += 10)
    view.step(now)
  return view.step(WALK_VIEW.leanMs + 100)
}

/** Runs the view from `from` to `to`, and gives each direction that it asks for in turn, with its time. */
function run(view: View, from: number, to: number, rest = 0) {
  const shown: Array<{ at: number, yaw: number | undefined }> = []
  for (let at = from; at <= to; at += 10) {
    const yaw = view.step(at, undefined, rest).yawDeg
    if (shown.length === 0 || shown[shown.length - 1]!.yaw !== yaw)
      shown.push({ at, yaw })
  }
  return shown
}

/** The look in the loop, or not, at a frame of the step, on a side that she has turned to. */
function lookAtStep(phase: number, loop: boolean, pace: 'usual' | 'hurry' | 'sleepy' = 'usual') {
  const view = createWalkView()
  view.set(1, phase, 45, 0, { loop, pace, fromYawDeg: 90 })
  return view.step(0)
}

/**
 * A walk to the right as the scene runs its turn, with a stand-in for the load of the three-quarter model: what
 * the walk asks for goes to the selector of the art, a direction shows when its model is there, and the
 * crossfader changes to it. It gives the changes, and for how long two models were on the screen.
 */
async function turnToRight(load34: () => Promise<void>, lateAt?: { at: number, arrive: () => void }) {
  const file = new URL('../models/natsume/standing/multi-angle-switch.json', import.meta.url)
  const manifest = parseMultiAngleManifest(JSON.parse(readFileSync(file, 'utf8')))
  const suite = { selector: createMultiAngleSelector(manifest) }
  const layers = new Map(manifest.angles.map(angle => [angle.yawDeg, { yawDeg: angle.yawDeg, visible: angle.yawDeg === 0, filters: undefined as unknown, deltaTime: 0 }]))
  const fader = new Crossfader({ opacity: 0, resolution: 1, destroy: () => {} })
  const view = createWalkView()
  const changes: Array<{ from: number, to: number, fadeMs: number }> = []
  let shown = layers.get(0)!
  let asked: number | undefined
  let twoMs = 0
  view.set(1, 0, 0, 0)
  for (let now = 0; now <= 1000; now += 10) {
    if (lateAt?.at === now)
      lateAt.arrive()
    const yaw = view.step(now, shown.yawDeg).yawDeg
    if (yaw !== asked) {
      asked = yaw
      const angle = suite.selector.update(yaw ?? 0)
      void runAngleTurn({
        suite,
        angle,
        scene: () => ({ generation: 0, suite }),
        shownAngle: () => manifest.angles.find(item => item.yawDeg === shown.yawDeg),
        onError: () => {},
        turn: async () => {
          if (Math.abs(angle.yawDeg) === 45)
            await load34()
          if (suite.selector.current !== angle || angle.yawDeg === shown.yawDeg)
            return
          const next = layers.get(angle.yawDeg)!
          const fadeMs = walkFadeMs(true, manifest.crossfadeMs, Math.abs(angle.yawDeg - shown.yawDeg))
          changes.push({ from: shown.yawDeg, to: angle.yawDeg, fadeMs })
          fader.start(next, [...layers.values()].filter(layer => layer.visible), fadeMs, 1)
          shown = next
        },
      })
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    if ([...layers.values()].filter(layer => layer.visible).length > 1)
      twoMs += 10
    fader.step(10)
  }
  return { changes, twoMs }
}

describe('the turn of a walk', () => {
  it('goes to her side through the three-quarter direction, before the first step', () => {
    expect(WALK_VIEW.leadMs).toBe(WALK.lead * 1000)
    for (const dir of [1, -1] as const) {
      const view = createWalkView()
      view.set(dir, 0, 0, 0)
      const turn = run(view, 0, 1000)
      expect(turn.map(step => step.yaw)).toEqual([dir * 45, dir * 90])
      expect(turn[1]!.at + WALK_VIEW.fadeMs).toBeLessThan(WALK_VIEW.leadMs)
      expect(view.turning).toBe(false)
    }
  })

  it('stands on her side a moment after a walk that came to its end, and turns back through the same way', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    run(view, 0, 1000)
    view.stop(1000, true)
    const back = run(view, 1000, 2000)
    expect(back.map(step => step.yaw)).toEqual([90, 45, undefined])
    expect(back[1]!.at - 1000).toBe(WALK_VIEW.settleMs)
    expect(view.turning).toBe(false)
  })

  it('turns back at once from a walk that was cut short, and keeps its frame until it is put to rest', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    run(view, 0, 1000)
    view.set(1, 0.3, 45, 1000, { loop: true })
    view.stop(1010, true)
    expect(view.step(1010)).toMatchObject({ yawDeg: 45, walking: false, phase: 0.3, loop: true })
    expect(view.turning).toBe(true)
    const side = core(['ParamWalkPhase', 'ParamWalkLoop'])
    writeWalkStep(side, view.step(1020))
    expect([...side.values]).toEqual([['ParamWalkPhase', 0.3], ['ParamWalkLoop', 1]])
    view.rest()
    writeWalkStep(side, view.step(1030))
    expect([...side.values]).toEqual([['ParamWalkPhase', 0], ['ParamWalkLoop', 0]])
  })

  it('turns round through the front, one direction at a time, before she steps off the other way', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    run(view, 0, 1000)
    view.stop(1000, true)
    view.set(-1, 0, 0, 1000)
    const turn = run(view, 1000, 2000)
    expect(turn.map(step => step.yaw)).toEqual([45, 0, -45, -90])
    expect(turn[3]!.at - 1000 + WALK_VIEW.fadeMs).toBeLessThan(WALK_VIEW.leadMs)
  })

  it('holds a direction from when it is on the screen, and does not wait for it without end', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    expect(view.step(0, 0).yawDeg).toBe(45)
    // The three-quarter model is still loading: the front is on the screen.
    expect(view.step(120, 0).yawDeg).toBe(45)
    expect(view.step(200, 45).yawDeg).toBe(45)
    expect(view.step(310, 45).yawDeg).toBe(45)
    expect(view.step(320, 45).yawDeg).toBe(90)

    const stuck = createWalkView()
    stuck.set(1, 0, 0, 0)
    stuck.step(0, 0)
    expect(stuck.step(WALK_VIEW.turnWaitMs - 10, 0).yawDeg).toBe(45)
    expect(stuck.step(WALK_VIEW.turnWaitMs, 0).yawDeg).toBe(90)
  })

  it('starts from a side that she shows already, and stays on it when she is to stand that way', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0, { fromYawDeg: 90 })
    expect(view.step(0).yawDeg).toBe(90)
    view.stop(500, true)
    expect(run(view, 500, 1500, 90).map(step => step.yaw)).toEqual([undefined])
  })

  it('goes straight to the front when something needs it at once, and that change is still a quick one', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    run(view, 0, 1000)
    view.stop(1000, true)
    view.finish(1010)
    expect(view.step(1010).yawDeg).toBeUndefined()
    expect(view.turning).toBe(true)
    view.step(1010 + WALK_VIEW.turnHoldMs)
    expect(view.turning).toBe(false)
  })

  it('counts a direction that is slow to show as part of the turn', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0, { fromYawDeg: 90 })
    view.step(0, 90)
    view.stop(500, true)
    view.step(500 + WALK_VIEW.settleMs, 90)
    view.step(800, 45)
    // The front is asked for, and the three-quarter model is still on the screen.
    expect(view.step(920, 45).yawDeg).toBeUndefined()
    expect(view.step(1100, 45).yawDeg).toBeUndefined()
    expect(view.turning).toBe(true)
  })

  it('ends at once when it is dropped', () => {
    const view = createWalkView()
    view.set(1, 0, 0, 0)
    view.step(0)
    view.drop()
    expect(view.step(10)).toMatchObject({ yawDeg: undefined, walking: false })
    expect(view.turning).toBe(false)
  })

  it('goes through the three-quarter model when it is there', async () => {
    const turn = await turnToRight(() => Promise.resolve())
    expect(turn.changes).toEqual([{ from: 0, to: 45, fadeMs: 0 }, { from: 45, to: 90, fadeMs: 0 }])
    expect(turn.twoMs).toBe(0)
  })

  it('cuts from the front to the side when the three-quarter model is late', async () => {
    let arrive = () => {}
    const loading = new Promise<void>((resolve) => { arrive = resolve })
    const turn = await turnToRight(() => loading, { at: 700, arrive: () => arrive() })
    expect(turn.changes).toEqual([{ from: 0, to: 90, fadeMs: 0 }])
    expect(turn.twoMs).toBe(0)
  })

  it('cuts from the front to the side when the three-quarter model does not load', async () => {
    const turn = await turnToRight(() => Promise.reject(new Error('no model')))
    expect(turn.changes).toEqual([{ from: 0, to: 90, fadeMs: 0 }])
    expect(turn.twoMs).toBe(0)
  })

  it('takes at most 50 ms for each of its changes', () => {
    expect(walkFadeMs(true, 90)).toBe(50)
    expect(walkFadeMs(true, 40)).toBe(40)
    expect(walkFadeMs(false, 90)).toBe(90)
  })
})

describe('the upper body in a walk', () => {
  it('is lowest where a foot comes down and highest where she stands on one', () => {
    for (const phase of [0.25, 0.75]) {
      for (const loop of [false, true])
        expect(lookAtStep(phase, loop).bodyY).toBeCloseTo(-WALK_VIEW.bounce, 6)
    }
    expect(lookAtStep(0.5, true).bodyY).toBeCloseTo(WALK_VIEW.bounce, 6)
    expect(lookAtStep(0, true).bodyY).toBeCloseTo(WALK_VIEW.bounce, 6)
    for (let phase = 0; phase < 1; phase += 0.01)
      expect(lookAtStep(phase, true).bodyY).toBeGreaterThanOrEqual(-WALK_VIEW.bounce - 1e-9)
  })

  it('is at rest with both feet together, and does not jump where the loop begins', () => {
    const still = lookAtStep(0, false)
    for (const value of [still.bodyY, still.headY, still.bodyZ, still.headZ])
      expect(value).toBeCloseTo(0, 6)
    const before = lookAtStep(0.5, false)
    const after = lookAtStep(0.5, true)
    expect(after.bodyY).toBeCloseTo(before.bodyY, 6)
    expect(after.headY).toBeCloseTo(before.headY, 6)
  })

  it('has the head a little behind, and rocks forward and back once on each step with the head against it', () => {
    const lowest = (key: 'bodyY' | 'headY') => {
      const phases = Array.from({ length: 50 }, (_, i) => i / 100)
      return phases.reduce((best, phase) => (lookAtStep(phase, true)[key] < lookAtStep(best, true)[key] ? phase : best), 0)
    }
    expect(lowest('headY')).toBeCloseTo(lowest('bodyY') + WALK_VIEW.headLag, 2)
    expect(lookAtStep(0.125, true).bodyZ).toBeCloseTo(WALK_VIEW.sway, 6)
    expect(lookAtStep(0.375, true).bodyZ).toBeCloseTo(-WALK_VIEW.sway, 6)
    expect(lookAtStep(0.125, true).headZ).toBeCloseTo(-WALK_VIEW.headCounter * WALK_VIEW.sway, 6)
  })

  it('moves the same on both steps of a cycle', () => {
    for (let phase = 0; phase < 0.5; phase += 0.01) {
      const near = leaningAt(phase)
      const far = leaningAt(phase + 0.5)
      for (const key of ['bodyY', 'bodyZ', 'headY', 'headZ', 'lean', 'bend'] as const)
        expect(far[key]).toBeCloseTo(near[key], 6)
    }
  })

  it('bends her over her feet so that her head is about 34 canvas pixels forward, and 4 to each side of that', () => {
    // A figure as tall as the art, in canvas pixels, with its feet at the bottom.
    const spec = deformSpecOf('feet', { x: 0, y: 0, width: 1000, height: 2526 }, undefined)
    const head = (phase: number, dir: -1 | 1, pace: 'usual' | 'hurry' | 'sleepy' = 'usual') =>
      createDeform(spec, leaningAt(phase, dir, pace).bend * Math.PI / 180)!({ x: 500, y: 0 }).x - 500
    for (const dir of [1, -1] as const) {
      expect(Math.abs(head(0, dir) - dir * WALK_VIEW.leanHeadPx)).toBeLessThan(1)
      expect(Math.abs(head(0.125, dir) - dir * (WALK_VIEW.leanHeadPx + WALK_VIEW.stepHeadPx))).toBeLessThan(1)
      expect(Math.abs(head(0.375, dir) - dir * (WALK_VIEW.leanHeadPx - WALK_VIEW.stepHeadPx))).toBeLessThan(1)
    }
    expect(head(0, 1, 'hurry')).toBeGreaterThan(head(0, 1))
    expect(head(0, 1, 'sleepy')).toBeLessThan(head(0, 1))
  })

  it('does not move her feet with the bend, and her window does not slide her for it', () => {
    const window = { width: 216, height: 312 }
    const body = { x: 38, y: 54, width: 140, height: 256 }
    const spec = deformSpecOf('feet', body, undefined)
    const pivot = { x: 108, y: 310 }
    const bend = leaningAt(0.125, 1, 'hurry').bend
    const transform = keepInWindow(figureTransform({ bend }, window.height, 'feet', body.width, body.height), pivot, body, window, { spec })
    const deform = createDeform(spec, transform.bend)!
    for (const x of [70, 108, 150]) {
      // The soles, and up to a tenth of her height over them.
      for (const y of [310, 300, 285]) {
        const moved = transformPoint(transform, pivot, deform({ x, y }))
        expect(moved.x).toBeCloseTo(x, 6)
        expect(moved.y).toBeCloseTo(y, 6)
      }
    }
  })

  it('moves more in a hurry and less when sleepy', () => {
    const size = (pace: 'usual' | 'hurry' | 'sleepy') => Math.abs(lookAtStep(0.25, true, pace).bodyY)
    expect(size('hurry')).toBeGreaterThan(size('usual'))
    expect(size('sleepy')).toBeLessThan(size('usual'))
  })

  it('leans the way that she goes once she has turned, and comes back upright after', () => {
    for (const dir of [1, -1] as const) {
      const view = createWalkView()
      view.set(dir, 0, 0, 0)
      view.step(0)
      expect(view.step(110).lean).toBe(0)
      run(view, 120, 800)
      expect(view.step(800).lean).toBeCloseTo(dir * WALK_VIEW.lean, 6)
      view.stop(800, true)
      run(view, 800, 1400)
      expect(view.step(1400).lean).toBeCloseTo(0, 6)
    }
  })

  it('moves her weight after the turn and before the first step', () => {
    const view = createWalkView()
    view.set(-1, 0, 0, 1000)
    expect(view.step(1000).weight).toBe(0)
    expect(view.step(1120)).toMatchObject({ yawDeg: -90, weight: 0 })
    expect(view.step(1310).weight).toBeCloseTo(-1, 6)
    expect(view.step(1000 + WALK_VIEW.leadMs).weight).toBe(0)
  })

  it('only steps and turns with reduced motion', () => {
    const view = createWalkView({ reducedMotion: true })
    view.set(1, 0.25, 45, 0, { loop: true })
    const yaws = run(view, 0, 600).map(step => step.yaw)
    expect(yaws).toEqual([45, 90])
    const look = view.step(600)
    expect(look).toMatchObject({ phase: 0.25, loop: true })
    for (const value of [look.weight, look.bodyY, look.bodyZ, look.headY, look.headZ, look.lean, look.bend, look.bendBase])
      expect(value).toBeCloseTo(0, 6)
  })

  it('moves only a side with its steps, and every direction with what is left of the lean', () => {
    const look = { ...lookAtStep(0.125, true), lean: 2 }
    const side = core(['ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamAngleY', 'ParamAngleZ'])
    writeWalkBody(side, look, true)
    expect(side.values.get('ParamBodyAngleY')).toBe(look.bodyY)
    expect(side.values.get('ParamBodyAngleZ')).toBe(2 + look.bodyZ)
    expect(side.values.get('ParamAngleY')).toBe(look.headY)
    expect(side.values.get('ParamAngleZ')).toBe(look.headZ)
    const front = core(['ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamAngleY', 'ParamAngleZ'])
    writeWalkBody(front, look, false)
    expect([...front.values]).toEqual([['ParamBodyAngleZ', 2]])
  })
})

describe('the look of a walk', () => {
  it('shows the frame of the step that the body says, and does not go on by itself', () => {
    const view = createWalkView()
    view.set(1, 0.125, 45, 0, { fromYawDeg: 90 })
    expect(view.step(5000)).toMatchObject({ yawDeg: 90, phase: 0.125, loop: false, speed: 45 })
    expect(view.step(9000).phase).toBe(0.125)
  })

  it('wobbles a little after a walk that she ended, and not after one that was cut', () => {
    const view = createWalkView()
    view.set(1, 0.5, 45, 0)
    view.stop(1000, true)
    const look = view.step(1000 + WALK_VIEW.wobblePeriodMs / 4)
    expect(look).toMatchObject({ walking: false, speed: 0 })
    expect(Math.abs(look.tilt)).toBeGreaterThan(0.5)
    expect(view.step(1000 + WALK_VIEW.wobbleMs).tilt).toBe(0)
    view.set(1, 0, 0, 3000)
    view.stop(3500, false)
    expect(view.step(3600).tilt).toBe(0)
  })

  it('writes to a model only what it has: art without the loop walks as before', () => {
    const view = createWalkView()
    view.set(1, 0.6, 45, 0, { loop: true })
    const old = core(['ParamWalkPhase', 'ParamWeightShift'])
    writeWalkStep(old, view.step(100))
    expect([...old.values.keys()]).toEqual(['ParamWalkPhase', 'ParamWeightShift'])
    const front = core(['ParamAngleX'])
    writeWalkStep(front, view.step(100))
    writeWalkBody(front, view.step(100), false)
    expect(front.values.size).toBe(0)
  })
})
