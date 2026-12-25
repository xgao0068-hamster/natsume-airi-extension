/**
 * How the skirt is off its rest: two damped springs that her motion kicks. `puff` blows it out in a fall,
 * presses it down when she lands or takes off, and lets it come back. `sway` leaves the hem behind when she
 * goes to a side or leans her upper body over, and swings it out and back when she turns. `cloth-field.ts` puts
 * the two on the picture.
 *
 * It does not touch Live2D, so a test can run it.
 */

import type { ClothState } from './cloth-field'
import type { Spring } from './spring'

import { CLOTH_SEEN, MODEL_SKIRT_SHARE, POSE_KICKS, SKIRT } from './softness'
import { restingSpring, stepSpring } from './spring'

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
  /** How far her upper body is turned at the belt, in radians, to the right. */
  turn?: number
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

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
  /** The speed that a kick still has to give to each spring. */
  const push = { puff: 0, sway: 0 }
  /** The places at the step before the last one, and the time that no step has covered yet. */
  const before = { puff: 0, sway: 0 }
  let owed = 0
  let lastAt: number | undefined
  let place = { x: 0, y: 0 }
  let speed = { x: 0, y: 0 }
  let turned = 0
  let awake = false

  /** Adds a kick, which comes in over the next steps. A stop on the way down presses less than a jolt blows out. */
  function kick(toPuff: number, toSway: number): void {
    push.puff = clamp(push.puff + toPuff, -SKIRT.puffOmega * SKIRT.coverKick, SKIRT.puffOmega)
    push.sway = clamp(push.sway + toSway, -MAX_SWAY * SKIRT.swayOmega, MAX_SWAY * SKIRT.swayOmega)
  }

  function rest(): void {
    puff.value = puff.velocity = sway.value = sway.velocity = 0
    now.puff = now.sway = 0
    push.puff = push.sway = before.puff = before.sway = owed = 0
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
      kick(-SKIRT.puffOmega * POSE_KICKS.liftSkirt, 0)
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
        turned = input.turn ?? 0
        return
      }
      const share = 1 - Math.exp(-gap / SMOOTH_MS)
      const next = {
        x: speed.x + ((input.moved.x - place.x) / gap * 1000 + input.speed.x - speed.x) * share,
        y: speed.y + ((input.moved.y - place.y) / gap * 1000 + input.speed.y - speed.y) * share,
      }
      place = { ...input.moved }
      const lean = (input.turn ?? 0) - turned
      turned = input.turn ?? 0
      const leaning = Math.abs(lean) / gap * 1000 > SKIRT.leanSeen
      // A stop on the way down has a gain under 0: the skirt goes on down, and covers her.
      kick((next.y - speed.y) * SKIRT.puffKick, -(next.x - speed.x) * SKIRT.swayKick - lean * SKIRT.leanKick)
      speed = next
      const fall = clamp(input.speed.y / FULL_FALL, -RISE_PRESS, 1)
      const wind = clamp(-input.speed.x / FULL_WIND, -1, 1) * MAX_SWAY
      const fed = 1 - Math.exp(-SKIRT.stepMs / SKIRT.kickMs)
      for (owed += gap; owed >= SKIRT.stepMs; owed -= SKIRT.stepMs) {
        before.puff = puff.value
        before.sway = sway.value
        puff.velocity = clamp(puff.velocity + push.puff * fed, -SKIRT.puffOmega, SKIRT.puffOmega)
        sway.velocity = clamp(sway.velocity + push.sway * fed, -MAX_SWAY * SKIRT.swayOmega, MAX_SWAY * SKIRT.swayOmega)
        push.puff -= push.puff * fed
        push.sway -= push.sway * fed
        stepSpring(puff, fall, SKIRT.stepMs, SKIRT.puffOmega, SKIRT.puffDamping)
        stepSpring(sway, wind, SKIRT.stepMs, SKIRT.swayOmega, SKIRT.swayDamping)
      }
      const pushed = Math.abs(push.puff) > 0.2 || Math.abs(push.sway) > 1.2
      // While she leans over, what is small is the beginning of a move, and is not thrown away.
      if (!pushed && !leaning)
        push.puff = push.sway = 0
      const puffing = settle(puff, fall, 0.02, 0.2, CLOTH_SEEN.puff)
      const swaying = leaning || settle(sway, wind, 0.12, 1.2, CLOTH_SEEN.sway)
      awake = pushed || puffing || swaying
      // A spring that has arrived is exactly there; else the frame shows the place between the last two steps.
      const at = owed / SKIRT.stepMs
      const shown = (spring: Spring, last: number): number => spring.velocity === 0 ? spring.value : last + (spring.value - last) * at
      // `|| 0`: a rest is 0, and not the -0 that a wind of nothing gives.
      now.puff = clamp(shown(puff, before.puff), -1, 1) || 0
      now.sway = clamp(shown(sway, before.sway), -MAX_SWAY, MAX_SWAY) || 0
    },
    /** She curtsies: the skirt is blown out, and falls back. `share` is from 0 to 1. */
    swell(share: number): void {
      if (options.reducedMotion || !(share > 0))
        return
      kick(SKIRT.puffOmega * SKIRT.swell * share, 0)
      awake = true
    },
    /**
     * She turns to another direction: the skirt swings out, and to the side that she turned from. `angle` is
     * the offset that the hair gets for the same turn, in radians.
     */
    turn(angle: number): void {
      if (options.reducedMotion || !Number.isFinite(angle) || angle === 0)
        return
      const share = Math.min(1, Math.abs(angle) / SKIRT.turnFull)
      kick(SKIRT.puffOmega * SKIRT.turnPuff * share, -Math.sign(angle) * SKIRT.swayOmega * SKIRT.turnSway * share)
      awake = true
    },
  }
}

