import type { Rect } from './ports'
import type { StageWindowPort } from './stage-window'
import { FRAME_SIZE, frameIn } from '../shared/stage-frame'
import { containsPoint, sizeForScale, workAreaFor } from './geometry'

/** The largest size whose window is no taller than this, to three places. */
export function maxScaleFor(height: number): number {
  return Math.max(0.1, Math.floor(height * 1000 / FRAME_SIZE.height) / 1000)
}

/** The work area that has the feet of a window. Without one it is the one of its center. */
export function workAreaOfFeet(areas: readonly Rect[], primary: Rect, window: Rect): Rect {
  const feet = { x: window.x + window.width / 2, y: window.y + window.height - 1 }
  return areas.find(area => containsPoint([area], feet)) ?? workAreaFor(areas, primary, window)
}

/** What to add to the left side of the frame at the size `from` for the one at `to` around the same middle. */
export function frameShift(from: number, to: number): number {
  return (frameIn(sizeForScale(from)).width - frameIn(sizeForScale(to)).width) / 2
}

/** The place that each window was last asked to take. */
const asked = new WeakMap<StageWindowPort, Rect>()

export function rememberPlace(window: StageWindowPort, bounds: Rect): void {
  asked.set(window, { ...bounds })
}

/** Moves the window, and keeps where it was asked to be. */
export function placeWindow(window: StageWindowPort, bounds: Rect): void {
  window.setBounds(bounds)
  rememberPlace(window, bounds)
}

export function forgetPlace(window: StageWindowPort): void {
  asked.delete(window)
}

/**
 * Where she is meant to be. The system does not let the top of a window above the menu bar: it pushes the whole
 * window down, and the bottom edge of it is then no longer where she stands. Such a window, of the same size and
 * left side and not higher than asked, counts as being where it was asked to be.
 */
export function placedBounds(window: StageWindowPort): Rect {
  const now = window.getBounds()
  const meant = asked.get(window)
  const pushed = meant !== undefined && meant.width === now.width && meant.height === now.height
    && meant.x === now.x && now.y >= meant.y
  return pushed ? { ...meant } : now
}
