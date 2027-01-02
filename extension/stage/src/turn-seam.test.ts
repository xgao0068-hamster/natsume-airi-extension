import { describe, expect, it } from 'vitest'

import standing from '../models/natsume/standing/multi-angle-switch.json'
import { createClothDeform } from './cloth-field'
import { swapWeight, TURN_LEAD_MS, TURN_RISE_MS, turnAlignment } from './crossfade'
import { createDeform, deformSpecOf, figureTransform, partOfMesh } from './figure-motion'
import { hairRuleOf } from './hair-field'
import { tipWeights } from './hair-paint'
import { apply, createMeshBender } from './mesh-deform'
import { dressDeform, measureSkeleton } from './skeleton'

// Boundary vertices from the two meshes on each seam in the standing MOCs.
// Each pair comes from single-use triangle edges within 0.16 design pixels
// at rest. Some apron and frill patches are painted into the hair tiles.
const seams = {
  front: [
    ['BottomwearR5', 'Bottomwear6', -0.320315, -0.358896, -0.320316, -0.358877],
    ['BottomwearR4', 'BottomwearR6', -0.18603, -0.202149, -0.186054, -0.201676],
    ['Bottomwear2', 'BottomwearR4', -0.200665, -0.219246, -0.200197, -0.218763],
  ],
  l34: [
    ['Topwear', 'Bottomwear2', 0.206582, -0.229527, 0.207066, -0.229527],
    ['Topwear', 'Bottomwear2', -0.178713, -0.150395, -0.178713, -0.149878],
    ['Bottomwear', 'Bottomwear2', 0.226036, -0.427183, 0.225552, -0.426838],
    ['Bottomwear', 'BackHair3', 0.226036, -0.427183, 0.226059, -0.427287],
  ],
  lside: [
    ['Topwear', 'Bottomwear3', 0.190453, -0.278301, 0.190453, -0.278301],
    ['Bottomwear', 'Bottomwear3', 0.190453, -0.250026, 0.190453, -0.249499],
    ['Bottomwear', 'Topwear', 0.106902, -0.152859, 0.106902, -0.152859],
    ['Bottomwear2', 'Bottomwear3', -0.002432, -0.463772, -0.002432, -0.463772],
  ],
  back: [
    ['Bottomwear', 'Bottomwear2', 0.316408, -0.315412, 0.316523, -0.315826],
    ['Bottomwear', 'BackHair3', 0.130836, -0.150383, 0.131347, -0.150895],
  ],
  rside: [
    ['Topwear', 'Bottomwear3', -0.190445, -0.277351, -0.190445, -0.277351],
    ['Bottomwear', 'Bottomwear3', -0.185054, -0.244118, -0.185054, -0.244118],
    ['Bottomwear', 'Topwear', -0.105962, -0.150855, -0.105962, -0.150855],
    ['Bottomwear2', 'Bottomwear3', 0.000508, -0.463772, 0.000508, -0.463772],
  ],
  r34: [
    ['Topwear', 'Bottomwear2', -0.197746, -0.232396, -0.198231, -0.231973],
    ['Topwear', 'Bottomwear2', 0.203116, -0.15282, 0.203116, -0.152313],
    ['Bottomwear', 'Bottomwear2', 0.115726, -0.473576, 0.115241, -0.473069],
    ['Bottomwear', 'BackHair3', 0.163063, -0.468671, 0.163603, -0.468704],
  ],
} as const

const matrix = { a: 211, b: 0, c: 0, d: -211, tx: 108, ty: 179 }
const body = { x: 43, y: 49, width: 130, height: 261 }
const spec = deformSpecOf('feet', body, undefined)

