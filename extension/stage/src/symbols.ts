/**
 * The rules of the comic marks beside her head: which one shows for a face, how long, how many at once, and
 * where. It does not touch the page, so a test can run it. `symbol-art.ts` draws a mark, and
 * `symbol-view.ts` puts the marks on their canvas. That canvas takes no part in the hit mask, so a press on a
 * mark goes through to what is behind the window.
 *
 * A mark shows when a face newly appears, and goes after a short time, however long the face stays. She
 * shows no mark while she is quiet, in a game, or in do-not-disturb: the main layer sends `perform.stop`
 * then, and sends no face.
 */

import type { ActionName, FaceName, SymbolName } from '../../shared/performances'
import type { Deform, FigureTransform, Point } from './figure-motion'
import type { Rect, Size } from './geometry'
import type { ChannelValues } from './performance-data'

import { ACTION_SYMBOLS, FACE_HOLD_DEFAULT_MS, FACE_SYMBOLS } from '../../shared/performances'
import { DESIGN_SIZE, transformPoint } from './figure-motion'
import { rectsOverlap } from './geometry'

/** How long a mark stays, with its way in and out. */
export const SYMBOL_MS = 2200
/** The marks of a flight go sooner. */
const SHORT_MS: Partial<Record<SymbolName, number>> = { stars: 1100, speedLines: 800, dust: 460 }
export const SYMBOL_IN_MS = 180
export const SYMBOL_OUT_MS = 260
export const MAX_SYMBOLS = 2
/** The size of a usual mark in the design window, in points. */
const SYMBOL_SIZE = 32
const SMALL_SCALE = 0.65
/** The time that the art of a mark is drawn at when nothing may move. */
export const STILL_MS = 1000

export type Slot = 'upperLeft' | 'upperRight' | 'top'

export interface ActiveSymbol {
  name: SymbolName
  startedAt: number
  endsAt: number
  small: boolean
  /** It came with a face, and goes when the face changes. */
  ofFace: boolean
  slot?: Slot
}

export interface FaceShow {
  /** The face was not on before. A face that only stays longer brings no new mark. */
  fresh: boolean
  idle?: boolean
  holdMs?: number
  /** `false`: no mark comes with this face. */
  symbols?: boolean
}

export function createSymbols() {
  let active: ActiveSymbol[] = []
  /** Until when she is thinking. A face or a word that comes before then is the idea. */
  let thinkingUntil = Number.NEGATIVE_INFINITY

  function add(name: SymbolName, nowMs: number, small: boolean, ofFace: boolean): void {
    if (active.some(item => item.name === name && item.endsAt - nowMs > SYMBOL_OUT_MS))
      return
    active.push({ name, startedAt: nowMs, endsAt: nowMs + (SHORT_MS[name] ?? SYMBOL_MS), small, ofFace })
    // The one that goes first makes room.
    while (active.length > MAX_SYMBOLS) {
      const first = active.reduce((best, item) => (item.endsAt < best.endsAt ? item : best))
      active = active.filter(item => item !== first)
    }
  }

  function endFaceMarks(nowMs: number): void {
    for (const item of active) {
      if (item.ofFace)
        item.endsAt = Math.min(item.endsAt, nowMs + SYMBOL_OUT_MS)
    }
  }

  return {
    get active(): readonly ActiveSymbol[] {
      return active
    },

    face(name: FaceName | 'neutral', nowMs: number, show: FaceShow): void {
      if (name === 'neutral') {
        thinkingUntil = Number.NEGATIVE_INFINITY
        endFaceMarks(nowMs)
        return
      }
      const holdMs = show.holdMs ?? FACE_HOLD_DEFAULT_MS
      if (!show.fresh) {
        if (name === 'thinking' && !show.idle)
          thinkingUntil = Math.max(thinkingUntil, nowMs + holdMs)
        return
      }
      const idea = name !== 'thinking' && !show.idle && nowMs < thinkingUntil
      thinkingUntil = name === 'thinking' && !show.idle ? nowMs + holdMs : Number.NEGATIVE_INFINITY
      endFaceMarks(nowMs)
      if (show.symbols === false)
        return
      const table = FACE_SYMBOLS[name]
      let names: readonly SymbolName[] = 'none' in table ? [] : table
      // A face of an idle time stays quiet. Only her sleep has a small mark.
      if (show.idle)
        names = names.filter(item => item === 'zzz')
      if (idea && names.length < MAX_SYMBOLS)
        add('bulb', nowMs, false, false)
      for (const item of names)
        add(item, nowMs, show.idle === true, true)
    },

    /** One mark that comes with no face. */
    mark(name: SymbolName, nowMs: number): void {
      add(name, nowMs, false, false)
    },

    action(name: ActionName, nowMs: number, idle = false): void {
      const symbol = ACTION_SYMBOLS[name]
      if (symbol)
        add(symbol, nowMs, idle, false)
    },

    /** She begins to speak. After a time of thought, that is the idea. */
    speech(nowMs: number): void {
      if (nowMs >= thinkingUntil)
        return
      thinkingUntil = Number.NEGATIVE_INFINITY
      endFaceMarks(nowMs)
      add('bulb', nowMs, false, false)
    },

    /** Every mark goes at once. */
    clear(): void {
      active = []
      thinkingUntil = Number.NEGATIVE_INFINITY
    },

    /** Drops the marks whose time is over and returns the others. */
    step(nowMs: number): readonly ActiveSymbol[] {
      active = active.filter(item => nowMs < item.endsAt)
      return active
    },
  }
}

