/**
 * How the skirt is off its rest: two damped springs that her motion kicks. `puff` blows it out in a fall,
 * presses it down when she lands or takes off, and lets it bounce back. `sway` leaves the hem behind when she
 * goes to a side, and swings it out and back when she turns. `cloth-field.ts` puts the two on the picture.
 *
 * It does not touch Live2D, so a test can run it.
 */

import type { Spring } from './spring'

import { CLOTH_SEEN, POSE_KICKS } from './softness'
import { restingSpring, stepSpring } from './spring'

const PUFF_OMEGA = 15
const PUFF_DAMPING = 0.28
const SWAY_OMEGA = 12
const SWAY_DAMPING = 0.3
/** The speed of puff that one point per second of change gives. */
const PUFF_KICK = 0.08
/** The same for sway, which is in points of the design window. */
const SWAY_KICK = 0.4
/** At this speed of a fall, in design points per second, the air holds the skirt all the way out. */
const FULL_FALL = 1200
/** On the way up it is pressed down by no more than this. */
const RISE_PRESS = 0.3
/** At this speed to a side the wind holds the hem all the way back. */
const FULL_WIND = 900
const MAX_SWAY = 4
/** The smoothing of her speed, in milliseconds. */
const SMOOTH_MS = 40
/** A gap longer than this is a pause, and the skirt starts over with no speed. */
const PAUSE_MS = 250

export interface ClothSwingInput {
  nowMs: number
  /** How far her waist is from its rest place in the window, in points of the design window. */
  moved: { x: number, y: number }
  /** The speed of the whole window, in points of the design window per second. */
  speed: { x: number, y: number }
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

/** Puts a spring that is as good as at rest to rest, and tells whether it still moves. */
/** Puts a spring that has arrived exactly there, and tells whether it still moves enough to be seen. */
function settle(spring: Spring, target: number, near: number, slow: number, seen: number): boolean {
  const off = Math.abs(spring.value - target)
  const fast = Math.abs(spring.velocity)
  if (off > near || fast > slow)
    return off > seen || fast > seen * 10
  spring.value = target
  spring.velocity = 0
  return false
}

export function createClothSwing(options: { reducedMotion?: boolean } = {}) {
  const puff = restingSpring()
  const sway = restingSpring()
  const now = { puff: 0, sway: 0 }
  let lastAt: number | undefined
  let place = { x: 0, y: 0 }
  let speed = { x: 0, y: 0 }
  let awake = false

  function rest(): void {
    puff.value = puff.velocity = sway.value = sway.velocity = 0
    now.puff = now.sway = 0
    lastAt = undefined
    speed = { x: 0, y: 0 }
    awake = false
  }

  return {
    /** Whether the skirt still moves. The stage draws at its full rate then. */
    get awake(): boolean {
      return awake
    },
    get value(): Readonly<{ puff: number, sway: number }> {
      return now
    },
    stop: rest,
    /** She is picked up: the cloth is drawn down, and comes back. */
    drop(): void {
      if (options.reducedMotion)
        return
      puff.velocity = clamp(puff.velocity - PUFF_OMEGA * POSE_KICKS.liftSkirt, -PUFF_OMEGA, PUFF_OMEGA)
      awake = true
    },
    step(input: ClothSwingInput): void {
      if (options.reducedMotion)
        return
      const gap = lastAt === undefined ? Number.POSITIVE_INFINITY : input.nowMs - lastAt
      lastAt = input.nowMs
      if (!(gap > 0) || gap > PAUSE_MS) {
        place = { ...input.moved }
        speed = { ...input.speed }
        return
      }
      const share = 1 - Math.exp(-gap / SMOOTH_MS)
      const next = {
        x: speed.x + ((input.moved.x - place.x) / gap * 1000 + input.speed.x - speed.x) * share,
        y: speed.y + ((input.moved.y - place.y) / gap * 1000 + input.speed.y - speed.y) * share,
      }
      place = { ...input.moved }
      // A stop on the way down has a gain under 0: the skirt goes on down, and then bounces out.
      puff.velocity = clamp(puff.velocity + clamp((next.y - speed.y) * PUFF_KICK, -PUFF_OMEGA, PUFF_OMEGA), -PUFF_OMEGA, PUFF_OMEGA)
      sway.velocity = clamp(sway.velocity - (next.x - speed.x) * SWAY_KICK, -MAX_SWAY * SWAY_OMEGA, MAX_SWAY * SWAY_OMEGA)
      speed = next
      const fall = clamp(input.speed.y / FULL_FALL, -RISE_PRESS, 1)
      const wind = clamp(-input.speed.x / FULL_WIND, -1, 1) * MAX_SWAY
      stepSpring(puff, fall, gap, PUFF_OMEGA, PUFF_DAMPING)
      stepSpring(sway, wind, gap, SWAY_OMEGA, SWAY_DAMPING)
      const puffing = settle(puff, fall, 0.02, 0.2, CLOTH_SEEN.puff)
      const swaying = settle(sway, wind, 0.12, 1.2, CLOTH_SEEN.sway)
      awake = puffing || swaying
      // `|| 0`: a rest is 0, and not the -0 that a wind of nothing gives.
      now.puff = clamp(puff.value, -1, 1) || 0
      now.sway = clamp(sway.value, -MAX_SWAY, MAX_SWAY) || 0
    },
    /** She curtsies: the skirt is blown out, and falls back with a bounce. `share` is from 0 to 1. */
    swell(share: number): void {
      if (options.reducedMotion || !(share > 0))
        return
      puff.velocity = clamp(puff.velocity + PUFF_OMEGA * share, -PUFF_OMEGA, PUFF_OMEGA)
      awake = true
    },
    /**
     * She turns to another direction: the skirt swings out, and to the side that she turned from. `angle` is
     * the offset that the hair gets for the same turn, in radians.
     */
    turn(angle: number): void {
      if (options.reducedMotion || !Number.isFinite(angle) || angle === 0)
        return
      puff.velocity = clamp(puff.velocity + PUFF_OMEGA * 0.7, -PUFF_OMEGA, PUFF_OMEGA)
      sway.velocity = clamp(sway.velocity - Math.sign(angle) * SWAY_OMEGA * 3, -MAX_SWAY * SWAY_OMEGA, MAX_SWAY * SWAY_OMEGA)
      awake = true
    },
  }
}

export type ClothSwing = ReturnType<typeof createClothSwing>
