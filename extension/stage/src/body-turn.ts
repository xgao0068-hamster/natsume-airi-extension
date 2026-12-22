import { normalizeYawDeg } from './multi-angle'

/**
 * The body yaw that the stage keeps, in degrees within `(-180, 180]`.
 *
 * The main layer sends `facing.set` with a value from -360 to 360. The stage wraps it into one turn,
 * so 270 is the left side, and -180 and 180 are both the back. The stage keeps the value so that a
 * later load of a pose starts on the direction she faces now.
 */
export interface BodyTurn {
  readonly yawDeg: number
  /** Turns the body to a yaw and returns the wrapped value. A value that is not a number is the front. */
  set: (yawDeg: number) => number
}

export function createBodyTurn(initialYawDeg = 0): BodyTurn {
  let yaw = normalizeYawDeg(initialYawDeg)
  return {
    get yawDeg() {
      return yaw
    },
    set(yawDeg) {
      yaw = normalizeYawDeg(yawDeg)
      return yaw
    },
  }
}
