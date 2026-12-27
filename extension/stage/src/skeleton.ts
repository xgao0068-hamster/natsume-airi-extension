import type { BodyPart, BodyValues, Deform, Point, Support } from './figure-motion'
import type { Affine, MeshCore, MeshLayer } from './mesh-deform'

import { partDeform } from './figure-motion'
import { apply } from './mesh-deform'

/** Convert the lateral accents of older tracks before adding turn alignment
 * or walking. Keep a deliberate squat or bow, but soften incidental dips. */
export function supportBody(body: BodyValues, support: Support, deep: boolean): BodyValues {
  const { bend = 0, sway = 0, ...rest } = body
  if (support === 'air' || support === 'grip') {
    rest.tilt = (rest.tilt ?? 0) + bend
    return rest
  }
  if (bend || sway)
    rest.shift = (rest.shift ?? 0) + 0.42 * bend + 0.21 * sway
  if (!deep && rest.dip && rest.dip > 0.025)
    rest.dip = 0.025 + 0.015 * Math.tanh((rest.dip - 0.025) / 0.015)
  return rest
}

type Core = MeshCore & { getDrawableId: (index: number) => unknown }

/**
 * Cubism has already applied the pose, turn, breath and pitch when we draw.
 * Take the translation of the bodice from those live points but keep the
 * distances between them. This also keeps the belt from bending separately
 * from the shoulders. Read the rest mesh once, after refinement.
 */
export function measureSkeleton(core: Core, pose: string, front: boolean) {
  const torso = new Map<number, Float32Array>()
  const planted = new Map<number, Float32Array>()
  const anchors: number[] = []
  const legs = new Map<number, { x: number, y: number, cos: number, sin: number }>()
  const swings: Array<() => void> = []
  const air = pose === 'toss_up' || pose === 'fall_flail' || pose === 'land_cushion'
  for (let i = 0; i < core.getDrawableCount(); i++) {
    const id = String(core.getDrawableId(i))
    if (/^ArtMeshTopwear/.test(id) || (air && /^ArtMesh_dress_[012]_/.test(id))) {
      torso.set(i, core.getDrawableVertices(i).slice())
      anchors.push(i)
    }
    else if (front && /^ArtMesh(?:Bottomwear|Neckwear\w*)$/.test(id)) {
      torso.set(i, core.getDrawableVertices(i).slice())
    }
    else if (!front && pose === 'standing' && /^ArtMeshBottomwear/.test(id)) {
      // Apron and sash overlap Topwear. Blend out the same correction on
      // both sides of the seam, but only use the bodice to measure it.
      torso.set(i, core.getDrawableVertices(i).slice())
    }
    else if (front && pose !== 'carry' && pose !== 'sit' && /^ArtMesh(?:Legwear|Footwear)/.test(id)) {
      planted.set(i, core.getDrawableVertices(i).slice())
    }
  }

  // One pivot for each hanging leg, shared by all its tiles and the shoe.
  // Keep the animated ankle direction, never a bend within the shin.
  if (air || pose === 'carry' || pose === 'sit') {
    for (const side of ['L', 'R']) {
      const joint = { x: 0, y: -0.04, cos: 1, sin: 0 }
      const match = new RegExp('^ArtMesh(?:_leg|Legwear|Footwear)' + side)
      let ankle = 0
      let index = 0
      let low = Infinity
      for (let i = 0; i < core.getDrawableCount(); i++) {
        if (!match.test(String(core.getDrawableId(i))))
          continue
        legs.set(i, joint)
        const rest = core.getDrawableVertices(i).slice()
        planted.set(i, rest)
        for (let j = 0; j < rest.length; j += 2) {
          if (rest[j + 1] < low) {
            low = rest[j + 1]
            ankle = i
            index = j
          }
        }
      }
      if (!Number.isFinite(low))
        continue
      const foot = planted.get(ankle)!
      joint.x = Math.sign(foot[index]) * 0.045
      const start = Math.atan2(low - joint.y, foot[index] - joint.x)
      swings.push(() => {
        const now = core.getDrawableVertices(ankle)
        const angle = Math.atan2(now[index + 1] - joint.y, now[index] - joint.x) - start
        joint.cos = Math.cos(angle)
        joint.sin = Math.sin(angle)
      })
    }
  }

  return (matrix: Affine, layer: MeshLayer | undefined): MeshLayer | undefined => {
    if (!anchors.length)
      return layer
    let dx = 0
    let dy = 0
    let count = 0
    for (const i of anchors) {
      const vertices = core.getDrawableVertices(i)
      const rest = torso.get(i)!
      for (let j = 0; j < rest.length; j += 8) {
        dx += vertices[j] - rest[j]
        dy += vertices[j + 1] - rest[j + 1]
        count++
      }
    }
    for (const swing of swings)
      swing()
    dx /= count
    dy /= count
    return (i) => {
      const rest = torso.get(i)
      const vertices = rest ?? planted.get(i)
      if (!vertices)
        return layer?.(i)
      const joint = legs.get(i)
      if (joint) {
        const { x, y, cos, sin } = joint
        return (_, vertex) => {
          const u = vertices[2 * vertex] - x
          const v = vertices[2 * vertex + 1] - y
          return apply(matrix, x + u * cos - v * sin, y + u * sin + v * cos)
        }
      }
      const x = rest ? dx : 0
      const y = rest ? dy : 0
      return (point, vertex) => {
        const u = vertices[2 * vertex]
        const v = vertices[2 * vertex + 1]
        // Side models and flight tiles include skirt fabric on the same mesh.
        // Ease out below the waist instead of opening a seam at the tile edge.
        if ((!front || air) && v < -0.10) {
          const share = Math.max(0, 1 + (v + 0.10) / (air ? 0.05 : 0.12))
          if (!share)
            return point
          const to = apply(matrix, u + x, v + y)
          return { x: point.x + (to.x - point.x) * share, y: point.y + (to.y - point.y) * share }
        }
        return apply(matrix, u + x, v + y)
      }
    }
  }
}

/** Apply fabric motion only to the hanging pieces. The torso and arms
 * travel together, even when the bow or skirt moves across them. */
export function dressDeform(parts: readonly (BodyPart | undefined)[] | undefined, figure: Deform | undefined, cloth: Deform | undefined, transfer?: Point): Deform | undefined {
  const fabric = (i: number) => cloth?.forMesh ? cloth.forMesh(i) : cloth
  if (transfer && parts) {
    // The container already took every mesh with the hips. Undo that
    // translation only on the legs and shoes, before the common rotation.
    const { x, y } = transfer
    const shoe = (p: Point) => ({ x: p.x - x, y: p.y - y })
    const turn = figure?.leg
    const leg = turn ? (p: Point) => shoe(turn(p)) : shoe
    return Object.assign((p: Point) => p, {
      forMesh: (i: number) => parts[i] === 'leg' ? leg : parts[i] === 'shoe' ? shoe : parts[i] ? undefined : fabric(i),
    })
  }
  const both: Deform | undefined = cloth && figure ? (point: Point) => figure(cloth(point)) : cloth ?? figure
  if (!both || (!parts && !cloth?.forMesh))
    return both
  return Object.assign((point: Point) => both(point), {
    forMesh: (drawable: number) => {
      const part = parts?.[drawable]
      if (part)
        return figure && partDeform(figure, part)
      if (!cloth?.forMesh)
        return both
      const own = fabric(drawable)
      return own && figure ? (point: Point, vertex?: number) => figure(own(point, vertex)) : own ?? figure
    },
  })
}
