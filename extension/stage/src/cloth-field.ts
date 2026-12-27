/**
 * Lets the skirt follow her a little late: a move of the drawn picture, below the waist, on top of the pose.
 *
 * The art does not keep the skirt in meshes of its own. In the side directions the apron is painted into the
 * meshes of the bodice, and pieces of the clothes are painted into the meshes of the hair. For the skirt
 * every point is moved by one smooth function of its place in the window: meshes that lie on
 * each other move as one, no seam can open, and nothing is carried away. The function is zero above the waist
 * and under the soles, and it grows from the legs out, so her feet and her legs stand still.
 *
 * The long hair of the side and back directions swings by the same kind of move: from the chin down, on the
 * side that the hair is on. Only the free points of a lock get this extra move.
 *
 * A soft skirt (PRO-1261) does not move as one: five places along the hem each have their own puff and sway, so
 * that a wave runs along the edge, the frill and the apron come a beat later, and the air moves the hem. All of
 * it is still one smooth function of the place.
 *
 * No triangle can turn over: the amounts are a small share of the distances that they are spread over.
 * All places are in the window, where `y` goes down. It does not touch Pixi or Live2D, so a test can run it.
 */

import type { Deform, Point } from './figure-motion'
import { SMALL_CLOTH } from './softness'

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
  /** The shoes of art that has no mesh with the name of `shoes`. */
  heels?: RegExp
  bow: RegExp
}

export const NATSUME_CLOTH: ClothRule = Object.freeze({
  skirt: /^ArtMeshBottomwear/,
  shoes: /^ArtMeshFootwear/,
  // The side models with legs that walk: the near heel and the far one.
  heels: /^ArtMeshLayer3?$/,
  bow: /^ArtMeshNeckwear/,
})

/**
 * The poses whose skirt does not follow her: the sit pose lies on the seat, the poses of the air draw what
 * the skirt does by themselves, and in the squat it is gathered under her. A pose with other names adds a line
 * here.
 */
export const CLOTH_RULES: Readonly<Record<string, ClothRule | null>> = Object.freeze({ sit: null, toss_up: null, fall_flail: null, land_cushion: null, crouchWatch: null })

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
  const shoes = boxOf(core, names.shoes) ?? (names.heels && boxOf(core, names.heels))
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
  /** The soft parts, which then take the place of `puff` and `sway` for the skirt and the bow. */
  soft?: ClothSoft
}

/** How a piece of cloth is off its rest: as `puff` and `sway` of the skirt. */
export interface ClothOff { puff: number, sway: number }

/** The soft parts of the clothes, as the springs of `soft.ts` have them. */
export interface ClothSoft {
  /** At places along the hem, from left to right. */
  puff: readonly number[]
  sway: readonly number[]
  frill: ClothOff
  apron: ClothOff
  bow: ClothOff
  /** How far the air moves the hem at each of the places, in points of the design window. */
  breeze: readonly number[]
}

/** Below these, a move is not seen, and no mesh is touched. */
const DEAD_PUFF = 0.02
const DEAD_SWAY = 0.12
const DEAD_HAIR = 0.001
/** The air moves the hem by little, and less than this is not seen. */
const DEAD_BREEZE = 0.05
/** No place of the hem is farther from the middle one than this, or the skirt would fold. */
const PUFF_APART = 0.5
const SWAY_APART = 1.5
/** The frill takes over from the skirt from this share of the way down to the hem. */
const FRILL_FROM = 0.6
/** The apron is this share of the width of the skirt, to each side of the middle. */
const APRON_SHARE = 0.55

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, Number.isFinite(value) ? value : 0))
}

/** The values of the places of the hem, each near the middle one, and none that is too small to see. */
function columns(values: readonly number[], dead: number, limit: number, apart: number): number[] {
  const seen = values.map(value => Math.abs(value) < dead ? 0 : clamp(value, limit))
  const middle = seen[seen.length >> 1] ?? 0
  return seen.map(value => middle + clamp(value - middle, apart))
}

