import type { GrooveMove } from '../../shared/performances'
import type { BodyPart, BodyValues, Point, Support } from './figure-motion'
import type { FlightInput } from './flight'
import type { MotionState } from './pose-motion'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES, GROOVE_MOVES } from '../../shared/performances'
import {
  createDeform,
  deformSpecOf,
  DESIGN_SIZE,
  figureTransform,
  IDENTITY,
  isStill,
  keepInWindow,
  partDeform,
  partOfMesh,
  pivotOf,
  transformPoint,
} from './figure-motion'
import { createFlight } from './flight'
import { createGroove } from './groove'
import { createPerformer } from './performer'

/** The drawn body in her window of 216 by 312 points, and the seat line and the grip point in it. */
const BODY = { x: 43.2, y: 49, width: 129.6, height: 261 }
const POSES = { sit: { seatY: 247, bottom: 306 }, grip: { x: 108, y: 163 } }
const FRAME_MS = 1000 / 60
/** No two points of one part may come closer or go apart by more than this share. */
const STRETCH = 0.01
/** Points nearer to each other than this are not compared, in points of the window. */
const NEAR = 8

/**
 * Points of one part: from `left` to `right` of her middle, and from `low` to `high` over her soles as shares
 * of her height, where the meshes of the front model are.
 */
function points(left: number, right: number, low: number, high: number): Point[] {
  return [0, 1, 2, 3].flatMap(i => [0, 1, 2, 3, 4].map(j => ({
    x: 108 + left + (right - left) * i / 3,
    y: BODY.y + BODY.height * (1 - (low + (high - low) * j / 4)),
  })))
}

/** The belt, the cloth, and the hair are not here: they may give. */
const PARTS: ReadonlyArray<{ name: string, part: BodyPart | undefined, points: Point[] }> = [
  { name: 'head', part: undefined, points: points(-36, 36, 0.6, 0.98) },
  { name: 'torso', part: undefined, points: points(-24, 24, 0.47, 0.57) },
  { name: 'left arm', part: 'arm', points: points(-32, -16, 0.32, 0.565) },
  { name: 'right arm', part: 'arm', points: points(16, 32, 0.32, 0.565) },
  { name: 'legs', part: 'leg', points: points(-16, 16, 0.07, 0.25) },
  { name: 'shoes', part: 'shoe', points: points(-17, 17, 0, 0.065) },
]

/** The most that a part of her changes its shape in one frame of the body `offsets`, composed as the scene does it. */
function stretch(offsets: BodyValues, support: Support): { share: number, part: string } {
  const rect = support === 'seat' ? { ...BODY, height: POSES.sit.bottom - BODY.y } : BODY
  const pivot = pivotOf(support, rect, POSES)
  const spec = deformSpecOf(support, rect, POSES)
  const wanted = figureTransform(offsets, DESIGN_SIZE.height, support, rect.width, rect.height)
  const transform = isStill(wanted) ? IDENTITY : keepInWindow(wanted, pivot, rect, DESIGN_SIZE, { spec, free: support === 'air', pinned: support === 'grip' })
  const deform = createDeform(spec, transform.bend, transform.dip, transform.sway, transform.shift)
  let worst = { share: 0, part: '' }
  for (const { name, part, points: rest } of PARTS) {
    const move = deform && partDeform(deform, part)
    const now = rest.map(point => transformPoint(transform, pivot, move ? move(point) : point))
    for (let a = 0; a < rest.length; a += 1) {
      for (let b = a + 1; b < rest.length; b += 1) {
        const before = Math.hypot(rest[a]!.x - rest[b]!.x, rest[a]!.y - rest[b]!.y)
        if (before < NEAR)
          continue
        const share = Math.abs(Math.hypot(now[a]!.x - now[b]!.x, now[a]!.y - now[b]!.y) / before - 1)
        if (share > worst.share)
          worst = { share, part: name }
      }
    }
  }
  return worst
}

/** The worst of all frames of one motion. */
function worstOf(frames: ReadonlyArray<{ body: BodyValues, support: Support }>): { share: number, part: string } {
  return frames.map(frame => stretch(frame.body, frame.support)).reduce((most, next) => next.share > most.share ? next : most)
}

function expectRigid(frames: ReadonlyArray<{ body: BodyValues, support: Support }>): void {
  const { share, part } = worstOf(frames)
  expect(share, part).toBeLessThanOrEqual(STRETCH)
}

