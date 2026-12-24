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

/** Where a side turns to while she speaks: the three-quarter direction of the same side. */
export const SPEAKING_YAW_DEG = 45

/**
 * The yaw that she holds her body at. The mouths of the two side models do not move, so while she stands
 * turned to a side and speaks, she turns partly to you first (PRO-1285). Sitting, carried, and in the air
 * she is not turned for it.
 */
export function speakingYaw(yawDeg: number, speaking: boolean, standing: boolean): number {
  const turned = normalizeYawDeg(yawDeg)
  // Within a half step of a side: the directions of the art are 45 degrees apart.
  if (!speaking || !standing || Math.abs(Math.abs(turned) - 90) >= 22.5)
    return yawDeg
  return SPEAKING_YAW_DEG * Math.sign(turned)
}