/** The value at a place across the skirt, from -1 at its left side to 1 at its right. */
function across(values: readonly number[], u: number): number {
  const at = (u + 1) / 2 * (values.length - 1)
  const from = Math.max(0, Math.min(values.length - 2, Math.floor(at)))
  return values[from]! + (values[from + 1]! - values[from]!) * smooth(at - from)
}

/**
 * The move of each point of the resting picture, or `undefined` when nothing moves.
 *
 * @param scale - Window points for one point of the design window.
 * @param free - Per-vertex shares for long hair. A direct sample shows a free tip.
 * The renderer selects the actual share with forMesh, defaulting to fabric.
 */
export function createClothDeform(lines: ClothLines, state: Readonly<ClothState>, scale: number, free?: ReadonlyMap<number, Float32Array>): Deform | undefined {
  const length = lines.hem - lines.waist
  const spread = lines.half - lines.legs
  if (!(length > 0 && spread > 0 && scale > 0))
    return undefined
  const under = Math.max(lines.sole - lines.hem, 8 * scale)

  const { soft } = state
  const puff = Math.abs(state.puff) < DEAD_PUFF ? 0 : clamp(state.puff, 1)
  const sway = Math.abs(state.sway) < DEAD_SWAY ? 0 : clamp(state.sway, CLOTH_LIMITS.sway) * scale
  // The places of a soft hem, and whether any of them, or a small cloth, is off its rest.
  const hem = soft && {
    puff: columns(soft.puff, DEAD_PUFF, 1, PUFF_APART),
    sway: columns(soft.sway, DEAD_SWAY, CLOTH_LIMITS.sway, SWAY_APART),
    breeze: soft.breeze.map(value => Math.abs(value) < DEAD_BREEZE ? 0 : value),
  }
  const late = soft !== undefined && [soft.frill, soft.apron].some(part => Math.abs(part.puff) >= DEAD_PUFF || Math.abs(part.sway) >= DEAD_SWAY)
  const skirt = hem
    ? late || [...hem.puff, ...hem.sway, ...hem.breeze].some(value => value !== 0)
    : puff !== 0 || sway !== 0

  const fromChin = lines.chin === undefined ? 0 : lines.hem - lines.chin
  // Reach the limit gradually and keep the slope low through the middle
  // of a swing too, where the last spring of the lock moves fastest.
  const limit = CLOTH_LIMITS.tips * scale
  const tips = fromChin > 0 && Number.isFinite(state.hair) && Math.abs(state.hair) >= DEAD_HAIR
    ? limit * Math.tanh(-Math.sin(state.hair) * fromChin * 0.09 / limit)
    : 0

  // The bow lags behind her, and the skirt does too. A soft bow has a spring of its own.
  const lag = soft
    ? { puff: Math.abs(soft.bow.puff) < DEAD_PUFF ? 0 : clamp(soft.bow.puff, 1), sway: Math.abs(soft.bow.sway) < DEAD_SWAY ? 0 : clamp(soft.bow.sway, CLOTH_LIMITS.sway) }
    : { puff, sway: 0 }
  const bow = lines.bow && (lag.puff !== 0 || lag.sway !== 0)
    ? { ...lines.bow, reach: Math.max(lines.bow.radius * 1.6, 9 * scale), by: -lag.puff * CLOTH_LIMITS.bow * scale, to: lag.sway * 0.25 * scale }
    : undefined

  if (!skirt && tips === 0 && !bow)
    return undefined

  // Every point of a skirt passes here in every frame, so what is nothing for a point is not worked out.
  const air = hem !== undefined && hem.breeze.some(value => value !== 0)
  const apronHalf = lines.half * APRON_SHARE
  /** What `softened` found. It is kept here so that no point makes an object for it. */
  let softX = 0
  let softY = 0
  /** The frill, the apron, and the air, where the skirt of the point is at `depth`. */
  const softened = (point: Point, depth: number, dx: number, outer: number, here: ClothOff): void => {
    const u = clamp(dx / lines.half, 1)
    const side = 0.25 + 0.75 * outer
    softX = air ? depth * side * across(hem!.breeze, u) * scale : 0
    softY = 0
    // The frill begins below `FRILL_FROM`.
    if (depth > FRILL_FROM) {
      const band = smooth((depth - FRILL_FROM) / (1 - FRILL_FROM))
      const behind = clamp(soft!.frill.puff - here.puff, SMALL_CLOTH.behind)
      const aside = clamp(soft!.frill.sway - here.sway, SWAY_APART)
      // While the frill is behind, it ripples.
      const ripple = (behind + aside / CLOTH_LIMITS.sway) * SMALL_CLOTH.ripple * Math.sin(2 * Math.PI * u)
      softX += band * side * aside * scale
      softY -= band * outer * (behind * CLOTH_LIMITS.rise + ripple) * scale
    }
    // The apron lies in front, above the hem only, so that it never moves a leg.
    if (point.y < lines.hem && Math.abs(dx) < apronHalf) {
      const apron = depth * (1 - smooth(Math.abs(dx) / apronHalf)) * smooth((lines.hem - point.y) / (length * 0.25))
      softX += apron * clamp(soft!.apron.sway - here.sway, SWAY_APART) * SMALL_CLOTH.apron * scale
      softY -= apron * clamp(soft!.apron.puff - here.puff, SMALL_CLOTH.behind) * SMALL_CLOTH.apron * CLOTH_LIMITS.rise * scale
    }
  }

  const move = (point: Point, swing: number): Point => {
    let { x, y } = point
    const dx = point.x - lines.x
    if (bow) {
      const near = 1 - Math.hypot(point.x - bow.x, point.y - bow.y) / bow.reach
      if (near > 0) {
        x += bow.to * smooth(near)
        y += bow.by * smooth(near)
      }
    }
    // 1 at the hem, and nothing at the waist and under the soles.
    const depth = point.y <= lines.hem
      ? smooth((point.y - lines.waist) / length)
      : 1 - smooth((point.y - lines.hem) / under)
    if (depth > 0 && skirt) {
      const outer = smooth((Math.abs(dx) - lines.legs) / spread)
      const u = clamp(dx / lines.half, 1)
      const here = hem ? { puff: across(hem.puff, u), sway: across(hem.sway, u) } : { puff, sway: sway / scale }
      x += depth * (here.puff * CLOTH_LIMITS.flare * clamp(dx, lines.half) + here.sway * scale * (0.25 + 0.75 * outer))
      y -= depth * here.puff * CLOTH_LIMITS.rise * scale * outer
      if (hem) {
        softened(point, depth, dx, outer, here)
        x += softX
        y += softY
      }
    }
    if (swing !== 0) {
      const down = point.y <= lines.hem ? smooth((point.y - lines.chin!) / fromChin) : depth
      // On one side only, the face, the arms, and the body stay where they are.
      const side = lines.hairSide === 0 ? 1 : smooth((lines.hairSide * dx - lines.legs) / spread)
      x += swing * down * side
    }
    return x === point.x && y === point.y ? point : { x, y }
  }
  const deform: Deform = point => move(point, tips)
  if (tips !== 0) {
    const fabric: Deform = point => move(point, 0)
    fabric.top = Math.min(lines.waist, bow ? bow.y - bow.reach : lines.waist)
    deform.forMesh = (drawable) => {
      const weights = free?.get(drawable)
      if (!weights)
        return skirt || bow ? fabric : undefined
      return (point, vertex = 0) => move(point, tips * weights[vertex]!)
    }
  }
  // The highest point that this move reaches.
  deform.top = Math.min(lines.waist, bow ? bow.y - bow.reach : lines.waist, tips !== 0 ? lines.chin! : lines.waist)
  return deform
}
