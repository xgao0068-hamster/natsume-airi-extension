import type { Affine, MeshCore, MeshFinish, MeshLayer } from './mesh-deform'
import type { SleeveAnchors } from './pose-anchors'
import type { StandingHands } from './standing-hands'

import { TURN_RISE_MS } from './crossfade'

type HandAction = StandingHands['name']
type Cut = (matrix: Affine) => ReturnType<MeshLayer>
const clamp = (v: number) => Math.max(-1, Math.min(1, v))

/** Width added on each side, in canvas pixels. Move the outside of the
 * cloth as a strip so the ink at the edge keeps its weight. */
function flare(across: number, along: number, radius: number, extra: number) {
  const t = Math.min(1, Math.abs(along) / radius)
  return extra * clamp(across / 42) * (1 - t * t * (3 - 2 * t))
}

function shift(matrix: Affine, nx: number, ny: number, offsets: Float32Array): ReturnType<MeshLayer> {
  const a = (matrix.a * nx + matrix.c * ny) / 2048
  const b = (matrix.b * nx + matrix.d * ny) / 2048
  return (point, v) => offsets[v]
    ? { x: point.x + a * offsets[v], y: point.y + b * offsets[v] }
    : point
}

/** Cut the extra fullness once on the 2048 x 2800 canvas at rest. Turn it
 * with the sleeve, without changing the length of either bone. */
function sleeve(core: MeshCore, i: number, id: string, pose: string): Cut {
  const rest = core.getDrawableVertices(i)
  const offsets = new Float32Array(rest.length / 2)
  const fill = (width: (x: number, y: number) => number) => {
    for (let v = 0; v < offsets.length; v++)
      offsets[v] = width(rest[2 * v] * 2048 + 1024, 1400 - rest[2 * v + 1] * 2048)
  }

  if (pose === 'land_cushion') {
    // One continuous profile across the tile boundary, clear of the cuff.
    fill((x, y) => {
      const along = x < 1024 ? x - 645 : 1445 - x
      return flare(y - 1326, along, 137, 18) + flare(y - 1326, along + 125, 131, 11)
    })
    return matrix => shift(matrix, 0, -1, offsets)
  }

  if (pose === 'carry') {
    // The inner edge is cut around the frill. Give the puff more room on
    // the outside, tapering back to its seam above the folded forearm.
    const side = id.endsWith('R2') ? -1 : 1
    const inner = side < 0 ? 810 : 1278
    fill((x, y) => side * flare(Math.max(0, side * (x - inner)), y - 1352, 105, 43))
    return matrix => shift(matrix, 1, 0, offsets)
  }

  // Cheer mirrors about x=1044. From the elbow (555,1661), the upper
  // sleeve runs to the shoulder (812,1308), the forearm to (615,1356).
  // Piece 5 is a shadow, 8 the cap. Leave those and the cuff alone.
  const side = id.includes('HandwearL') ? -1 : 1
  const upper = id.endsWith('7')
  const dx = side * (upper ? -257 : 60)
  const dy = upper ? 353 : -305
  const length = Math.hypot(dx, dy)
  const nx = -dy / length
  const ny = dx / length
  fill((x, y) => {
    const u = x - (side > 0 ? 555 : 1533)
    const w = y - 1661
    const along = u * ny - w * nx
    const across = u * nx + w * ny
    return upper
      ? flare(across, along + 211, 218, 21) + flare(across, along + 57, 138, 10)
      : flare(across, along - 72, 160, 7)
  })
  const angle = (p: Float32Array) => Math.atan2(p[3] - p[1], p[2] - p[0])
  const start = angle(rest)
  return (matrix) => {
    const rotation = angle(core.getDrawableVertices(i)) - start
    const cos = Math.cos(rotation)
    const sin = Math.sin(rotation)
    return shift(matrix, nx * cos + ny * sin, nx * sin - ny * cos, offsets)
  }
}

// The standing hand tracks switch to a slightly narrower forearm. Keep the
// reach in depth. Spread only across it, leaving the separate cuff untouched.
function forearm(core: MeshCore, i: number, id: string): Cut {
  const contact = id === 'ArtMeshContactR'
  const offsets = new Float32Array(core.getDrawableVertices(i).length / 2)
  return (matrix) => {
    const p = core.getDrawableVertices(i)
    // On the contact drawing only the elbow row can move. The first two
    // rows include the cuff and the last four points are its button.
    if (contact) {
      const dx = p[10] - p[8]
      const dy = p[11] - p[9]
      const length = Math.hypot(dx, dy)
      if (!length)
        return
      offsets[4] = -10
      offsets[5] = 10
      return shift(matrix, dx / length, dy / length, offsets)
    }
    // Use the four corners for the centre and the bottom edge for the
    // rotation. Reversing that edge reverses both projections below.
    const x = (p[0] + p[2] + p[4] + p[6]) / 4
    const y = (p[1] + p[3] + p[5] + p[7]) / 4
    // The painted wrist is 100 pixels across and 130 below the elbow.
    const edge = Math.atan2(p[7] - p[5], p[6] - p[4])
    const angle = edge + (id.includes('ForearmR') ? 1 : -1) * Math.atan2(100, 130)
    const nx = Math.cos(angle)
    const ny = Math.sin(angle)
    for (let v = 0; v < offsets.length; v++)
      offsets[v] = 0.055 * 2048 * ((p[2 * v] - x) * nx + (p[2 * v + 1] - y) * ny)
    return shift(matrix, nx, ny, offsets)
  }
}

