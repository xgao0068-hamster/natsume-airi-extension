/**
 * The three poses of the air (PRO-1293). The flights run through `flight.ts` as on the desktop, and the places of
 * the models are those of the committed `pose-anchors.json`.
 */
import type { AirWrite } from './air-pose'
import type { FlightFrame, FlightInput } from './flight'
import type { AirPoseId, PoseId } from './pose'
import type { MotionState } from './pose-motion'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { HEAVY_FALL_SPEED } from '../../shared/performances'

import { AIR_FADE_MS, AIR_KEEP_MS, AIR_LIMITS, airChannels, airFadeMs, airInUse, airPoseOf, airPoseValues, ALIGN_MS, createAirMotion, createAlignment, landDepth, landShake, loadsAir, SHAKE_FROM, SHAKE_TO, TOSS_HOVER, wantedBodyPose } from './air-pose'
import { createFlight, LAND_HEAVY_MS, LAND_LIGHT_MS } from './flight'
import { clampPose } from './gesture'
import { AIR_POSE_IDS, PRELOAD_POSE_IDS } from './pose'
import { headOffsetOf, parsePoseAnchors } from './pose-anchors'
import { neutralPose } from './pose-motion'

const anchors = parsePoseAnchors(JSON.parse(readFileSync(new URL('../models/natsume/pose-anchors.json', import.meta.url), 'utf8')))

interface Seen {
  at: number
  frame: FlightFrame
  writes: Partial<Record<AirPoseId, AirWrite>>
}

/** Sends one motion message and steps the flight and the art at 60 frames a second for a while, as the scene does. */
function driver(drawn = true) {
  const flight = createFlight()
  const art = createAirMotion()
  let now = 1000
  flight.step(now)
  return {
    run(state: MotionState, input: FlightInput, ms: number): Seen[] {
      flight.set(state, now, { drawn, ...input })
      const seen: Seen[] = []
      for (const end = now + ms; now < end;) {
        now += 16
        const frame = flight.step(now)
        // A copy: the writes are kept by the art from one frame to the next.
        seen.push({ at: now, frame, writes: structuredClone(art.step(now, frame)) })
      }
      return seen
    },
  }
}

/** A throw to the right and up, to the top, down for `fallMs` no faster than the landing, and a landing at this speed. */
function thrown(fallMs = 600, speed = 900, drawn = true) {
  const t = driver(drawn)
  t.run('held', {}, 200)
  const rise = t.run('air', { vx: 300, vy: -1500 }, 400)
  const apex = t.run('air', { vx: 300, vy: -100 }, 700)
  const fall: Seen[] = []
  for (let ms = 0; ms < fallMs; ms += 50)
    fall.push(...t.run('air', { vx: 300, vy: Math.min(900, speed), eta: (fallMs - ms) / 1000 }, 50))
  const land = t.run('landing', { impact: { kind: 'land', vx: 0, vy: speed } }, speed >= 1600 ? LAND_HEAVY_MS : LAND_LIGHT_MS)
  return { t, rise, apex, fall, land }
}

const read = (seen: readonly Seen[], pose: AirPoseId, parameter: string): number[] =>
  seen.flatMap(({ writes }) => writes[pose]?.set[parameter] ?? [])

/** How often the values come to a new side. */
const sides = (values: readonly number[]): number => values.filter(value => Math.abs(value) > 0.5)
  .reduce((count, value, i, all) => count + (i > 0 && Math.sign(value) !== Math.sign(all[i - 1]!) ? 1 : 0), 0)

