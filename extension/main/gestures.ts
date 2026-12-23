/** What a stream of pointer places says: a rub over her head, and a shake while she is held. */

import type { Point } from './ports'

/** A move of less than this is noise, in points. */
const RUB_MIN_STEP = 6
/** The turns of direction must come within this time. */
const RUB_WINDOW_MS = 1500
/** This many turns make a rub. */
const RUB_TURNS = 3

/** The pointer goes to and fro over her head, with no button down. */
export class RubDetector {
  private lastX: number | undefined
  private direction = 0
  private turns: number[] = []

  reset(): void {
    this.lastX = undefined
    this.direction = 0
    this.turns = []
  }

  /** One place of the pointer. `onHead` says whether it is over her head. It returns whether this is a rub. */
  push(point: Point, onHead: boolean, nowMs: number): boolean {
    if (!onHead) {
      this.reset()
      return false
    }
    if (this.lastX === undefined) {
      this.lastX = point.x
      return false
    }
    const step = point.x - this.lastX
    if (Math.abs(step) < RUB_MIN_STEP)
      return false
    this.lastX = point.x
    const direction = Math.sign(step)
    const turned = this.direction !== 0 && direction !== this.direction
    this.direction = direction
    if (!turned)
      return false
    this.turns = [...this.turns.filter(at => nowMs - at < RUB_WINDOW_MS), nowMs]
    return this.turns.length >= RUB_TURNS
  }
}

/** A speed to the side above this counts for a shake, in points per second. */
const SHAKE_SPEED = 700
const SHAKE_WINDOW_MS = 1500
const SHAKE_TURNS = 4

/** She is shaken fast from side to side while held. */
export class ShakeDetector {
  private direction = 0
  private turns: number[] = []

  reset(): void {
    this.direction = 0
    this.turns = []
  }

  /** The speed of the pointer to the side. It returns whether this is a shake. */
  push(speedX: number, nowMs: number): boolean {
    if (Math.abs(speedX) < SHAKE_SPEED)
      return false
    const direction = Math.sign(speedX)
    const turned = this.direction !== 0 && direction !== this.direction
    this.direction = direction
    if (!turned)
      return false
    this.turns = [...this.turns.filter(at => nowMs - at < SHAKE_WINDOW_MS), nowMs]
    return this.turns.length >= SHAKE_TURNS
  }
}
