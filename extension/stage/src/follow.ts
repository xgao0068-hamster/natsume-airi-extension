/**
 * A row of springs that follow one another: one of them follows a value from outside, and each of the others
 * follows its neighbor toward that one. So a change runs along the row as a wave, each piece later than the one
 * before. The pieces of a lock of hair are such a row, and so are the places along the hem of the skirt.
 *
 * Which end leads can change while the row moves: only the neighbor that each follows changes, and no value jumps.
 *
 * It does not touch Pixi or Live2D, so a test can run it.
 */

import type { Link } from './softness'
import type { Spring } from './spring'

import { restingSpring, stepSpring } from './spring'

/** A long frame is cut into steps of this length, so that the lag does not depend on the frame rate. */
const STEP_MS = 1000 / 120

export interface Followers {
  /** The values of the row, from its first piece. The array is the same from step to step. */
  readonly values: readonly number[]
  /** Whether a piece still moves enough to be seen. */
  readonly awake: boolean
  /** Moves the row by `dtMs`. The piece `lead` follows `drive`. */
  step: (drive: number, dtMs: number, lead?: number) => readonly number[]
  /** Puts every piece off by a value at once, and lets them swing back. */
  kick: (by: number) => void
  stop: () => void
}

export function createFollowers(links: ReadonlyArray<Readonly<Link>>, options: {
  /** No piece goes farther than this to either side. */
  limit: number
  /** Below this a piece has arrived. */
  still: number
  /** A piece farther off than this moves enough to be seen. Without it, ten times `still`. */
  seen?: number
  /** The share of the speed of every spring. */
  speed?: number
}): Followers {
  const springs: Spring[] = links.map(() => restingSpring())
  const values = links.map(() => 0)
  const speed = options.speed ?? 1
  const seen = options.seen ?? options.still * 10
  const clamp = (value: number): number => Math.max(-options.limit, Math.min(options.limit, Number.isFinite(value) ? value : 0))
  let awake = false

  /** Moves one piece toward a target, and tells whether it still moves enough to be seen. */
  const run = (at: number, target: number, dtMs: number): boolean => {
    const spring = springs[at]!
    const { omega, damping } = links[at]!
    stepSpring(spring, target, dtMs, omega * speed, damping)
    const off = Math.abs(spring.value - target)
    const fast = Math.abs(spring.velocity)
    // At rest it is exactly there, so that nothing is left behind.
    if (off < options.still && fast < options.still * 8) {
      spring.value = target
      spring.velocity = 0
    }
    values[at] = clamp(spring.value) || 0
    return off > seen || fast > seen * 10
  }

  return {
    values,
    get awake() {
      return awake
    },
    step(drive, dtMs, lead = 0) {
      const first = Math.max(0, Math.min(links.length - 1, lead))
      const steps = Math.max(1, Math.ceil(dtMs / STEP_MS))
      for (let step = 0; step < steps; step += 1) {
        const dt = dtMs / steps
        let moves = run(first, clamp(drive * links[first]!.gain), dt)
        for (let at = first + 1; at < links.length; at += 1)
          moves = run(at, clamp(values[at - 1]! * links[at]!.gain), dt) || moves
        for (let at = first - 1; at >= 0; at -= 1)
          moves = run(at, clamp(values[at + 1]! * links[at]!.gain), dt) || moves
        awake = moves
      }
      return values
    },
    kick(by) {
      for (const [at, spring] of springs.entries()) {
        spring.value = clamp(spring.value + by)
        values[at] = spring.value
      }
      awake = by !== 0
    },
    stop() {
      for (const [at, spring] of springs.entries()) {
        spring.value = spring.velocity = 0
        values[at] = 0
      }
      awake = false
    },
  }
}