describe('which pose shows', () => {
  it('is the pose of the phase: up and at the top one, down another, and the landing the third', () => {
    expect((['rise', 'apex', 'fall', 'land'] as const).map(airPoseOf)).toEqual(['toss_up', 'toss_up', 'fall_flail', 'land_cushion'])
  })

  it('goes through the three over a throw, and keeps the landing while the body already stands', () => {
    const { rise, apex, fall, land } = thrown()
    const poses = (seen: Seen[]) => [...new Set(seen.map(({ frame }) => wantedBodyPose('air', undefined, true, frame)))]
    expect(poses(rise)).toEqual(['toss_up'])
    expect(poses(apex).at(0)).toBe('toss_up')
    expect(poses(fall)).toEqual(['fall_flail'])
    expect(land.slice(0, -1).every(({ frame }) => wantedBodyPose('standing', 'wave', true, frame) === 'land_cushion')).toBe(true)
  })

  it('does not change at a hit', () => {
    const t = driver()
    t.run('held', {}, 100)
    t.run('air', { vx: 1200, vy: 900 }, 300)
    const hit = t.run('air', { vx: -600, vy: 900, impact: { kind: 'wall', vx: 1200, vy: 900 } }, 200)
    expect(hit.every(({ frame }) => frame.phase === 'bump' && wantedBodyPose('air', undefined, true, frame) === 'fall_flail')).toBe(true)
  })

  it('is the carried or the sit pose at once when she is caught or seated', () => {
    const flight = { drawn: true, art: 'fall' as const }
    expect(wantedBodyPose('held', undefined, true, flight)).toBe('carry')
    expect(wantedBodyPose('sitting', undefined, true, flight)).toBe('sit')
  })

  it('is the make-do one, on the standing art, when the three were not there as she left the hand', () => {
    const { rise, fall, land } = thrown(600, 900, false)
    for (const { frame, writes } of [...rise, ...fall, ...land]) {
      expect(wantedBodyPose('air', undefined, true, frame)).toBe('standing')
      expect(writes).toEqual({})
    }
  })
})

describe('what is loaded', () => {
  it('is none of the three while she stands or sits, and none of them at the start', () => {
    for (const id of AIR_POSE_IDS)
      expect(PRELOAD_POSE_IDS).not.toContain(id)
    for (const state of ['standing', 'sitting', 'air', 'landing'] as const)
      expect(loadsAir(state, false), state).toBe(false)
  })

  it('is all three as she is picked up, unless she is calm, in a game, or moves little', () => {
    expect(loadsAir('held', false)).toBe(true)
    expect(loadsAir('held', true)).toBe(false)
  })

  it('is let go a while after she is back on her feet', () => {
    const over = { drawn: true, art: undefined }
    for (const state of ['held', 'air', 'landing'] as const)
      expect(airInUse(state, over, 'standing', false), state).toBe(true)
    expect(airInUse('standing', { drawn: true, art: 'land' }, 'land_cushion', false)).toBe(true)
    expect(airInUse('standing', over, 'standing', true)).toBe(true)
    expect(airInUse('standing', over, 'standing', false)).toBe(false)
    expect(airInUse('sitting', over, 'sit', false)).toBe(false)
    expect(AIR_KEEP_MS).toBeGreaterThanOrEqual(10_000)
  })
})

