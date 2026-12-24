/**
 * A damped spring that follows a target. It gives a motion weight: it starts a little late, goes a little
 * past the place where it stops, and settles. It is solved exactly for the time of a frame, so it stays
 * stable after a long pause.
 */

export interface Spring {
  value: number
  velocity: number
}

/** The damping ratio. With 0.55 there is one small overshoot, of about an eighth, and then she is still. */
export const SPRING_DAMPING = 0.55

export function restingSpring(): Spring {
  return { value: 0, velocity: 0 }
}

/**
 * Moves the spring by `dtMs` toward `target`. `omega` is the natural frequency in radians per second: a
 * higher one follows faster. The lag behind a slow target is about `2 * SPRING_DAMPING / omega` seconds.
 */
export function stepSpring(spring: Spring, target: number, dtMs: number, omega: number, damping = SPRING_DAMPING): number {
  const t = Math.max(0, dtMs) / 1000
  const offset = spring.value - target
  const decay = damping * omega
  const swing = omega * Math.sqrt(1 - damping * damping)
  const b = (spring.velocity + decay * offset) / swing
  const envelope = Math.exp(-decay * t)
  const cos = Math.cos(swing * t)
  const sin = Math.sin(swing * t)
  spring.value = target + envelope * (offset * cos + b * sin)
  spring.velocity = envelope * ((b * swing - decay * offset) * cos - (offset * swing + decay * b) * sin)
  return spring.value
}

/** Whether the spring has arrived. A caller snaps it to the target then, so that nothing is left behind. */
export function hasSettled(spring: Spring, target: number, epsilon: number): boolean {
  return Math.abs(spring.value - target) < epsilon && Math.abs(spring.velocity) < epsilon * 8
}
