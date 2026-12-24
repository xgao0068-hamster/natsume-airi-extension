/**
 * The displays as one desktop. Only the outer edges of the desktop are walls: a side of a display
 * with another display beside it, at the height of her figure, is open. Where two displays are
 * staggered, the part without a neighbor is still a wall.
 */
import type { Rect } from './geometry'
import type { World } from './physics'

/** One display: its full frame, and the places that the box may be on it. */
export interface Screen {
  bounds: Rect
  world: World
}

/** The vertical extent of the figure in the box. */
export interface Figure {
  /** The height of the box, from the top of the figure to its bottom. */
  bh: number
  /** The gap between the sole and the bottom of the box. */
  foot: number
  /** The middle of the figure, from the left edge of the box. */
  middle: number
}

/** Two displays are beside each other when their sides are this close, in points. */
const TOUCH = 2
/**
 * How far the figure may be above or below a neighbor and still go onto it, in points. It covers a
 * small stagger of two displays; she is then put on the floor or below the top of the new one.
 */
export const EDGE_SLACK = 40

/** The distance from a point to a rectangle. It is zero inside. */
function distance(r: Rect, x: number, y: number): number {
  return Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h))
}

/** The display that has a point, or else the nearest one. `screens` is not empty. */
export function screenAt(screens: readonly Screen[], x: number, y: number): Screen {
  return screens.reduce((best, screen) => distance(screen.bounds, x, y) < distance(best.bounds, x, y) ? screen : best)
}

/** Whether a figure with the bottom of its box at `base` fits in the height of a display. */
function fits(screen: Screen, base: number, figure: Figure): boolean {
  return base - figure.bh >= screen.bounds.y - EDGE_SLACK
    && base - figure.foot <= screen.bounds.y + screen.bounds.h + EDGE_SLACK
}

/** The last display that she can reach from `from` to one side, at the height of her figure. */
function farthest(screens: readonly Screen[], from: Screen, side: -1 | 1, base: number, figure: Figure): Screen {
  let here = from
  for (;;) {
    const edge = side > 0 ? here.bounds.x + here.bounds.w : here.bounds.x
    const next = screens.find(screen => screen !== here
      && Math.abs((side > 0 ? screen.bounds.x : screen.bounds.x + screen.bounds.w) - edge) <= TOUCH
      && fits(screen, base, figure))
    if (!next)
      return here
    here = next
  }
}

/**
 * The world for a box whose left edge is `x` and whose bottom is `base`. The floor and the top are
 * the ones of the display of the middle of her figure. The sides are the outer edges of the
 * displays that she can reach from it at this height.
 */
export function across(screens: readonly Screen[], x: number, base: number, figure: Figure): World {
  const here = screenAt(screens, x + figure.middle, base - figure.bh / 2)
  return {
    ...here.world,
    left: farthest(screens, here, -1, base, figure).world.left,
    right: farthest(screens, here, 1, base, figure).world.right,
  }
}
