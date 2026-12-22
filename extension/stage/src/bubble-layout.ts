import type { Rect, Size } from './geometry'

import { clamp, intersectRects, rectBottom, rectRight } from './geometry'

/**
 * Where the bubble goes in the window.
 *
 * The window has a fixed size, so the bubble must fit inside it, and inside the part of it that is
 * on the screen. The bubble never covers the face. It tries four places in this order and takes the
 * first one where the whole text fits:
 *
 * 1. above the head,
 * 2. beside the head, on the side toward the middle of the screen,
 * 3. beside the head, on the other side,
 * 4. below the head, over the body.
 *
 * Inside a place, the bubble leans toward the middle of the screen: it is fixed to the edge of the
 * face that is nearer to the window edge, and it grows the other way.
 * When no place fits the whole text, the bubble takes the largest place and the text scrolls.
 */

export type BubbleSpot = 'above' | 'near-side' | 'far-side' | 'below'

export interface BubbleLayoutInput {
  /** The part of the window that is on the screen, in window coordinates. */
  visible: Rect
  /** The head and the face. The bubble does not cover it. */
  keepClear: Rect | undefined
  /** The side of the window that is toward the middle of the screen. */
  towardCenter: 'left' | 'right'
  /** The size of the bubble when the text wraps at the given width. Padding and border are in it. */
  measure: (maxWidth: number) => Size
  /** The gap to the edge of the visible area. */
  margin?: number
  /** The gap to the face. */
  gap?: number
  maxWidth?: number
  minWidth?: number
}

export interface BubblePlacement {
  rect: Rect
  spot: BubbleSpot
  /** The text does not fit in the place. The bubble shows part of it and scrolls. */
  scrolls: boolean
}

interface Zone {
  spot: BubbleSpot
  area: Rect
  /** For a place beside the face: the edge of the place that is next to the face. */
  faceEdge?: 'left' | 'right'
}

const defaultMargin = 8
const defaultGap = 8
const defaultMaxWidth = 280
const defaultMinWidth = 112
/** The widths that the bubble tries inside a place, from wide to narrow. */
const widthSteps = [1, 0.8, 0.6, 0.45]

function inset(rect: Rect, amount: number): Rect {
  const width = Math.max(0, rect.width - amount * 2)
  const height = Math.max(0, rect.height - amount * 2)
  return { x: rect.x + amount, y: rect.y + amount, width, height }
}

function zonesOf(safe: Rect, keepClear: Rect | undefined, towardCenter: 'left' | 'right', gap: number): Zone[] {
  if (!keepClear)
    return [{ spot: 'above', area: safe }]

  const above: Rect = { x: safe.x, y: safe.y, width: safe.width, height: keepClear.y - gap - safe.y }
  const rightOfFace: Rect = {
    x: rectRight(keepClear) + gap,
    y: safe.y,
    width: rectRight(safe) - (rectRight(keepClear) + gap),
    height: safe.height,
  }
  const leftOfFace: Rect = {
    x: safe.x,
    y: safe.y,
    width: keepClear.x - gap - safe.x,
    height: safe.height,
  }
  const below: Rect = {
    x: safe.x,
    y: rectBottom(keepClear) + gap,
    width: safe.width,
    height: rectBottom(safe) - (rectBottom(keepClear) + gap),
  }
  // The right of the face has the face on its left edge, and the left of the face on its right edge.
  const near: Zone = towardCenter === 'right'
    ? { spot: 'near-side', area: rightOfFace, faceEdge: 'left' }
    : { spot: 'near-side', area: leftOfFace, faceEdge: 'right' }
  const far: Zone = towardCenter === 'right'
    ? { spot: 'far-side', area: leftOfFace, faceEdge: 'right' }
    : { spot: 'far-side', area: rightOfFace, faceEdge: 'left' }
  return [
    { spot: 'above', area: above },
    near,
    far,
    { spot: 'below', area: below },
  ]
}