describe('the parameters of the art', () => {
  it('stay within -1 to 1, over soft and hard throws', () => {
    for (const [fallMs, speed] of [[200, 700], [2000, 2600]] as const) {
      const { rise, apex, fall, land } = thrown(fallMs, speed)
      for (const { writes } of [...rise, ...apex, ...fall, ...land]) {
        for (const write of Object.values(writes) as AirWrite[]) {
          for (const [parameter, value] of Object.entries(write.set))
            expect(Math.abs(value), parameter).toBeLessThanOrEqual(1)
          expect(write.headY).toBeLessThanOrEqual(0)
          expect(write.headY).toBeGreaterThanOrEqual(-0.95)
        }
      }
    }
  })

  it('leave the head no farther than the art can show', () => {
    expect(AIR_LIMITS).toEqual({ ParamAngleX: 20, ParamAngleY: 12, ParamAngleZ: 2, ParamBodyAngleZ: 3.5 })
    const values: Record<string, number> = { ParamAngleX: -30, ParamAngleY: 20, ParamAngleZ: 25, ParamBodyAngleZ: -8 }
    clampPose({ getParameterValueById: id => values[id]!, setParameterValueById: (id, value) => { values[id] = value } }, AIR_LIMITS)
    expect(values).toEqual({ ParamAngleX: -20, ParamAngleY: 12, ParamAngleZ: 2, ParamBodyAngleZ: -3.5 })
  })

  it('take from the face, the action, and the make-do pose nothing that the art draws', () => {
    expect(airChannels({ armL: 1, armR: 1, bodyX: 1, bodyY: 1, lean: 1, bodyZ: 0.4, headY: 0.2 })).toEqual({ bodyZ: 0.4, headY: 0.2 })
    const pose = { ...neutralPose(), bodyAngleX: 1, bodyAngleZ: 0.5, bodyLean: 1, armL: 1, armR: 1, bust: 1 }
    expect(airPoseValues(pose)).toEqual({ ...neutralPose(), bodyAngleZ: 0.5 })
  })

  it('pull the arms and the skirt back on the way up, and come to the pose of the top', () => {
    const { rise, apex } = thrown()
    expect(read(rise, 'toss_up', 'ParamTossArmSwing')[0]).toBeLessThan(0.1)
    expect(Math.max(...read(rise, 'toss_up', 'ParamTossArmSwing'))).toBeGreaterThan(0.95)
    expect(Math.max(...read(rise, 'toss_up', 'ParamTossSkirtDrag'))).toBeGreaterThan(0.95)
    const top = apex.at(-1)!.writes.toss_up!.set
    for (const [parameter, value] of Object.entries(TOSS_HOVER)) {
      if (parameter !== 'ParamHairEnd')
        expect(top[parameter], parameter).toBeCloseTo(value, 2)
    }
    // The ends of the hair then come down with the skirt.
    expect(top.ParamHairEnd!).toBeLessThan(TOSS_HOVER.ParamHairEnd!)
    const arms = read([...rise, ...apex], 'toss_up', 'ParamTossArmSwing')
    expect(Math.max(...arms.slice(1).map((value, i) => Math.abs(value - arms[i]!)))).toBeLessThan(0.3)
  })

  it('reach out once in a fall of 0.2 s, and keep flailing in one of 2 s, the two sides in turn', () => {
    const short = read(thrown(200).fall, 'fall_flail', 'ParamFallArmsFlail')
    expect(Math.max(...short)).toBeGreaterThan(0.85)
    expect(sides(short)).toBe(0)
    const long = thrown(2000).fall
    expect(sides(read(long, 'fall_flail', 'ParamFallArmsFlail'))).toBeGreaterThanOrEqual(5)
    expect(sides(read(long, 'fall_flail', 'ParamFallLegsKick'))).toBeGreaterThanOrEqual(2)
    const wind = read(long, 'fall_flail', 'ParamFallWindFloat')
    expect(Math.min(...wind)).toBeGreaterThanOrEqual(0.35)
    // Near the ground she flails less.
    expect(Math.max(...read(long.slice(-5), 'fall_flail', 'ParamFallArmsFlail').map(Math.abs))).toBeLessThan(0.75)
  })

  it('keeps the alternating kicks smaller than the arm flail, including the trailing ankles', () => {
    const { fall } = thrown(2000)
    for (const id of ['ParamFallLegsKick', 'ParamAnkleFollow']) {
      const kicks = read(fall, 'fall_flail', id)
      expect(Math.max(...kicks)).toBeGreaterThan(0.45)
      expect(Math.min(...kicks)).toBeLessThan(-0.45)
      expect(Math.max(...kicks.map(Math.abs))).toBeLessThanOrEqual(0.65)
    }
  })

  it('move the forearms and the toes a little after what they follow', () => {
    const art = createAirMotion()
    const frame = { art: 'fall' as const, drawn: true, air: { vy: 900, launchVy: -900 } }
    art.step(1000, frame)
    const early = structuredClone(art.step(1350, frame)).fall_flail!.set
    const late = art.step(1400, frame).fall_flail!.set
    // 3 and 5 frames of 60 a second.
    expect(late.ParamElbowFollow).toBeCloseTo(early.ParamFallArmsFlail!, 6)
    expect(art.step(1000 + 350 + 5 * 1000 / 60, frame).fall_flail!.set.ParamAnkleFollow).toBeCloseTo(early.ParamFallLegsKick!, 6)
  })

  it('crouch about a third of the way on a soft landing, all the way on a hard one, and stand up again', () => {
    expect(landDepth(300)).toBeCloseTo(0.3)
    expect(landDepth(2600)).toBe(1)
    for (const [speed, lowest] of [[500, -0.4], [2400, 1]] as const) {
      const { land } = thrown(600, speed)
      const axis = read(land.slice(0, -1), 'land_cushion', 'ParamLandCushion')
      expect(axis[0]).toBeLessThan(-0.9)
      expect(Math.max(...axis), `${speed}`).toBeCloseTo(lowest, 1)
      expect(axis.at(-1), `${speed}`).toBeCloseTo(-1, 1)
    }
  })

  it('start over at the next throw, with nothing left of the last one', () => {
    const { t } = thrown()
    t.run('standing', {}, 500)
    t.run('held', {}, 100)
    const again = t.run('air', { vx: 0, vy: -1500 }, 32)
    expect(again[0]!.writes.toss_up!.set.ParamTossArmSwing).toBe(0)
    expect(again[0]!.writes.toss_up!.set.ParamTossSkirtDrag).toBeCloseTo(0.2)
  })
})

