import { expect, it } from 'vitest'

import samples from './fixtures/sleeves.json'
import { apply } from './mesh-deform'
import { measureSkeleton } from './skeleton'

// Canvas pixels. Section through the middle of each segment of the standing
// front, perpendicular to shoulder (810,1270), elbow (820,1610), cuff (920,1740).
const standing = { upper: 156, forearm: 135 }
const canvas = { a: 2048, b: 0, c: 0, d: -2048, tx: 1024, ty: 1400 }

// Cubism's rectangular grids are affine before the stage draws them. Keep
// just top left, top right and bottom left per frame. Edges are normalized
// texture coordinates of the two blue/transparent crossings (alpha >= 1/2,
// blue > red + 5, red < 140) on the perpendicular midsection of each sleeve.
// Sample each piece separately so a folded forearm can't count as upper arm.
function widths(pose: 'cheer' | 'land_cushion') {
  const cheer = pose === 'cheer'
  const cols = cheer ? 6 : 17
  const rows = cheer ? 9 : 17
  const entries = Object.entries(samples).filter(([id]) => id.startsWith('ArtMeshHandwear') === cheer)
  const ids = [...entries.map(([id]) => id), cheer ? 'ArtMeshTopwear' : 'ArtMesh_dress_0_0']
  const vertices = ids.map(() => new Float32Array(cols * rows * 2))
  const setFrame = (frame: number) => {
    entries.forEach(([, sample], i) => {
      const [x, y, right, top, left, bottom] = sample.frames[frame]
      for (let v = 0; v < cols * rows; v++) {
        const u = (v % cols) / (cols - 1)
        const w = Math.floor(v / cols) / (rows - 1)
        vertices[i][2 * v] = (x + (right - x) * u + (left - x) * w - 1024) / 2048
        vertices[i][2 * v + 1] = (1400 - y - (top - y) * u - (bottom - y) * w) / 2048
      }
    })
  }
  setFrame(0)
  const skeleton = measureSkeleton({
    getDrawableCount: () => ids.length,
    getDrawableId: i => ids[i],
    getDrawableVertices: i => vertices[i],
  }, pose, true)
  return entries[0][1].frames.map((_, frame) => {
    setFrame(frame)
    const layer = skeleton(canvas, undefined)
    return entries.map(([id, { edges }], i) => {
      const move = layer?.(i)
      const at = (v: number) => {
        const point = apply(canvas, vertices[i][2 * v], vertices[i][2 * v + 1])
        return move?.(point, v) ?? point
      }
      // Same diagonal as the model: top right to bottom left.
      const edge = (u: number, w: number) => {
        const x = u * (cols - 1)
        const y = w * (rows - 1)
        const a = x % 1
        const b = y % 1
        const v = Math.floor(y) * cols + Math.floor(x)
        const p = at(a + b <= 1 ? v : v + cols + 1)
        const q = at(v + 1)
        const r = at(v + cols)
        const wa = a + b <= 1 ? a : 1 - b
        const wb = a + b <= 1 ? b : 1 - a
        return {
          x: p.x + wa * (q.x - p.x) + wb * (r.x - p.x),
          y: p.y + wa * (q.y - p.y) + wb * (r.y - p.y),
        }
      }
      const p = edge(edges[0], edges[1])
      const q = edge(edges[2], edges[3])
      const upper = cheer ? id.endsWith('7') : !id.endsWith('_1')
      return Math.hypot(q.x - p.x, q.y - p.y) / (upper ? standing.upper : standing.forearm)
    })
  })
}

function checkRange(frames: number[][]) {
  expect(Math.min(...frames.flat())).toBeGreaterThanOrEqual(0.8)
  expect(Math.max(...frames.flat())).toBeLessThanOrEqual(1.2)
}

it('keeps both blue sleeves even at ParamCheerRaise 0, 0.1 through 1 and back', () => {
  const lift = widths('cheer')
  expect(lift).toHaveLength(11)
  expect(lift[0]).toHaveLength(4)
  checkRange(lift)
  let last = lift[0]
  for (const frame of [...lift, ...lift.slice().reverse()]) {
    frame.forEach((width, i) => expect(Math.abs(width / last[i] - 1)).toBeLessThanOrEqual(0.08))
    last = frame
  }
})