const patterns: Record<string, RegExp | undefined> = {
  cheer: /^ArtMeshHandwear[LR][67]$/,
  land_cushion: /^ArtMesh_(?:left|right)_0_[012]$/,
  carry: /^ArtMeshHandwear[LR]2$/,
  standing: /^ArtMesh(?:Forearm[LR](?:Reach)?|ContactR)$/,
}

export function measureSleeves(core: MeshCore, ids: string[], pose: string) {
  const pattern = patterns[pose]
  if (!pattern)
    return
  const moves = new Map<number, Cut>()
  for (const [i, id] of ids.entries()) {
    if (!pattern.test(id))
      continue
    moves.set(i, pose === 'standing' ? forearm(core, i, id) : sleeve(core, i, id, pose))
  }
  return (matrix: Affine, action?: HandAction): MeshLayer | undefined => {
    if (pose === 'standing' && action !== 'hairFlick' && action !== 'lookAround' && action !== 'sneeze' && action !== 'yawning')
      return
    return i => moves.get(i)?.(matrix)
  }
}

type View = { pose: string, angle: { model3: string } }

export function sleeveTransition(from: string, to: string) {
  return (from === 'carry' && to === 'toss_up')
    || (from === 'sit' && to === 'standing')
    || (from === 'standing' && to === 'sit')
}

type Sleeve = NonNullable<SleeveAnchors[string]['left']>

export function sleeveWidth({ edges: [[x, y], [u, v]] }: Sleeve) {
  return Math.hypot(u - x, v - y)
}

/** Use the refreshes of the existing dip and rise. At low frame rates the
 * quick dip may have no intermediate frame. Borrow from the rise only
 * when the move to the average exceeds ten percent per refresh. */
export function sleeveTiming(anchors: SleeveAnchors | undefined, from: View, to: View, lead: number, step: number) {
  const a = anchors?.[from.pose + '/' + from.angle.model3]
  const b = anchors?.[to.pose + '/' + to.angle.model3]
  const pairs: { from: Sleeve, to: Sleeve, middle: number }[] = []
  let frames = 0
  for (const side of ['left', 'right'] as const) {
    if (a?.[side] && b?.[side]) {
      const start = sleeveWidth(a[side])
      const middle = (start + sleeveWidth(b[side])) / 2
      pairs.push({ from: a[side], to: b[side], middle })
      frames = Math.max(frames, Math.ceil(Math.abs(middle / start - 1) / 0.1))
    }
  }
  if (!frames || !(step > 0))
    return
  const before = Math.ceil(lead / step)
  const extra = Math.max(0, frames - before)
  return {
    pairs,
    frame: 0,
    steps: before + extra,
    rise: Math.max(1, Math.ceil(TURN_RISE_MS / step) - extra),
  }
}

/** Each edge takes half of the change in width. Work in the frame of
 * the painted cross section, so no displacement runs along the bone. */
function puff(own: Sleeve, middle: number, weight: number, canvas: Affine) {
  const [[x, y], [u, v]] = own.edges
  const width = sleeveWidth(own)
  const nx = (u - x) / width
  const ny = (v - y) / width
  // Equal ratios per refresh, with the same arithmetic mean on either side.
  const amount = width * ((middle / width) ** weight - 1) / 2
  const dx = nx * amount / canvas.a
  const dy = ny * amount / canvas.d
  return (vertices: Float32Array, original: Float32Array, at: number) => {
    for (let i = 0; i < vertices.length; i += 2) {
      const px = (canvas.tx + original[at + i] * canvas.a - (u + x) / 2) / width
      const py = (canvas.ty + original[at + i + 1] * canvas.d - (v + y) / 2) / width
      const across = px * nx + py * ny
      const along = py * nx - px * ny
      // Keep a strip of ink at each edge intact, tapering to zero before
      // the shoulder, elbow and the next piece of a folded arm.
      const t = Math.min(1, Math.max(0, Math.abs(along) * 2 - 0.5, Math.abs(across) * 2 - 1.5))
      const share = clamp(4 * across) * (1 - t * t * (3 - 2 * t))
      vertices[i] += dx * share
      vertices[i + 1] += dy * share
    }
  }
}

export type SleeveTiming = NonNullable<ReturnType<typeof sleeveTiming>>

export function sleeveCut(cut: SleeveTiming, incoming: boolean, ids: string[], canvas: Affine): MeshFinish | undefined {
  const weight = incoming ? 1 - (cut.frame - cut.steps) / cut.rise : cut.frame / cut.steps
  if (weight <= 0)
    return
  const moves = new Map<number, ReturnType<typeof puff>>()
  for (const pair of cut.pairs) {
    const own = incoming ? pair.to : pair.from
    const apply = puff(own, pair.middle, weight, canvas)
    for (const mesh of own.meshes) {
      const index = ids.indexOf(mesh)
      if (index >= 0)
        moves.set(index, apply)
    }
  }
  return moves.size ? i => moves.get(i) : undefined
}
