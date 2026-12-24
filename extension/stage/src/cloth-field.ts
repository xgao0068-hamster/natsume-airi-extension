/**
 * Lets the skirt follow her a little late: a move of the drawn picture, below the waist, on top of the pose.
 *
 * The art does not keep the skirt in meshes of its own. In the side directions the apron is painted into the
 * meshes of the bodice, and pieces of the clothes are painted into the meshes of the hair. So no mesh is
 * picked out here. Every point is moved by one smooth function of its place in the window: meshes that lie on
 * each other move as one, no seam can open, and nothing is carried away. The function is zero above the waist
 * and under the soles, and it grows from the legs out, so her feet and her legs stand still.
 *
 * The long hair of the side and back directions swings by the same kind of move: from the chin down, on the
 * side that the hair is on.
 *
 * No triangle can turn over: the amounts are a small share of the distances that they are spread over.
 * All places are in the window, where `y` goes down. It does not touch Pixi or Live2D, so a test can run it.
 * It imports types only, so that a script can run it by itself.
 */

import type { Deform, Point } from './figure-motion'

/** What the measure needs of the core model of one direction. */
export interface ClothCore {
  getDrawableCount: () => number
  getDrawableId: (drawable: number) => unknown
  getDrawableVertices: (drawable: number) => Float32Array
  getDrawableOpacity: (drawable: number) => number
}

/** The names of the clothes of a model. Its hair and its head are named by the rule of `hair-field.ts`. */
export interface ClothRule {
  skirt: RegExp
  shoes: RegExp
  bow: RegExp
}

export const NATSUME_CLOTH: ClothRule = Object.freeze({
  skirt: /^ArtMeshBottomwear/,
  shoes: /^ArtMeshFootwear/,
  bow: /^ArtMeshNeckwear/,
})

/** The pose whose skirt does not move: it lies on the seat. A pose with other names adds a line here. */
export const CLOTH_RULES: Readonly<Record<string, ClothRule | null>> = Object.freeze({ sit: null })

export function clothRuleOf(pose: string): ClothRule | undefined {
  const rule = CLOTH_RULES[pose]
  return rule === null ? undefined : rule ?? NATSUME_CLOTH
}

/** The places of one model, in its own units, where `y` goes up. */
export interface ClothModel {
  /** The middle of the skirt and half of its width. */
  x: number
  half: number
  top: number
  hem: number
  sole: number
  /** Half of the width of the shoes: the legs are inside it. */
  legs: number
  /** The height that the long hair starts to swing at, when the model is measured for it. */
  chin: number | undefined
  /** The side that the long hair is on: -1 left, 1 right, 0 both. */
  hairSide: -1 | 0 | 1
  /** The bow at her neck, when the model has one. */
  bow: { x: number, y: number, radius: number } | undefined
}

interface Box { left: number, right: number, low: number, high: number }

/** The box of the shown meshes whose id matches, or `undefined` when there is none. */
function boxOf(core: ClothCore, name: RegExp): Box | undefined {
  let box: Box | undefined
  for (let drawable = 0; drawable < core.getDrawableCount(); drawable += 1) {
    if (!name.test(String(core.getDrawableId(drawable))) || core.getDrawableOpacity(drawable) < 0.05)
      continue
    const points = core.getDrawableVertices(drawable)
    for (let i = 0; i + 1 < points.length; i += 2) {
      const x = points[i]!
      const y = points[i + 1]!
      box = box
        ? { left: Math.min(box.left, x), right: Math.max(box.right, x), low: Math.min(box.low, y), high: Math.max(box.high, y) }
        : { left: x, right: x, low: y, high: y }
    }
  }
  return box
}

/** The share of the height of the skirt meshes, from their top, that is the sash and does not move. */
const WAIST_SHARE = 0.18

/**
 * Measures a model. It is to be called while every parameter is at its default. A model with no skirt or no
 * shoes by their names gives `undefined`, and is left alone.
 *
 * @param yawDeg - The direction of the model. Its long hair is measured when it does not face the front.
 * @param names - The clothes, the hair behind, and the parts of the head. The first of these is the face.
 */
export function measureCloth(core: ClothCore, yawDeg: number, names: ClothRule & { back: RegExp, head: readonly RegExp[] }): ClothModel | undefined {
  const skirt = boxOf(core, names.skirt)
  const shoes = boxOf(core, names.shoes)
  if (!skirt || !shoes || !(skirt.high > skirt.low))
    return undefined
  // Only the face has its low edge at the chin, so the other parts of the head do not stand in for it.
  const face = names.head[0] && boxOf(core, names.head[0])
  const hair = boxOf(core, names.back)
  const bow = boxOf(core, names.bow)
  let chin: number | undefined
  let hairSide: -1 | 0 | 1 = 0
  if (yawDeg !== 0 && hair) {
    // The back of the head shows no face, and the hair is on both sides there.
    chin = face ? face.low : skirt.high + (skirt.high - skirt.low) * 0.3
    if (face && Math.abs(yawDeg) < 135)
      hairSide = (hair.left + hair.right) > (face.left + face.right) ? 1 : -1
  }
  return {
    x: (skirt.left + skirt.right) / 2,
    half: (skirt.right - skirt.left) / 2,
    top: skirt.high - (skirt.high - skirt.low) * WAIST_SHARE,
    hem: skirt.low,
    sole: shoes.low,
    legs: (shoes.right - shoes.left) / 2,
    chin,
    hairSide,
    bow: bow ? { x: (bow.left + bow.right) / 2, y: (bow.low + bow.high) / 2, radius: (bow.right - bow.left) / 2 } : undefined,
  }
}

