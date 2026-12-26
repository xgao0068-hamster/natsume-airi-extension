import type { HandoverCore, Limits } from './handover'

import { clampPose } from './gesture'

/** Degrees and degrees per second, after the motion, face, beat, gaze, speech and breath have all been added. */
const AXES = [
  ['ParamAngleX', 15, 120],
  ['ParamAngleY', 12, 120],
  ['ParamAngleZ', 12, 90],
] as const
const EASE_S = 0.045
const FOLLOW_S = 0.095

// Physics runs before the final pose is written. It follows the last visible head of this
// model instead of the unrestricted channels. Models of a flight keep their own physics.
const shown = new WeakMap<object, Readonly<Record<string, number>>>()

export function headForPhysics(core: object): Readonly<Record<string, number>> | undefined {
  return shown.get(core)
}

function softAngle(angle: number, limit: number): number {
  return limit === 0 ? 0 : limit * Math.tanh(0.7 * angle / limit)
}

export function createHeadLimits() {
  const axes = AXES.map(([id, limit, speed]) => ({ id, limit, speed, target: 0, angle: 0 }))
  const angles: Record<string, number> = {}
  let last: number | undefined
  let follow = 0

  return (core: HandoverCore, nowMs: number, limits: Limits | undefined, balance?: number): void => {
    // Two models in a fade share one head. Only the first advances the clock.
    const dt = last === undefined ? 1 / 60 : Math.max(0, Math.min(0.1, (nowMs - last) / 1000))
    last = nowMs
    const ease = 1 - Math.exp(-dt / EASE_S)
    for (const axis of axes) {
      const { id, speed, target } = axis
      const limit = Math.min(axis.limit, limits?.[id] ?? Infinity)
      if (dt > 0) {
        // A seated weight transfer rotates the whole model. Counter that
        // rotation at the neck, through the usual limits. In the front mesh
        // a ten-degree yaw also rolls the cheeks by about -2.3 degrees.
        const expression = softAngle(core.getParameterValueById(id), limit)
        let correction = 0
        if (balance !== undefined && id === 'ParamAngleZ') {
          // A raised hand can stop the turn when clampPose runs below.
          const maxYaw = limits?.ParamBodyAngleX ?? Infinity
          const yaw = Math.max(-maxYaw, Math.min(maxYaw, core.getParameterValueById('ParamBodyAngleX')))
          correction = -balance + 0.23 * yaw
        }
        const goal = Math.max(-limit, Math.min(limit, expression + correction))
        const velocity = Math.max(-speed, Math.min(speed, (goal - target) / dt))
        // Exact exponential follower of a linear ramp. Its velocity averages the bounded ramp
        // velocities, so speed stays bounded and acceleration is at most 2 * speed / EASE_S.
        axis.angle += (target - axis.angle) * ease + velocity * (dt - EASE_S * ease)
        axis.target += velocity * dt
      }
      // A newly visible pose can have a smaller range, even zero. Keep no hidden wind-up.
      axis.target = Math.max(-limit, Math.min(limit, axis.target))
      axis.angle = Math.max(-limit, Math.min(limit, axis.angle))
      angles[id] = axis.angle
      core.setParameterValueById(id, axis.angle)
    }
    shown.set(core, angles)
    follow += (angles.ParamAngleZ - follow) * (1 - Math.exp(-dt / FOLLOW_S))
    const body = core.getParameterValueById('ParamBodyAngleZ')
    core.setParameterValueById('ParamBodyAngleZ', balance === undefined ? body + 0.09 * follow : 0)
    clampPose(core, limits)
  }
}
