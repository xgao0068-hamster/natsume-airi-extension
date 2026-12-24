/**
 * Which part of her a tap is on, by its height alone. The model has no hit areas for the face, the skirt, and
 * the feet, so they are told apart by their share of the height.
 */

export type TapZone = 'head' | 'face' | 'body' | 'skirt' | 'feet'

/** Above this share of the height from the top of her head to her chin is her hair. Below it is her face. */
export const HEAD_SHARE = 0.55
/** The shares of the height from the chin to the soles where the skirt and the feet begin. */
export const SKIRT_FROM = 0.4
export const FEET_FROM = 0.72

/** `top`, `chin`, and `bottom` are heights in the window, growing downward. The point is on her body already. */
export function tapZone(y: number, top: number, chin: number, bottom: number): TapZone {
  if (y <= chin)
    return y <= top + (chin - top) * HEAD_SHARE ? 'head' : 'face'
  const share = (y - chin) / Math.max(1, bottom - chin)
  return share < SKIRT_FROM ? 'body' : share < FEET_FROM ? 'skirt' : 'feet'
}