/** The places of a model in the window. */
export interface ClothLines {
  x: number
  half: number
  waist: number
  hem: number
  sole: number
  legs: number
  chin: number | undefined
  hairSide: -1 | 0 | 1
  bow: { x: number, y: number, radius: number } | undefined
}

/** Puts the places of a model into the window. The model is not turned or sheared there. */
export function clothLines(model: ClothModel, toWindow: { a: number, d: number, tx: number, ty: number }): ClothLines {
  const x = (at: number): number => toWindow.a * at + toWindow.tx
  const y = (at: number): number => toWindow.d * at + toWindow.ty
  const across = Math.abs(toWindow.a)
  return {
    x: x(model.x),
    half: model.half * across,
    waist: y(model.top),
    hem: y(model.hem),
    sole: y(model.sole),
    legs: model.legs * across,
    chin: model.chin === undefined ? undefined : y(model.chin),
    hairSide: model.hairSide,
    bow: model.bow ? { x: x(model.bow.x), y: y(model.bow.y), radius: model.bow.radius * across } : undefined,
  }
}

/** The limits, in points of the design window, and as a share for the flare. */
export const CLOTH_LIMITS = Object.freeze({
  /** How much wider the skirt gets, as a share of the distance from its middle. */
  flare: 0.09,
  /** How far the hem rises, or goes down. */
  rise: 4,
  /** How far the hem goes to a side. */
  sway: 4,
  /** How far the tips of the long hair go to a side. */
  tips: 5,
  /** How far the bow goes up or down. */
  bow: 1.4,
})

/** How the skirt is off its rest. */
export interface ClothState {
  /** From -1, pressed in and down, to 1, blown out and up. */
  puff: number
  /** The hem to the right, in points of the design window. */
  sway: number
  /** The angle of the long hair from straight down, as the pendulum of the hair says it. */
  hair: number
}

/** Below these, a move is not seen, and no mesh is touched. */
const DEAD_PUFF = 0.02
const DEAD_SWAY = 0.12
const DEAD_HAIR = 0.01

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, Number.isFinite(value) ? value : 0))
}

/**
 * The move of each point of the resting picture, or `undefined` when nothing moves.
 *
 * @param scale - Window points for one point of the design window.
 */
export function createClothDeform(lines: ClothLines, state: Readonly<ClothState>, scale: number): Deform | undefined {
  const length = lines.hem - lines.waist
  const spread = lines.half - lines.legs
  if (!(length > 0 && spread > 0 && scale > 0))
    return undefined
  const under = Math.max(lines.sole - lines.hem, 8 * scale)

  const puff = Math.abs(state.puff) < DEAD_PUFF ? 0 : clamp(state.puff, 1)
  const sway = Math.abs(state.sway) < DEAD_SWAY ? 0 : clamp(state.sway, CLOTH_LIMITS.sway) * scale
  const flare = puff * CLOTH_LIMITS.flare
  const rise = puff * CLOTH_LIMITS.rise * scale

  const fromChin = lines.chin === undefined ? 0 : lines.hem - lines.chin
  const tips = fromChin > 0 && Math.abs(state.hair) >= DEAD_HAIR
    ? clamp(-Math.sin(state.hair) * fromChin * 0.25, CLOTH_LIMITS.tips * scale)
    : 0

  // The bow lags behind her, and the skirt does too.
  const bow = lines.bow && puff !== 0 ? { ...lines.bow, reach: Math.max(lines.bow.radius * 1.6, 9 * scale), by: -puff * CLOTH_LIMITS.bow * scale } : undefined

  if (flare === 0 && sway === 0 && tips === 0 && !bow)
    return undefined

  return (point: Point): Point => {
    let { x, y } = point
    const dx = point.x - lines.x
    if (bow) {
      const near = 1 - Math.hypot(point.x - bow.x, point.y - bow.y) / bow.reach
      if (near > 0)
        y += bow.by * smooth(near)
    }
    // 1 at the hem, and nothing at the waist and under the soles.
    const depth = point.y <= lines.hem
      ? smooth((point.y - lines.waist) / length)
      : 1 - smooth((point.y - lines.hem) / under)
    if (depth > 0) {
      const outer = smooth((Math.abs(dx) - lines.legs) / spread)
      x += depth * (flare * clamp(dx, lines.half) + sway * (0.25 + 0.75 * outer))
      y -= depth * rise * outer
    }
    if (tips !== 0) {
      const down = point.y <= lines.hem ? smooth((point.y - lines.chin!) / fromChin) : depth
      // On one side only, the face, the arms, and the body stay where they are.
      const side = lines.hairSide === 0 ? 1 : smooth((lines.hairSide * dx - lines.legs) / spread)
      x += tips * down * side
    }
    return x === point.x && y === point.y ? point : { x, y }
  }
}