describe('her bones do not give (PRO-1345)', () => {
  it.each(ACTION_NAMES)('%s: keeps the shape of every part in every frame, standing and on the seat', (name) => {
    for (const [stance, support] of [['standing', 'feet'], ['sit', 'seat']] as const) {
      for (const random of [0, 0.999]) {
        const performer = createPerformer({ random: () => random })
        performer.step(0)
        performer.setStance(stance)
        performer.play(name, 0)
        const frames = []
        for (let at = FRAME_MS; at <= ACTION_MS[name] * 1.2 + 600; at += FRAME_MS)
          frames.push({ body: performer.step(at).body, support })
        expectRigid(frames)
      }
    }
  })

  it.each(GROOVE_MOVES)('%s to music: keeps the shape of every part', (move: GrooveMove) => {
    const groove = createGroove()
    groove.set({ move, level: 1, relax: 0 })
    const frames = []
    for (let at = 0; at <= 8000; at += FRAME_MS) {
      // A steady beat at 120 a minute, every second one strong: with no beat she does not move.
      const period = 60_000 / 120
      groove.sync({ in: 2 * period - at % (2 * period), period, accent: 0, size: 1 }, at)
      frames.push({ body: groove.step(at).body, support: (move === 'seat' ? 'seat' : 'feet') as Support })
    }
    expectRigid(frames)
  })

  type Leg = readonly [state: MotionState, ms: number, input: FlightInput]
  const FLIGHTS: ReadonlyArray<readonly [name: string, legs: readonly Leg[]]> = [
    ['a throw, a fall, and a hard landing', [['held', 200, {}], ['air', 900, { vx: 900, vy: -1400 }], ['air', 500, { vx: 600, vy: 1900 }], ['landing', 100, { impact: { kind: 'land', vx: 0, vy: 2400 } }], ['standing', 1500, {}]]],
    ['a soft landing', [['air', 500, { vx: 0, vy: 500 }], ['landing', 700, { impact: { kind: 'land', vx: 0, vy: 500 } }]]],
    ['a hit on a wall', [['air', 300, { vx: 1600, vy: 0 }], ['air', 500, { vx: -1600, vy: 200, impact: { kind: 'wall', vx: 1600, vy: 0 } }]]],
    ['a hit on a ceiling', [['air', 300, { vx: 100, vy: -1600 }], ['air', 500, { vx: 100, vy: 300, impact: { kind: 'ceiling', vx: 0, vy: -1600 } }]]],
    ['a landing onto the seat', [['air', 500, { vx: 0, vy: 1200 }], ['landing', 100, { impact: { kind: 'land', vx: 0, vy: 1200 } }], ['sitting', 800, {}]]],
  ]

  it.each(FLIGHTS)('%s: keeps the shape of every part', (_, legs) => {
    const flight = createFlight()
    const frames: Array<{ body: BodyValues, support: Support }> = []
    let at = 0
    for (const [state, ms, input] of legs) {
      flight.set(state, at, input)
      for (const end = at + ms; at < end; at += FRAME_MS) {
        const frame = flight.step(at)
        const support: Support = frame.airborne ? 'air' : state === 'held' ? 'grip' : state === 'sitting' ? 'seat' : 'feet'
        frames.push({ body: frame.body, support })
      }
    }
    expectRigid(frames)
  })

  it('knows the arms and the legs by their meshes', () => {
    for (const id of ['ArtMeshLegwearR2', 'ArtMesh_leg_front'])
      expect(partOfMesh(id, 'standing'), id).toBe('leg')
    for (const id of ['ArtMeshUpperL', 'ArtMeshForearmR', 'ArtMeshCuffL', 'ArtMeshRRestPalm', 'ArtMeshLFrontPalm', 'ArtMeshRBackIndexTip'])
      expect(partOfMesh(id, 'wave'), id).toBe('arm')
    expect(partOfMesh('ArtMeshHandwearL2', 'sit')).toBe('arm')
    // The three models of a throw name theirs otherwise.
    for (const pose of ['toss_up', 'fall_flail', 'land_cushion']) {
      for (const id of ['ArtMesh_left_0_0', 'ArtMesh_right_0_2'])
        expect(partOfMesh(id, pose), id).toBe('arm')
      expect(partOfMesh('ArtMesh_legL_1_0', pose)).toBe('leg')
      for (const id of ['ArtMesh_dress_1_0', 'ArtMesh_lining_0_0', 'ArtMesh_hair_2_1'])
        expect(partOfMesh(id, pose), id).toBeUndefined()
    }
    // The extra layers are heels while she stands, and hands and what they hold in the other poses.
    expect(partOfMesh('ArtMeshFootwearL', 'standing')).toBe('shoe')
    expect(partOfMesh('ArtMeshLayer1', 'standing')).toBe('shoe')
    expect(partOfMesh('ArtMeshLayer1', 'sit')).toBe('arm')
    expect(partOfMesh('ArtMeshFace', 'standing')).toBeUndefined()
    for (const id of ['ArtMeshTopwear', 'ArtMeshBottomwear'])
      expect(partOfMesh(id, 'standing'), id).toBe('torso')
  })

  it('moves an arm with her upper body, and no leg', () => {
    const deform = createDeform(deformSpecOf('feet', BODY, POSES), 0.1, 20)!
    // A hand hangs under the belt, and still goes all the way down with the arm.
    const hand = { x: 80, y: BODY.y + BODY.height * 0.65 }
    const arm = partDeform(deform, 'arm')!
    const shoulder = { x: 80, y: BODY.y + BODY.height * 0.45 }
    expect(Math.hypot(arm(hand).x - arm(shoulder).x, arm(hand).y - arm(shoulder).y)).toBeCloseTo(BODY.height * 0.2, 6)
    expect(partDeform(deform, 'leg')).toBeUndefined()
  })
})