export type Symbols = ReturnType<typeof createSymbols>

/** Where her head is in the window, at rest. */
export interface HeadBox {
  /** The middle from left to right. */
  x: number
  top: number
  eye: number
  chin: number
  halfWidth: number
}

/** The head, from the anchors of the art when they are read, else a guess from the drawn body. */
export function headBox(body: Rect, anchors: { x: number, top: number, eye: number, chin: number } | undefined): HeadBox {
  const found = anchors ?? { x: body.x + body.width / 2, top: body.y, eye: body.y + body.height * 0.3, chin: body.y + body.height * 0.42 }
  return { ...found, halfWidth: (found.chin - found.top) * 0.45 }
}

/** Which side of her head the screen sees. */
export type HeadView = 'front' | 'left' | 'right' | 'back'

export function headViewOf(yawDeg: number): HeadView {
  if (Math.abs(yawDeg) >= 135)
    return 'back'
  if (Math.abs(yawDeg) < 30)
    return 'front'
  return yawDeg < 0 ? 'left' : 'right'
}

/**
 * Where a point of the resting head is now: the head turns about the neck as the parameters say, and then
 * the whole character moves.
 */
export function followHead(head: HeadBox, values: Readonly<ChannelValues>, transform: Readonly<FigureTransform>, pivot: Point, deform?: Deform): (point: Point) => Point {
  const height = head.chin - head.top
  const roll = (values.headZ ?? 0) * 10 * Math.PI / 180
  const shiftX = (values.headX ?? 0) * height * 0.075
  const shiftY = -(values.headY ?? 0) * height * 0.055
  return (point) => {
    const dx = point.x - head.x
    const dy = point.y - head.chin
    const turned = {
      x: head.x + dx * Math.cos(roll) - dy * Math.sin(roll) + shiftX,
      y: head.chin + dx * Math.sin(roll) + dy * Math.cos(roll) + shiftY,
    }
    return transformPoint(transform, pivot, deform ? deform(turned) : turned)
  }
}

/** The marks that sit on the face itself. The others go beside the head or over it. */
type FaceMark = 'blush' | 'tear' | 'sigh' | 'gloom'

const SIZE_SCALE: Partial<Record<SymbolName, number>> = { sweat: 0.8, sweatBig: 1.2, blush: 0.7, tear: 0.6, sigh: 0.85, gloom: 1.2, swirl: 1.1, speedLines: 1.2, dust: 1.4 }

/** The places that a mark beside the head likes, the best first. */
const SLOTS: Readonly<Record<Exclude<SymbolName, FaceMark | 'dust'>, readonly Slot[]>> = Object.freeze({
  vein: ['upperRight', 'upperLeft', 'top'],
  sweat: ['upperRight', 'upperLeft', 'top'],
  sweatBig: ['upperRight', 'upperLeft', 'top'],
  question: ['upperRight', 'upperLeft', 'top'],
  exclaim: ['top', 'upperLeft', 'upperRight'],
  exclaimDouble: ['top', 'upperLeft', 'upperRight'],
  heart: ['upperRight', 'upperLeft', 'top'],
  flower: ['upperLeft', 'upperRight', 'top'],
  sparkle: ['upperLeft', 'upperRight', 'top'],
  swirl: ['top', 'upperLeft', 'upperRight'],
  zzz: ['upperRight', 'upperLeft', 'top'],
  ellipsis: ['upperRight', 'top', 'upperLeft'],
  note: ['upperLeft', 'upperRight', 'top'],
  bulb: ['top', 'upperLeft', 'upperRight'],
  crack: ['upperLeft', 'upperRight', 'top'],
  focus: ['top', 'upperLeft', 'upperRight'],
  scribble: ['upperRight', 'upperLeft', 'top'],
  stars: ['top', 'upperRight', 'upperLeft'],
  speedLines: ['top', 'upperLeft', 'upperRight'],
})

function isFaceMark(name: SymbolName): name is FaceMark {
  return name === 'blush' || name === 'tear' || name === 'sigh' || name === 'gloom'
}

/** The places of a mark on the face. The back of the head has none, apart from the gloom over the hair. */
function facePlaces(name: FaceMark, head: HeadBox, view: HeadView): Point[] {
  const height = head.chin - head.top
  const side = view === 'left' ? -1 : 1
  if (name === 'gloom')
    return [{ x: head.x, y: head.top + height * 0.22 }]
  if (view === 'back')
    return []
  if (name === 'tear')
    return [{ x: head.x + side * head.halfWidth * 0.45, y: head.eye + height * 0.14 }]
  if (name === 'sigh')
    return [{ x: head.x + (view === 'right' ? 1 : -1) * head.halfWidth * 0.72, y: head.chin - height * 0.1 }]
  const y = head.eye + height * 0.16
  return view === 'front'
    ? [{ x: head.x - head.halfWidth * 0.55, y }, { x: head.x + head.halfWidth * 0.55, y }]
    : [{ x: head.x + side * head.halfWidth * 0.3, y }]
}

