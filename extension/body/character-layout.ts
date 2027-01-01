/**
 * The layout of the character from what the world says, and small rules of rectangles. Nothing here has state.
 */
import type { Rect } from './geometry'
import type { World } from './physics'
import type { WorldInfo, Layout, SitLayout } from './character-types'

import { MOVE_EPSILON, MIN_RATE } from './character-constants'
import { same } from './window-rules'
import { SEAT } from './window-seat'

export function areaOf(area: { x: number, y: number, width: number, height: number }): Rect {
  return { x: area.x, y: area.y, w: area.width, h: area.height }
}

/**
 * The places that the box may be on a display. The stage window stays below the top of the area, so the top of
 * the figure can go no higher than `figureTop` below it. The system does not promise this for a panel window:
 * the body process keeps it here, and the main layer keeps a dragged window below the top of the display.
 */
export function worldOf(area: Rect, lay: Pick<Layout, 'fig' | 'boxHeight' | 'foot' | 'figureTop'>): World {
  const left = area.x - lay.fig.l
  const right = Math.max(left, area.x + area.w - lay.fig.r)
  return { left, right, top: area.y + lay.figureTop, bh: lay.boxHeight, floor: area.y + area.h + lay.foot }
}

export function hasPoint(area: Rect, x: number, y: number): boolean {
  return x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h
}

/** The distance from a point to a rectangle. It is zero inside. */
export function distanceTo(area: Rect, x: number, y: number): number {
  return Math.hypot(Math.max(area.x - x, 0, x - area.x - area.w), Math.max(area.y - y, 0, y - area.y - area.h))
}

export function layoutOf(info: WorldInfo): Layout {
  const primary = areaOf(info.workArea)
  const areas = info.workAreas && info.workAreas.length > 0 ? info.workAreas.map(areaOf) : [primary]
  const figure = info.figure
  const bottom = Math.min(info.windowHeight, figure.y + figure.height)
  const foot = Math.max(0, info.windowHeight - bottom)
  const boxHeight = Math.max(1, info.windowHeight - figure.y)
  const fig = { l: figure.x, r: figure.x + figure.width }
  const sit = sitLayoutOf(info, boxHeight, fig)
  return {
    workArea: primary,
    displayArea: primary,
    displayBounds: info.displayBounds?.map(areaOf) ?? [],
    fullscreen: false,
    areas,
    primary,
    windowWidth: info.windowWidth,
    windowHeight: info.windowHeight,
    boxHeight,
    foot,
    figureTop: figure.y,
    figureBottom: bottom,
    fig,
    sit,
    world: worldOf(primary, { fig, boxHeight, foot, figureTop: figure.y }),
    ownWindowId: info.ownWindowId,
    smooth: info.displayRates !== undefined,
    rates: info.displayRates ?? [],
    rate: MIN_RATE,
    stride: info.stride !== undefined && info.stride > 0 ? info.stride : undefined,
  }
}

function sitLayoutOf(info: WorldInfo, boxHeight: number, fig: { l: number, r: number }): SitLayout | undefined {
  const sit = info.sit
  if (!sit)
    return undefined
  const height = sit.seatY - info.figure.y
  // The seat is below the head, and the soles are not above the seat. Anything else is a measure that went wrong.
  if (!(height > 0 && sit.bottom >= sit.seatY && sit.seatY < info.windowHeight && boxHeight > 0))
    return undefined
  return {
    k: height / SEAT.headroom,
    drop: info.windowHeight - sit.seatY,
    legFoot: Math.max(0, info.windowHeight - sit.bottom),
    height,
    center: (fig.l + fig.r) / 2,
  }
}

export function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  return a !== undefined && b !== undefined && same(a, b, MOVE_EPSILON)
}