describe('the shake of herself after a hard landing', () => {
  /** What the landing art gets at this share of a hard landing, at this speed. */
  const at = (share: number, speed: number) => createAirMotion().step(0, {
    art: 'land',
    drawn: true,
    air: { vy: 0, launchVy: -900, land: { sinceMs: share * LAND_HEAVY_MS, ms: LAND_HEAVY_MS, speed } },
  }).land_cushion!.set
  const shares = Array.from({ length: 501 }, (_, i) => i / 500)
  /** What the shake adds: just under the speed of a hard landing she goes as deep, and does not shake. */
  const added = (parameter: string) => shares.map(share => at(share, HEAVY_FALL_SPEED)[parameter]! - at(share, HEAVY_FALL_SPEED - 0.001)[parameter]!)
    .map(value => Math.abs(value) < 1e-4 ? 0 : value)
  const peaks = (values: number[]) => values.filter((value, i) => value > 0.02 && value > (values[i - 1] ?? 0) && value >= (values[i + 1] ?? 0))

  it.each(['ParamWristFollow', 'ParamHairEnd'])('moves %s out and back three times, each time less', (parameter) => {
    const found = peaks(added(parameter))
    expect(found).toHaveLength(3)
    expect(found[0]).toBeGreaterThan(0.25)
    expect(found[1]).toBeLessThan(found[0]!)
    expect(found[2]).toBeLessThan(found[1]!)
  })

  it('twists her waist to both sides in turn, each time less', () => {
    const twist = added('ParamHipTwist')
    const [right, left] = [peaks(twist), peaks(twist.map(value => -value))]
    expect(right).toHaveLength(3)
    expect(left).toHaveLength(3)
    for (const side of [right, left]) {
      expect(side[1]).toBeLessThan(side[0]!)
      expect(side[2]).toBeLessThan(side[1]!)
    }
    expect(Math.max(...right)).toBeGreaterThan(0.25)
  })

  it('is at the end of the landing only, and stays within -1 to 1', () => {
    for (const parameter of ['ParamHipTwist', 'ParamWristFollow', 'ParamHairEnd']) {
      expect(added(parameter).filter((_, i) => shares[i]! <= SHAKE_FROM || shares[i]! >= SHAKE_TO).every(value => value === 0), parameter).toBe(true)
      for (const share of shares)
        expect(Math.abs(at(share, 2600)[parameter]!), parameter).toBeLessThanOrEqual(1)
    }
    expect(landShake(0.3)).toEqual({ swing: 0, pulse: 0 })
  })
})

