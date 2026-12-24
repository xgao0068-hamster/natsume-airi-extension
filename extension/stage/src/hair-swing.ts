/**
 * Which way the loose hair hangs: a damped pendulum for the short locks, a slower one for the long ones, and a
 * third spring for the float in a fall or a climb. The models cannot do this: their hair turns with the head,
 * and their physics only moves the tips a little. `hair-field.ts` puts the angles on the meshes.
 *
 * It does not touch Live2D, so a test can run it.
 */

import { PENDULUM, POSE_KICKS } from './softness'
import { hasSettled, restingSpring, stepSpring } from './spring'
import type { Spring } from './spring'

/** The angles are in radians from straight down. Above 0 is clockwise on the screen: the tips go to the left. */
export interface HairSwing {
  short: number
  long: number
  /** From -1 to 1. Above 0 the hair floats up, as in a fall. Below 0 it is drawn down, as in a climb. */
  lift: number
}

export const STILL_HAIR: Readonly<HairSwing> = Object.freeze({ short: 0, long: 0, lift: 0 })

const LIFT_OMEGA = 14
const LIFT_DAMPING = 0.4
/** The largest gain of speed of one frame, in head heights per second. A jump of a window is no more than this. */
const MAX_GAIN = 1.5
/** No lock swings farther from straight down than this. */
export const MAX_SWING = 35 * Math.PI / 180
/** The speed of the window, in points per second, at which the wind holds the hair farthest back. */
const FULL_WIND_SPEED = 1500
/** The smoothing of the speed of the head, in milliseconds. */
const SMOOTH_MS = 40
/** A gap longer than this is a pause, and the hair starts over with no speed. */
const PAUSE_MS = 250
/** Below this, a spring has arrived. */
const SETTLED = 0.003
/** A spring farther from its target or faster than this moves enough to be seen, and wants the full frame rate. */
const SEEN_OFF = 0.01
const SEEN_SPEED = 0.1

export interface HairSwingInput {
  nowMs: number
  /** How far her head is from its rest place in the window, in points. */
  moved: { x: number, y: number }
  /** The speed of the whole window, in points per second: a flight, or a pointer that carries her. */
  speed: { x: number, y: number }
  /** The height of her head in the window, in points. The push does not depend on the size of the window. */
  headHeight: number
  /** The float of a flight, from -1 to 1. */
  lift: number
}

export interface HairSwingOptions {
  /** The system asks for reduced motion: the hair hangs straight down and does not swing. */
  reducedMotion?: boolean
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, Number.isFinite(value) ? value : 0))
}

export function createHairSwing(options: HairSwingOptions = {}) {
  const short = restingSpring()
  const long = restingSpring()
  const lift = restingSpring()
  const now: HairSwing = { ...STILL_HAIR }
  let feel = PENDULUM.soft
  let lastAt: number | undefined
  let place = 0
  let speed = 0
  let awake = false

  /** Moves one spring, and tells whether it still moves enough to be seen. */
  const run = (spring: Spring, target: number, dt: number, omega: number, damping: number): boolean => {
    stepSpring(spring, target, dt, omega, damping)
    if (!hasSettled(spring, target, SETTLED))
      return Math.abs(spring.value - target) > SEEN_OFF || Math.abs(spring.velocity) > SEEN_SPEED
    spring.value = target
    spring.velocity = 0
    return false
  }

  return {
    /** Whether the hair still swings. The stage draws at its full rate then. */
    get awake(): boolean {
      return awake
    },
    /** Swings softly, or the quick way that she had before, so that the preview can show the two. */
    setSoft(on: boolean): void {
      feel = on ? PENDULUM.soft : PENDULUM.plain
    },
    /** She is picked up: the hair is drawn down, and comes back. */
    drag(): void {
      if (options.reducedMotion)
        return
      lift.velocity = clamp(lift.velocity - LIFT_OMEGA * POSE_KICKS.liftHair, LIFT_OMEGA)
      awake = true
    },
    step(input: HairSwingInput): Readonly<HairSwing> {
      if (options.reducedMotion)
        return now
      const gap = lastAt === undefined ? Number.POSITIVE_INFINITY : input.nowMs - lastAt
      lastAt = input.nowMs
      const x = Number.isFinite(input.moved.x) ? input.moved.x : 0
      const wind = Number.isFinite(input.speed.x) ? input.speed.x : 0
      if (!(gap > 0) || gap > PAUSE_MS) {
        place = x
        speed = wind
        return now
      }
      const raw = (x - place) / gap * 1000 + wind
      place = x
      const next = speed + (raw - speed) * (1 - Math.exp(-gap / SMOOTH_MS))
      // The head goes to the right, and the tips stay behind, to the left: a turn above 0.
      const gain = input.headHeight > 0 ? clamp((next - speed) / input.headHeight, MAX_GAIN) : 0
      speed = next
      // A hard jolt does not give more speed than a swing to the limit has, or the hair would go on for long.
      short.velocity = clamp(short.velocity + gain * feel.kick, MAX_SWING * feel.shortOmega)
      long.velocity = clamp(long.velocity + gain * feel.kick, MAX_SWING * feel.longOmega)
      const target = clamp(wind / FULL_WIND_SPEED, 1) * MAX_SWING
      const moving = [
        run(short, target, gap, feel.shortOmega, feel.damping),
        run(long, target, gap, feel.longOmega, feel.damping),
        run(lift, clamp(input.lift, 1), gap, LIFT_OMEGA, LIFT_DAMPING),
      ]
      awake = moving.includes(true)
      now.short = clamp(short.value, MAX_SWING)
      now.long = clamp(long.value, MAX_SWING)
      now.lift = clamp(lift.value, 1)
      return now
    },
    /**
     * Puts the hair off its rest by an angle at once, and lets it swing back. A change to another direction of
     * the body uses it: the hair stays where it was, and follows.
     */
    kick(angle: number): void {
      if (options.reducedMotion)
        return
      for (const spring of [short, long])
        spring.value = clamp(spring.value + angle, MAX_SWING)
      now.short = short.value
      now.long = long.value
      awake = true
    },
    get value(): Readonly<HairSwing> {
      return now
    },
  }
}

export type HairSwingState = ReturnType<typeof createHairSwing>

/** The offset for a change of the body from one yaw to another, in degrees. She turns left, and the tips are left to the left. */
export function turnKick(fromYawDeg: number, toYawDeg: number): number {
  const change = ((toYawDeg - fromYawDeg) % 360 + 540) % 360 - 180
  return -clamp(change / 45, 1.5) * 14 * Math.PI / 180
}