describe('standing turn seams (PRO-1495)', () => {
  it('keeps the side bodice rigid, the apron attached and the heel planted during a dip', () => {
    const ids = ['ArtMeshTopwear', 'ArtMeshBottomwear3', 'ArtMeshLayer']
    const vertices = [
      new Float32Array([0, 0.06, 0, -0.03, 0.12, -0.15]),
      new Float32Array([0.12, -0.15, 0.22, -0.46]),
      new Float32Array([-0.05, -0.61]),
    ]
    const core = {
      getDrawableCount: () => ids.length,
      getDrawableId: (i: number) => ids[i],
      getDrawableVertices: (i: number) => vertices[i],
    }
    const skeleton = measureSkeleton(core, 'standing', false)
    const parts = ids.map(id => partOfMesh(id, 'standing', false))
    // A model parameter turns the shoulder while the shared edge stays put.
    vertices[0][0] += 0.015
    const figure = createDeform(spec, 0.03, 12, 10)
    const heel = vertices[2].slice()
    const at = (i: number, j: number) => apply(matrix, vertices[i][j * 2], vertices[i][j * 2 + 1])
    const hem = at(1, 1)
    createMeshBender()({
      core,
      toWindow: matrix,
      deform: dressDeform(parts, figure, undefined),
      draw: () => {
        const shoulder = at(0, 0)
        const chest = at(0, 1)
        expect(Math.hypot(shoulder.x - chest.x, shoulder.y - chest.y)).toBeCloseTo(0.09 * matrix.a, 4)
        expect(at(0, 2)).toEqual(at(1, 0))
        expect(at(1, 1).y - hem.y).toBeCloseTo(12, 4)
        expect(vertices[2]).toEqual(heel)
      },
      layer: skeleton(matrix, undefined),
    })
  })

  it.each(standing.angles)('keeps adjacent skirt edges within 0.3 px throughout a turn from $key', ({ key, yaw_deg: yaw }) => {
    const edges = seams[key as keyof typeof seams]
    const ids = edges.flatMap(([a, b]) => ['ArtMesh' + a, 'ArtMesh' + b])
    const vertices = edges.flatMap(([, , x, y, u, v]) => [new Float32Array([x, y]), new Float32Array([u, v])])
    const core = {
      getDrawableCount: () => ids.length,
      getDrawableId: (i: number) => ids[i],
      getDrawableVertices: (i: number) => vertices[i],
    }
    const parts = ids.map(id => partOfMesh(id, 'standing', yaw === 0))
    const skeleton = measureSkeleton(core, 'standing', yaw === 0)
    const lines = {
      x: 108, half: 68, waist: 208, hem: 279, sole: 310, legs: 16,
      chin: yaw === 0 ? undefined : 145, hairSide: 0, bow: undefined,
    } as const
    const free = tipWeights(core, hairRuleOf('standing').back)
    const bend = createMeshBender()
    const rest = vertices.map(v => apply(matrix, v[0], v[1]))
    let worst = 0
    for (const to of standing.angles) {
      if (to.yaw_deg === yaw)
        continue
      const { feet, upper } = turnAlignment(yaw, to.yaw_deg)
      for (let ms = 0; ms <= TURN_LEAD_MS + TURN_RISE_MS; ms++) {
        const weight = swapWeight(ms, TURN_LEAD_MS)
        const sway = ms < TURN_LEAD_MS ? (upper - feet) * matrix.a / standing.canvas.width * weight : 0
        const bendDeg = to.yaw_deg < yaw ? 1.8 * weight : 0
        const f = figureTransform({ sway, dip: 0.012 * weight, bend: bendDeg }, 312, 'feet', body.width, body.height)
        const figure = createDeform(spec, f.bend, f.dip, f.sway)
        const transfer = !f.sway && !f.bend ? figure?.arm?.({ x: 0, y: 0 }) : undefined
        const hair = 0.5 * Math.cos(ms / 40)
        const cloth = createClothDeform(lines, { puff: 0.4, sway: 2, hair }, 1, free)
        // A common translation of the container cancels in the difference.
        bend({
          core,
          toWindow: matrix,
          deform: dressDeform(parts, figure, cloth, transfer),
          draw: () => {
            const drawn = vertices.map(v => apply(matrix, v[0], v[1]))
            const delta = drawn.map((p, i) => {
              return { x: p.x - rest[i].x, y: p.y - rest[i].y }
            })
            for (let i = 0; i < delta.length; i += 2) {
              worst = Math.max(worst, Math.hypot(drawn[i].x - drawn[i + 1].x, drawn[i].y - drawn[i + 1].y))
              worst = Math.max(worst, Math.hypot(delta[i].x - delta[i + 1].x, delta[i].y - delta[i + 1].y))
            }
          },
          layer: skeleton(matrix, undefined),
        })
      }
    }
    expect(worst).toBeLessThanOrEqual(0.3)
  })
})