describe('the crossfade of a throw', () => {
  it('takes 50 ms at most for its four changes', () => {
    expect(AIR_FADE_MS).toBeLessThanOrEqual(50)
    for (const [from, to] of [['carry', 'toss_up'], ['toss_up', 'fall_flail'], ['fall_flail', 'land_cushion'], ['land_cushion', 'standing']] as const) {
      expect(airFadeMs(from, to, 90), `${from} ${to}`).toBe(AIR_FADE_MS)
      expect(airFadeMs(from, to, 30), `${from} ${to}`).toBe(30)
    }
  })

  it('leaves every other change its time', () => {
    for (const [from, to] of [['standing', 'carry'], ['fall_flail', 'carry'], ['carry', 'standing'], ['standing', 'wave'], ['standing', 'standing']] as const)
      expect(airFadeMs(from, to, 90), `${from} ${to}`).toBe(90)
    expect(airFadeMs(undefined, 'standing', 90)).toBe(90)
  })
})

describe('her place through the changes of model', () => {
  /** Where the middle of her body is in the canvas of the standing pose, in a pose moved by this much. */
  const center = (pose: PoseId, shift = { x: 0, y: 0 }) => {
    const [x, y] = anchors.bodyCenters[pose]!
    const [dx, dy] = headOffsetOf(anchors, pose)
    return { x: x - dx + shift.x, y: y - dy + shift.y }
  }

  it('keeps the middle of her body where it was at a change in the air, and then lets the art have its place', () => {
    for (const [from, to] of [['carry', 'toss_up'], ['toss_up', 'fall_flail'], ['fall_flail', 'toss_up'], ['fall_flail', 'carry'], ['standing', 'fall_flail']] as const) {
      const alignment = createAlignment()
      const start = alignment.begin(anchors, from, to, 0)
      expect(center(to, start).x, `${from} ${to}`).toBeCloseTo(center(from).x)
      expect(center(to, start).y, `${from} ${to}`).toBeCloseTo(center(from).y)
      // The table of the art: no change in the air is farther than this.
      expect(Math.abs(start.x)).toBeLessThanOrEqual(6)
      expect(Math.abs(start.y)).toBeLessThanOrEqual(75)
      const last = alignment.step(ALIGN_MS)!
      expect(Math.abs(last.x) + Math.abs(last.y)).toBe(0)
      expect(alignment.running).toBe(false)
      expect(alignment.step(ALIGN_MS + 16)).toBeUndefined()
    }
  })

  it('leaves her soles on the ground as she lands and as she stands up, and moves her to the side only', () => {
    expect(headOffsetOf(anchors, 'land_cushion')).toEqual([0, 0])
    for (const [from, to] of [['fall_flail', 'land_cushion'], ['toss_up', 'land_cushion'], ['land_cushion', 'standing']] as const) {
      const start = createAlignment().begin(anchors, from, to, 0)
      expect(start.y, `${from} ${to}`).toBe(0)
      expect(Math.abs(start.x), `${from} ${to}`).toBeLessThanOrEqual(6)
    }
  })

  it('does not jump when a change comes before the last one is over', () => {
    const alignment = createAlignment()
    alignment.begin(anchors, 'carry', 'toss_up', 0)
    const midway = alignment.step(ALIGN_MS / 3)!
    const next = alignment.begin(anchors, 'toss_up', 'fall_flail', ALIGN_MS / 3)
    expect(center('fall_flail', next).y).toBeCloseTo(center('toss_up', midway).y)
    const back = alignment.begin(anchors, 'fall_flail', 'carry', ALIGN_MS / 3)
    expect(center('carry', back).y).toBeCloseTo(center('toss_up', midway).y)
  })

  it('moves nothing at the other changes, or without the anchors', () => {
    expect(createAlignment().begin(anchors, 'standing', 'carry', 0)).toEqual({ x: 0, y: 0 })
    expect(createAlignment().begin(undefined, 'carry', 'toss_up', 0)).toEqual({ x: 0, y: 0 })
    expect(createAlignment().begin(anchors, 'sit', 'fall_flail', 0)).toEqual({ x: 0, y: 0 })
  })
})
