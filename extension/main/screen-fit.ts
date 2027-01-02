import type { Point, Rect } from './ports'
import { FRAME_SIZE } from '../shared/stage-frame'
import { containsPoint, windowAt, workAreaFor } from './geometry'

/** The largest size whose window is no taller than this, to three places. */
export function maxScaleFor(height: number): number {
  return Math.max(0.1, Math.floor(height * 1000 / FRAME_SIZE.height) / 1000)
}

/** The work area that has her feet. Without one it is the one of the center of her window. */
export function workAreaOfFeet(areas: readonly Rect[], primary: Rect, feet: Point, scale: number): Rect {
  // A work area does not have its bottom edge, and on the Dock that is where her feet are.
  const above = { x: feet.x, y: feet.y - 1 }
  return areas.find(area => containsPoint([area], above)) ?? workAreaFor(areas, primary, windowAt(feet, scale))
}
