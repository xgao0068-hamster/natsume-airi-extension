/**
 * The change from one model of her to another: a direction or a pose. It is a cut, with her eyes shut and her
 * body down (`swapWeight`): the new model shows and the old one is hidden in the same frame. It does not touch
 * Pixi, so a test can run it.
 */

import type { MotionState } from './pose-motion'

/** After such a message of the body, a change still counts as one of the throw for this long. */
export const THROW_SWITCH_MS = 250

/** Whether the change from one motion state to the next belongs to a throw. */
export function isThrowSwitch(from: MotionState, to: MotionState): boolean {
  return from === 'air' || to === 'air' || to === 'landing'
}

// Leave a frame at the bottom before the cut. A throw or catch cannot wait for a full turn.
export const TURN_LEAD_MS = 66
export const QUICK_LEAD_MS = 24
export const TURN_RISE_MS = 80

/** The dip and blink before a solid cut, followed by the rise. The eyelids handle reopening. */
export function swapWeight(sinceMs: number, leadMs: number): number {
  const progress = sinceMs < 0 ? 0 : sinceMs < leadMs
    ? Math.min(1, sinceMs / (leadMs * 0.7))
    : Math.max(0, 1 - (sinceMs - leadMs) / TURN_RISE_MS)
  return progress * progress * (3 - 2 * progress)
}

/**
 * Offsets of the shoe midpoint and the upper body in the standing art, in canvas pixels.
 * The side shoes point forward while the crown trails them. Move the old drawing into
 * the new stance before the cut, keeping the soles at ground level.
 */
export function turnAlignment(from: number, to: number): { feet: number, upper: number } {
  const stance = (yaw: number) => Math.sin(yaw * Math.PI / 180)
  const change = stance(to) - stance(from)
  return { feet: 80 * change, upper: -60 * change }
}

/** What the change needs of a model. */
export interface Layer {
  visible: boolean
  deltaTime: number
}

/** Shows `incoming` and hides the others. `visible` are the models on the screen now. */
export function showOnly<Model extends Layer>(incoming: Model, visible: readonly Model[]): void {
  // A hidden model did not update. Its first frame must not run the time that passed meanwhile.
  if (!incoming.visible)
    incoming.deltaTime = 0
  incoming.visible = true
  for (const model of visible) {
    if (model !== incoming)
      model.visible = false
  }
}
