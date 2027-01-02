import { describe, expect, it } from 'vitest'

import { createDeform, deformSpecOf, partOfMesh } from './figure-motion'
import { apply, createMeshBender } from './mesh-deform'
import { dressDeform, measureSkeleton } from './skeleton'

const matrix = { a: 211, b: 0, c: 0, d: -211, tx: 108, ty: 179 }
const spec = deformSpecOf('feet', { x: 43, y: 49, width: 130, height: 261 }, undefined)

// The upper cut of each stocking and the layers around it in the standing models,
// in draw order. The back has no Topwear anchor. Model Y increases upwards.
const quarter = ['Bottomwear2', 'Topwear', 'Bottomwear', 'Legwear', 'Footwear']
const side = ['Layer4', 'Layer3', 'Layer2', 'Layer', 'Bottomwear3', 'Topwear', 'Bottomwear2']
const back = ['LegwearL', 'FootwearL', 'LegwearR', 'FootwearR', 'Bottomwear2', 'Bottomwear']
const views = [
  { yaw: 45, order: quarter, top: -0.475 },
  { yaw: -45, order: quarter, top: -0.475 },
  { yaw: 90, order: side, top: -0.390 },
  { yaw: -90, order: side, top: -0.390 },
  { yaw: 180, order: back, top: -0.440 },
]

describe('stockings under the turned hem (PRO-1497)', () => {
  for (const { yaw, order, top } of views) {
    it.each([
      { move: 'dip', dip: 23.49, lean: 0 },
      { move: 'rise', dip: -5.22, lean: 0 },
      { move: 'lean', dip: 0, lean: 0.03 },
    ])(`keeps the cut hidden and the sole planted at ${yaw} during a $move`, ({ dip, lean }) => {
      const ids = order.map(name => 'ArtMesh' + name)
      const hem = order.indexOf(order === quarter ? 'Bottomwear' : 'Bottomwear2')
      const leg = order.map(name => /^(?:Legwear|Layer[24])/.test(name))
      const shoe = order.map(name => /^(?:Footwear|Layer(?:3|$))/.test(name))
      const vertices = ids.map((_, i) => new Float32Array(leg[i] ? [0.04, top, 0.04, -0.546]
        : shoe[i] ? [0.04, -0.54, 0.04, -0.617] : [0, -0.05, 0.04, -0.47]))
      if (order === quarter)
        vertices[hem] = new Float32Array([0, -0.38, 0.04, -0.47, 0.04, -0.4834])
      const orders = Int32Array.from(ids, (_, i) => i)
      const core = {
        getDrawableCount: () => ids.length,
        getDrawableId: (i: number) => ids[i],
        getDrawableVertices: (i: number) => vertices[i],
        getDrawableRenderOrders: () => orders,
      }
      const skeleton = measureSkeleton(core, 'standing', false)
      const parts = ids.map(id => partOfMesh(id, 'standing', false))
      vertices[hem][3] += lean
      if (order === quarter)
        vertices[hem][5] += lean
      const figure = createDeform(spec, lean, dip)
      const transfer = !lean ? figure?.arm?.({ x: 0, y: 0 }) : undefined
      const at = (i: number, j: number) => apply(matrix, vertices[i][2 * j], vertices[i][2 * j + 1]).y + (transfer?.y ?? 0)
      createMeshBender()({
        core,
        toWindow: matrix,
        deform: dressDeform(parts, figure, undefined, transfer),
        draw: () => {
          const drawn = core.getDrawableRenderOrders()
          expect([...drawn].sort((a, b) => a - b)).toEqual([...orders])
          expect(at(hem, 1)).toBeCloseTo(apply(matrix, 0.04, -0.47 + lean).y + dip, 4)
          // The quarter frill includes two short stocking stubs. Even when
          // she moves sideways these must end at the lace, not below it.
          if (order === quarter)
            expect(at(hem, 2)).toBeCloseTo(at(hem, 1), 4)
          for (let i = 0; i < ids.length; i++) {
            if (leg[i]) {
              expect.soft(drawn[i]).toBeLessThan(drawn[hem])
              expect.soft(at(hem, 1) - at(i, 0)).toBeGreaterThan(3)
            }
            if (shoe[i]) {
              expect(drawn[i]).toBeLessThan(drawn[hem])
              expect(at(i, 1)).toBeCloseTo(apply(matrix, 0.04, -0.617).y, 4)
            }
          }
        },
        layer: skeleton(matrix, undefined),
      })
    })
  }
})