function slotPlace(slot: Slot, head: HeadBox): Point {
  const height = head.chin - head.top
  if (slot === 'top')
    return { x: head.x, y: head.top - height * 0.14 }
  return { x: head.x + (slot === 'upperLeft' ? -1.05 : 1.05) * head.halfWidth, y: head.top + height * 0.12 }
}

function square(center: Point, size: number): Rect {
  return { x: center.x - size / 2, y: center.y - size / 2, width: size, height: size }
}

export interface PlacedSymbol {
  name: SymbolName
  /** The middle of the mark in the window. */
  x: number
  y: number
  size: number
  alpha: number
  /** The pop of the way in and out. */
  scale: number
  /** The time of the motion inside the art. */
  ms: number
}

export interface SymbolLayoutInput {
  nowMs: number
  head: HeadBox
  view: HeadView
  window: Size
  follow: (point: Point) => Point
  /** The bubble, while it is shown. */
  bubble?: Rect
  /** The marks only fade in and out. */
  reducedMotion?: boolean
  /** The point between her feet, for the dust of a landing. Without it the dust is at the foot of the window. */
  feet?: Point
}

/**
 * The place of each mark now. A mark beside the head keeps its slot, so it does not jump when another one
 * goes. It takes a slot that the bubble does not cover, and with the bubble on the right it likes the left
 * and the top first. No mark leaves the window.
 */
export function layoutSymbols(active: readonly ActiveSymbol[], input: SymbolLayoutInput): PlacedSymbol[] {
  const { nowMs, head, view, window, follow, bubble, reducedMotion } = input
  const placed: PlacedSymbol[] = []
  const taken = new Set<Slot>(active.flatMap(item => (item.slot ? [item.slot] : [])))
  const bubbleOnRight = bubble !== undefined && bubble.x + bubble.width / 2 > head.x
  for (const item of active) {
    const size = SYMBOL_SIZE * (window.height / DESIGN_SIZE.height) * (SIZE_SCALE[item.name] ?? 1) * (item.small ? SMALL_SCALE : 1)
    const age = Math.max(0, nowMs - item.startedAt)
    const left = Math.max(0, item.endsAt - nowMs)
    const alpha = Math.min(1, age / SYMBOL_IN_MS, left / SYMBOL_OUT_MS)
    let scale = 1
    if (!reducedMotion && age < SYMBOL_IN_MS) {
      // Grows past its size and settles.
      const u = age / SYMBOL_IN_MS - 1
      scale = 0.4 + 0.6 * (1 + 2.7 * u * u * u + 1.7 * u * u)
    }
    else if (!reducedMotion && left < SYMBOL_OUT_MS) {
      scale = 0.7 + 0.3 * left / SYMBOL_OUT_MS
    }

    let places: Point[]
    if (item.name === 'dust') {
      // At the ground, on both sides of the shoes. It stays there while her body moves.
      const feet = input.feet ?? { x: head.x, y: window.height }
      for (const side of [-1, 1]) {
        placed.push({
          name: item.name,
          x: Math.max(size / 2, Math.min(window.width - size / 2, feet.x + side * head.halfWidth * 1.15)),
          y: Math.max(size / 2, Math.min(window.height - size / 2, feet.y)),
          size,
          alpha: Math.max(0, alpha),
          scale,
          ms: reducedMotion ? STILL_MS : age,
        })
      }
      continue
    }
    if (isFaceMark(item.name)) {
      places = facePlaces(item.name, head, view)
    }
    else {
      const covered = (slot: Slot): boolean => bubble !== undefined && rectsOverlap(square(slotPlace(slot, head), size), bubble)
      if (!item.slot || covered(item.slot)) {
        if (item.slot)
          taken.delete(item.slot)
        const liked = SLOTS[item.name]
        const order = bubbleOnRight
          ? [...liked.filter(slot => slot !== 'upperRight'), 'upperRight' as const]
          : liked
        item.slot = order.find(slot => !taken.has(slot) && !covered(slot))
          ?? order.find(slot => !taken.has(slot))
          ?? order[0]!
        taken.add(item.slot)
      }
      places = [slotPlace(item.slot, head)]
    }

    for (const place of places) {
      const now = follow(place)
      placed.push({
        name: item.name,
        x: Math.max(size / 2, Math.min(window.width - size / 2, now.x)),
        y: Math.max(size / 2, Math.min(window.height - size / 2, now.y)),
        size,
        alpha: Math.max(0, alpha),
        scale,
        ms: reducedMotion ? STILL_MS : age,
      })
    }
  }
  return placed
}
