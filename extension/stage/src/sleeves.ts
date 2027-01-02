import type { Affine, MeshCore, MeshFinish, MeshLayer } from './mesh-deform'
import type { StandingHands } from './standing-hands'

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

type View = { pose: string, angle: { yawDeg: number } }

/** One solid drawing at a time. Meet at the dip, then let the puff settle.
 * The far sleeve in a turned view is mostly or wholly behind the bodice.
 * Don't stretch its visible sliver to the width of a whole sleeve. */
export function sleeveCut(from: View, to: View, elapsed: number, lead?: number) {
  const before = lead !== undefined
  if (from.pose === 'carry' && to.pose === 'toss_up') {
    if (before || elapsed >= 150)
      return
    const weight = 1 - Math.max(0, elapsed) / 150
    return { left: -39 * weight, right: -42 * weight }
  }
  const stand = from.pose === 'standing' && to.pose === 'sit' ? from
    : from.pose === 'sit' && to.pose === 'standing' ? to : undefined
  if (!stand || (before ? elapsed <= 0 : elapsed >= 100))
    return
  const yaw = stand.angle.yawDeg
  if (Math.abs(yaw) === 180)
    return
  const weight = before ? Math.min(1, elapsed / Math.min(lead, 62)) : 1 - Math.max(0, elapsed) / 100
  const sitting = (before ? from : to).pose === 'sit'
  // The right three-quarter puff is wider than the left by about 12 px.
  const takeIn = yaw === 45 ? 29 : Math.abs(yaw) === 90 ? 20 : 16
  const change = sitting ? (yaw ? 22 : 18) : -takeIn
  return { left: yaw < 0 ? 0 : weight * change, right: yaw > 0 ? 0 : weight * change }
}

type SleeveCut = NonNullable<ReturnType<typeof sleeveCut>>

/** Shape the fabric across the upper arm only. Pin the apron edge on the
 * seat and keep a continuous profile on the two tiles of each flying puff. */
export function measureCut(core: MeshCore & { getDrawableId: (i: number) => unknown }, pose: string, front: boolean) {
  const toss = pose === 'toss_up'
  const sit = pose === 'sit'
  if (!toss && !sit && pose !== 'standing')
    return
  const pattern = toss ? /^ArtMesh_(left_0_[12]|right_0_[01])$/
    : front && !sit ? /^ArtMeshHandwear[LR]8$/ : /^ArtMeshHandwear[LR]2$/
  const moves = new Map<number, { left: boolean, offsets: Float32Array }>()
  for (let i = 0; i < core.getDrawableCount(); i++) {
    const id = String(core.getDrawableId(i))
    if (!pattern.test(id))
      continue
    const left = toss ? id.includes('_left_') : id.includes('HandwearR')
    const side = left ? -1 : 1
    const rest = core.getDrawableVertices(i)
    // The near arm moves towards the middle in profile. Find the middle
    // of its section, excluding the folded forearm lower down.
    let low = Infinity
    let high = -Infinity
    if (!front) {
      for (let j = 0; j < rest.length; j += 2) {
        if (Math.abs(1400 - rest[j + 1] * 2048 - 1440) < 20) {
          low = Math.min(low, rest[j] * 2048 + 1024)
          high = Math.max(high, rest[j] * 2048 + 1024)
        }
      }
    }
    const center = front ? (left ? 810 : 1283) : (low + high) / 2
    const offsets = new Float32Array(rest.length / 2)
    for (let v = 0; v < offsets.length; v++) {
      const x = rest[2 * v] * 2048 + 1024
      const y = 1400 - rest[2 * v + 1] * 2048
      if (sit || toss) {
        const inner = toss ? (left ? 807 : 1285) : (left ? 803 : 1291)
        const distance = side * (x - inner)
        const across = Math.max(0, toss ? Math.min(distance * 0.52, 210 - distance) : distance)
        offsets[v] = side * flare(across, y - (toss ? 1334 : 1470), toss ? 155 : 116, 1)
      }
      else {
        offsets[v] = Number.isFinite(center) ? flare(x - center, y - 1440, 122, 0.5) : 0
      }
    }
    moves.set(i, { left, offsets })
  }
  return (cut: SleeveCut): MeshFinish => (i) => {
    const move = moves.get(i)
    if (!move)
      return
    const amount = (move.left ? cut.left : cut.right) / 2048
    if (!amount)
      return
    return (vertices) => {
      for (let v = 0; v < move.offsets.length; v++)
        vertices[2 * v] += amount * move.offsets[v]
    }
  }
}
