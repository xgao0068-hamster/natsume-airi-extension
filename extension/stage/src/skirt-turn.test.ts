import { describe, expect, it } from 'vitest'

import { ACTION_MS } from '../../shared/performances'
import standing from '../models/natsume/standing/multi-angle-switch.json'
import { createClothDeform } from './cloth-field'
import { createClothSwing } from './cloth-swing'
import { createDeform, deformSpecOf, partOfMesh } from './figure-motion'
import { createHairSwing, turnKick } from './hair-swing'
import { createMeshBender } from './mesh-deform'
import { createPerformer } from './performer'
import { dressDeform } from './skeleton'
import { createSoftBody } from './soft'
import { coverLimits } from './standing-hands'

// Vertical offsets at ParamBodyLean -10 and +10 in the standing MOCs,
// in design pixels (211 px per model unit). Each half is linear through 0.
// Sample the most affected vertex below the belt, including the back waist.
const leanY: Record<string, [number, number]> = {
  front: [-2.211, 6.040], l34: [-1.797, 5.000], r34: [-1.861, 5.122],
  lside: [-2.217, 6.151], rside: [-2.215, 6.142], back: [4.344, -9.336],
}

const still = { x: 0, y: 0 }
const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
const spec = deformSpecOf('feet', { x: 43, y: 49, width: 130, height: 261 }, undefined)

describe.each(standing.angles)('standing skirt at $key (PRO-1496)', ({ key, yaw_deg: yaw }) => {
  const front = yaw === 0
  const side: -1 | 1 = yaw > 0 && yaw !== 180 ? -1 : 1
  const half = Math.abs(yaw) === 90 ? 52 : 68
  const lines = {
    x: 108, half, waist: 208, hem: 279, sole: 310, legs: 16,
    chin: front ? undefined : 145, hairSide: yaw === 180 ? 0 : side, bow: undefined,
  } as const

  it('keeps the hem steady through the full swing after a turn', () => {
    const hair = createHairSwing()
    const skirt = createClothSwing()
    const soft = createSoftBody()
    const kick = turnKick(front ? 45 : 0, yaw)
    const bend = createMeshBender()
    const ids = ['Bottomwear2', 'Topwear', 'BackHair3', 'BackHair2']
    const parts = ids.map(id => partOfMesh('ArtMesh' + id, 'standing', front))
    // Coincident samples on the hem, a painted patch, and a free lock.
    const x = lines.x + side * half
    const vertices = ids.map(() => new Float32Array([x, lines.hem]))
    // Another patch shares a tile with a lock. Its second point is free.
    vertices[3] = new Float32Array([x, lines.hem, x, lines.hem])
    const core = { getDrawableCount: () => ids.length, getDrawableVertices: (i: number) => vertices[i] }
    const weights = new Map([[2, Float32Array.of(0)], [3, Float32Array.of(0, 1)]])
    const tracks = ids.map(() => [] as number[])
    const lock: number[] = []
    for (let frame = -1; frame <= 180; frame++) {
      const nowMs = (frame + 1) * 1000 / 60
      if (frame === 0) {
        hair.kick(kick)
        soft.turn(kick)
        skirt.turn(kick)
      }
      skirt.step({ nowMs, moved: still, speed: still })
      soft.step({ nowMs, swing: hair.value, skirt: skirt.value, calm: false, allow: { segments: true, breeze: false } })
      const state = { ...skirt.value, soft: soft.cloth, hair: soft.tail(hair.value.long) }
      const cloth = createClothDeform(lines, state, 1, weights)
      const figure = createDeform(spec, 0, 3)
      // Exercise both the container transfer and the per-mesh composition.
      const transfer = frame % 2 ? figure?.arm?.(still) : undefined
      const draw = dressDeform(parts, figure, cloth, transfer)
      if (frame >= 0)
        bend({
          core,
          toWindow: matrix,
          deform: draw,
          draw: () => {
            vertices.forEach((v, i) => tracks[i].push(v[0] - x))
            lock.push(vertices[3][2] - x)
          },
        })
      hair.step({ nowMs, moved: still, speed: still, headHeight: 90, lift: 0 })
    }
    const [hem, apron, painted, patch] = tracks
    const span = (values: number[]) => Math.max(...values) - Math.min(...values)
    expect(Math.max(...hem.slice(2).map((value, i) => Math.abs(value - hem[i])))).toBeLessThanOrEqual(0.6)
    expect(span(hem)).toBeLessThanOrEqual(3)
    expect(span(hem)).toBeGreaterThan(0.4)
    expect(painted).toEqual(hem)
    expect(patch).toEqual(hem)
    if (!front) {
      expect(apron).toEqual(hem)
      const swing = lock.map((value, i) => value - hem[i])
      expect(span(swing)).toBeGreaterThan(3)
      expect(Math.max(...swing.map(Math.abs))).toBeLessThan(5)
      expect(Math.max(...swing.slice(1).map((value, i) => Math.abs(value - swing[i])))).toBeLessThan(1)
    }
  })

  it('keeps the sneeze dip at the hips without a second jerk from model lean', () => {
    const actor = createPerformer({ random: () => 0.5 })
    actor.step(0)
    actor.play('sneeze', 0, false, front)
    const params: Record<string, number> = {}
    const core = {
      getParameterValueById: (id: string) => params[id] ?? 0,
      setParameterValueById: (id: string, value: number) => { params[id] = value },
    }
    const hem: number[] = []
    let deepest = 0
    for (let i = 1; i * 1000 / 60 < ACTION_MS.sneeze; i++) {
      const at = i * 1000 / 60
      const frame = actor.step(at)
      params.ParamBodyLean = 10 * (frame.values.lean ?? 0)
      actor.limitPose(core, at, frame.hands && coverLimits(frame.hands), undefined, !front)
      const dip = 261 * (frame.body.dip ?? 0)
      const hips = createDeform(spec, 0, dip)
      const point = { x: 108, y: lines.hem }
      const moved = dressDeform([undefined], hips, undefined)?.forMesh?.(0)?.(point) ?? point
      expect(moved.y - point.y).toBeCloseTo(dip, 5)
      deepest = Math.max(deepest, dip)
      const lean = params.ParamBodyLean / 10
      hem.push(leanY[key][lean < 0 ? 0 : 1] * Math.abs(lean))
    }
    expect(deepest).toBeGreaterThan(6)
    expect(Math.max(...hem.slice(4).map((value, i) => Math.abs(value - hem[i])))).toBeLessThan(1)
  })
})