/** Puts a bubble of a given size in a place and leans it toward the middle of the screen. */
function positionInZone(zone: Zone, size: Size, keepClear: Rect | undefined, towardCenter: 'left' | 'right'): Rect {
  const { area, spot } = zone
  let x: number
  let y: number

  if (spot === 'near-side' || spot === 'far-side') {
    // Beside the face: the edge next to the face is fixed.
    x = zone.faceEdge === 'left' ? area.x : rectRight(area) - size.width
    // The top lines up with the top of the face, and moves up when the bottom would leave the place.
    const wantedTop = keepClear ? keepClear.y : area.y
    y = clamp(wantedTop, area.y, Math.max(area.y, rectBottom(area) - size.height))
  }
  else if (spot === 'above' && keepClear) {
    // Above the head: the bubble sits just over the head and grows toward the middle of the screen.
    x = towardCenter === 'right' ? keepClear.x : rectRight(keepClear) - size.width
    y = rectBottom(area) - size.height
  }
  else if (spot === 'below') {
    x = towardCenter === 'right' ? area.x : rectRight(area) - size.width
    y = area.y
  }
  else {
    x = towardCenter === 'right' ? area.x : rectRight(area) - size.width
    y = area.y
  }

  return {
    x: clamp(x, area.x, Math.max(area.x, rectRight(area) - size.width)),
    y: clamp(y, area.y, Math.max(area.y, rectBottom(area) - size.height)),
    width: size.width,
    height: size.height,
  }
}

export function placeBubble(input: BubbleLayoutInput): BubblePlacement {
  const margin = input.margin ?? defaultMargin
  const gap = input.gap ?? defaultGap
  const maxWidth = input.maxWidth ?? defaultMaxWidth
  const minWidth = input.minWidth ?? defaultMinWidth
  const safe = inset(input.visible, margin)
  const keepClear = input.keepClear && intersectRects(input.keepClear, safe) ? input.keepClear : undefined
  const zones = zonesOf(safe, keepClear, input.towardCenter, gap)

  // The first place where the whole text fits.
  for (const zone of zones) {
    if (zone.area.width < minWidth || zone.area.height <= 0)
      continue
    const top = Math.min(maxWidth, zone.area.width)
    for (const step of widthSteps) {
      const width = Math.max(minWidth, Math.floor(top * step))
      if (width > zone.area.width)
        continue
      const size = input.measure(width)
      if (size.width <= zone.area.width + 0.5 && size.height <= zone.area.height + 0.5)
        return { rect: positionInZone(zone, size, keepClear, input.towardCenter), spot: zone.spot, scrolls: false }
      if (width === minWidth)
        break
    }
  }

  // No place holds the whole text. The largest place takes as much as it can, and the text scrolls.
  const usable = zones.filter(zone => zone.area.width >= minWidth && zone.area.height > 0)
  const largest = usable.reduce<Zone | undefined>((best, zone) => {
    if (!best)
      return zone
    return zone.area.width * zone.area.height > best.area.width * best.area.height ? zone : best
  }, undefined)

  if (!largest) {
    // A visible area that is narrower than the two margins has no room for them. In that direction
    // the bubble takes the visible area itself.
    const across = safe.width > 0 ? safe : input.visible
    const down = safe.height > 0 ? safe : input.visible
    const width = Math.min(maxWidth, across.width)
    const height = Math.min(input.measure(width).height, down.height)
    return {
      rect: { x: across.x, y: down.y, width, height },
      spot: 'above',
      scrolls: true,
    }
  }

  const width = Math.min(maxWidth, largest.area.width)
  const size = input.measure(width)
  const fitted: Size = { width: Math.min(size.width, largest.area.width), height: largest.area.height }
  return { rect: positionInZone(largest, fitted, keepClear, input.towardCenter), spot: largest.spot, scrolls: true }
}

/**
 * The part of the window that is on the screen, in window coordinates.
 *
 * @param windowRect - The window in screen points.
 * @param available - The work area of the screen, in screen points. The menu bar and the Dock are not in it.
 */
export function visibleAreaInWindow(windowRect: Rect, available: Rect): Rect {
  const onScreen = intersectRects(windowRect, available)
  if (!onScreen)
    return { x: 0, y: 0, width: windowRect.width, height: windowRect.height }
  return { x: onScreen.x - windowRect.x, y: onScreen.y - windowRect.y, width: onScreen.width, height: onScreen.height }
}

/** The side of the window that is toward the middle of the work area. */
export function sideTowardCenter(windowRect: Rect, available: Rect): 'left' | 'right' {
  const windowCenter = windowRect.x + windowRect.width / 2
  const screenCenter = available.x + available.width / 2
  return windowCenter < screenCenter ? 'right' : 'left'
}