it('keeps the landing sleeves within a fifth of the standing front', () => {
  const landing = widths('land_cushion')
  expect(landing[0]).toHaveLength(4)
  checkRange(landing)
})

function rig(pose: string, ids: string[], points: number[][], front = true) {
  const vertices = [...points, [1024, 1400]].map(row => Float32Array.from(row,
    (c, i) => (i % 2 ? 1400 - c : c - 1024) / 2048))
  return measureSkeleton({
    getDrawableCount: () => vertices.length,
    getDrawableId: i => ids[i] ?? 'ArtMeshTopwear',
    getDrawableVertices: i => vertices[i],
  }, pose, front)
}

it('matches the landing tile edges and leaves the white ends alone', () => {
  const seam = [620.667, 1268, 620.667, 1384]
  const draw = rig('land_cushion', ['ArtMesh_left_0_1', 'ArtMesh_left_0_2', 'ArtMesh_left_0_0'],
    [seam, seam, [300, 1260, 300, 1380]])
  const layer = draw(canvas, undefined)!
  const top = { x: seam[0], y: seam[1] }
  const bottom = { x: seam[2], y: seam[3] }
  expect(layer(0)!(top, 0).y).toBeLessThan(top.y)
  expect(layer(0)!(top, 0)).toEqual(layer(1)!(top, 0))
  expect(layer(0)!(bottom, 1)).toEqual(layer(1)!(bottom, 1))
  expect(layer(2)!(top, 0)).toBe(top)
  expect(layer(2)!(bottom, 1)).toBe(bottom)
})

it('rounds the carried shoulders outward without moving the frill or folded hands', () => {
  const draw = rig('carry', ['ArtMeshHandwearR2', 'ArtMeshHandwearL2', 'ArtMeshHandwearR'],
    [[740, 1352, 844, 1352], [1344, 1352, 1252, 1352], [864, 1424]])
  const layer = draw(canvas, undefined)!
  const point = { x: 0, y: 0 }
  expect(104 - layer(0)!(point, 0).x).toBeGreaterThan(standing.upper * 0.8)
  expect(92 + layer(1)!(point, 0).x).toBeGreaterThan(standing.upper * 0.8)
  expect(layer(0)!(point, 1)).toBe(point)
  expect(layer(1)!(point, 1)).toBe(point)
  expect(layer(2)).toBeUndefined()
})

it('only adjusts the four front tracks, pinning the cuff and contact button', () => {
  const ids = ['ArtMeshForearmR', 'ArtMeshContactR', 'ArtMeshCuffR']
  const points = [
    [770, 1534, 986, 1534, 770, 1839, 986, 1839],
    [929, 1095, 1091, 1163, 894, 1178, 1057, 1246, 724, 1585, 887, 1653, 929, 1255, 955, 1266, 916, 1287, 942, 1297],
    [888, 1696],
  ]
  const draw = rig('standing', ids, points)
  const point = { x: 0, y: 0 }
  for (const action of ['lookAround', 'hairFlick', 'sneeze', 'yawning'] as const) {
    const layer = draw(canvas, undefined, action)!
    const delta = layer(0)!(point, 0)
    expect(Math.hypot(delta.x, delta.y)).toBeGreaterThan(0)
    expect(delta.x * 100 + delta.y * 130).toBeCloseTo(0)
    expect(layer(2)).toBeUndefined()
    for (const v of [0, 1, 2, 3, 6, 7, 8, 9])
      expect(layer(1)!(point, v)).toBe(point)
  }
  expect(draw(canvas, undefined)!(0)).toBeUndefined()
  expect(draw(canvas, undefined, 'stepDance')!(0)).toBeUndefined()
  expect(rig('standing', ids, points, false)(canvas, undefined, 'sneeze')!(0)).toBeUndefined()
})
