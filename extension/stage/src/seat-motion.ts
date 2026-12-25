/**
 * The motion of the parts of the seat: the leaves and the stars that sway, and the glow that breathes.
 *
 * The frame loop of the stage drives it, so these parts move only in the frames that are drawn for her. A CSS
 * animation without end makes the whole window be composited at every refresh of the display, past the frame
 * rate of the stage. So each animation is paused as it is made, and only its time is set here. It does not touch
 * the page, so a test can run it.
 */

import type { Motion } from './seat-hint'

import { motionAnimation } from './seat-hint'

/** What is needed of an animation. */
export interface MotionHandle {
  pause: () => void
  cancel: () => void
  currentTime: unknown
}

/** One part of the drawing that moves. */
export interface SeatPart {
  target: { animate(keyframes: Keyframe[], options: KeyframeAnimationOptions): MotionHandle }
  motion: Motion
}

export class SeatMotion {
  private parts: readonly SeatPart[] = []
  /** `undefined` until the parts first move: a seat that never did is drawn at rest. */
  private animations: MotionHandle[] | undefined
  private ms = 0

  constructor(private readonly reducedMotion: () => boolean) {}

  /** The parts of a new drawing, or none. Their motion starts at its beginning. */
  set(parts: readonly SeatPart[]): void {
    for (const animation of this.animations ?? [])
      animation.cancel()
    this.animations = undefined
    this.parts = parts
  }

  /**
   * Brings the parts to the frame that is drawn now, `deltaMs` after the last one. When they may not move they
   * hold where they are, and they go on from there.
   */
  step(deltaMs: number, moves: boolean): void {
    if (!moves || this.parts.length === 0 || this.reducedMotion())
      return
    if (this.animations) {
      this.ms += deltaMs
    }
    else {
      this.ms = 0
      this.animations = this.parts.map(({ target, motion }) => {
        const { keyframes, timing } = motionAnimation(motion)
        const animation = target.animate(keyframes, timing)
        animation.pause()
        return animation
      })
    }
    for (const animation of this.animations)
      animation.currentTime = this.ms
  }
}
