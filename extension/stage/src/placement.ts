import type { Rect, Size } from './geometry'

import { FOOT_GAP, frameIn } from '../../shared/stage-frame'

/**
 * Where the stage puts the body in its window.
 *
 * The window has a fixed size, and the main layer treats its bottom edge as the ground. So her feet
 * stand on the bottom edge, and her body is centered. Her size comes from the frame in the window, not from
 * the whole width (see `stage-frame.ts`). The body takes the lower part of the window
 * and leaves the top free, where the bubble goes first.
 *
 * All directions of a pose share one canvas, so they share one placement. Turning then does not move her.
 */

export interface StandFit {
  /** The scale of the model. */
  scale: number
  /** The position of the pivot of the model in the window. */
  x: number
  y: number
}

export interface StandFitOptions {
  /** The share of the window height that the body takes. */
  heightFill: number
  /** The most that the body may take of the width of the frame. */
  widthFill: number
  /** The gap between the feet and the bottom edge, in pixels. */
  bottomPad: number
}

export const defaultStandFitOptions: Readonly<StandFitOptions> = Object.freeze({
  heightFill: 0.82,
  widthFill: 0.94,
  bottomPad: FOOT_GAP,
})

export interface Point {
  x: number
  y: number
}

/**
 * Fits the drawn area of a model into the window.
 *
 * @param art - The area that the model draws, in the local space of the model.
 * @param pivot - The point of the local space that `x` and `y` of the result refer to.
 * @returns `undefined` when the drawn area has no size.
 */
export function computeStandFit(
  window: Size,
  art: Rect,
  pivot: Point,
  options: Partial<StandFitOptions> = {},
): StandFit | undefined {
  const { heightFill, widthFill, bottomPad } = { ...defaultStandFitOptions, ...options }
  if (!(art.width > 0 && art.height > 0 && window.width > 0 && window.height > 0))
    return undefined

  const scale = Math.min((window.height * heightFill) / art.height, (frameIn(window).width * widthFill) / art.width)
  if (!(scale > 0 && Number.isFinite(scale)))
    return undefined

  const artCenterX = art.x + art.width / 2
  const artBottom = art.y + art.height
  return {
    scale,
    x: window.width / 2 - scale * (artCenterX - pivot.x),
    y: window.height - bottomPad - scale * (artBottom - pivot.y),
  }
}

/** The drawn area in the window, after the fit. */
export function artInWindow(fit: StandFit, art: Rect, pivot: Point): Rect {
  return {
    x: fit.x + fit.scale * (art.x - pivot.x),
    y: fit.y + fit.scale * (art.y - pivot.y),
    width: fit.scale * art.width,
    height: fit.scale * art.height,
  }
}

/**
 * The part of the body that the bubble must keep clear: the head and the face.
 *
 * It is the upper part of the drawn area, a little narrower than the area, because the hair and the
 * shoulders are wider than the face.
 */
export function faceRegion(body: Rect, chinY?: number): Rect {
  const insetX = body.width * 0.15
  // Reserve a little extra room for the motion of the head. If the anchors are still
  // loading, keep the whole upper half clear.
  const bottom = chinY === undefined ? body.y + body.height * 0.5 : chinY + body.height * 0.035
  return {
    x: body.x + insetX,
    y: body.y,
    width: body.width - insetX * 2,
    height: Math.max(0, bottom - body.y),
  }
}