export type ClothSwing = ReturnType<typeof createClothSwing>

/** All of what the skirt shows, times `share`. */
function shareOf(state: Readonly<ClothState>, share: number): ClothState {
  const times = (values: readonly number[]): number[] => values.map(value => value * share)
  const part = (off: { puff: number, sway: number }) => ({ puff: off.puff * share, sway: off.sway * share })
  const { soft } = state
  return {
    puff: state.puff * share,
    sway: state.sway * share,
    hair: state.hair * share,
    soft: soft && { puff: times(soft.puff), sway: times(soft.sway), frill: part(soft.frill), apron: part(soft.apron), bow: part(soft.bow), breeze: times(soft.breeze) },
  }
}

/**
 * Who swings the skirt: the springs of the stage, or the physics of the model. The one takes over from the other
 * over `SKIRT.handoverMs`, so that no frame jumps. On the way out the stage keeps the picture that it had and
 * lets it go back to rest, for its springs stop at once. A way out goes to its end before the way back begins.
 */
export function createSkirtBlend() {
  let at = 0
  let lastAt: number | undefined
  let leaving = false
  let moving = false
  let held: ClothState | undefined
  const share = (): number => at * at * (3 - 2 * at)
  return {
    /** Whether the change is under way. The stage draws at its full rate then. */
    get moving(): boolean {
      return moving
    },
    /** How much of the skirt the stage swings, from 0 to 1. */
    get share(): number {
      return share()
    },
    /** How much of what the physics of the model writes to the skirt stays. */
    get model(): number {
      return 1 + (MODEL_SKIRT_SHARE - 1) * share()
    },
    /** `wanted` is whether the stage is to swing the skirt now. The first frame takes it at once. */
    step(wanted: boolean, nowMs: number): void {
      const gap = lastAt === undefined ? undefined : Math.max(0, nowMs - lastAt)
      lastAt = nowMs
      if (gap === undefined) {
        at = wanted ? 1 : 0
        leaving = moving = false
        return
      }
      leaving = at > 0 && (leaving || !wanted)
      const way = wanted && !leaving ? 1 : -1
      at = Math.max(0, Math.min(1, at + way * gap / SKIRT.handoverMs))
      if (at === 0)
        leaving = false
      moving = at !== (wanted ? 1 : 0)
    },
    /** What the stage shows of its skirt, of what its springs have `now`. */
    show(now: Readonly<ClothState>): ClothState {
      if (!leaving || !held)
        held = shareOf(now, 1)
      return shareOf(held, share())
    },
    /** She is hidden: the next frame begins again. */
    reset(): void {
      at = 0
      lastAt = undefined
      leaving = moving = false
      held = undefined
    },
  }
}
