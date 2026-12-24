/**
 * What her body does when she is thrown: the moment she leaves the hand, the way up, the top, the way down,
 * a hit on a side or on the top of the screen, and the landing. It works from the motion state and the speed
 * that the main layer sends, so it does not touch Live2D or the physics of the body, and a test can run it.
 *
 * It is the body only. The faces, the comic marks, and what she does after a landing are the director's, in
 * `main/director.ts`. While she is calm (quiet, in a game, in do-not-disturb, or hidden) it does nothing,
 * and she shows the same make-do air pose as before (`pose-motion.ts`).
 *
 * The art has no pose for the air yet. `art` names the pose that a later picture stands for, and it changes
 * at the points where that picture changes.
 */

import type { MotionImpact } from '../../shared/messages'
import type { BodyKey, BodyValues } from './figure-motion'
import type { Channel, ChannelValues, MotionGroup } from './performance-data'
import type { MotionState } from './pose-motion'
import type { Spring } from './spring'

import { HEAVY_FALL_SPEED, THROW_SPEED } from '../../shared/performances'
import { BODY_EPSILON, BODY_KEYS, limitSquash, MAX_SQUASH, REDUCED_FIGURE_SCALE, VOLUME_SHARE } from './figure-motion'
import { CHANNEL_GROUPS, MOTION_GROUPS } from './performance-data'
import { hasSettled, restingSpring, stepSpring } from './spring'

export type FlightPhase = 'launch' | 'rise' | 'apex' | 'fall' | 'bump' | 'land'
/** The poses that the art is to draw for the flight. */
export type ArtPhase = 'rise' | 'apex' | 'fall' | 'land'

/** A vertical speed under this, in points per second, after a way up is the top of the flight. */
export const APEX_SPEED = 220
/** She hangs at the top for at least this long. */
export const APEX_HOLD_MS = 160
export const LAUNCH_MS = 140
export const BUMP_MS = 260
export const LAND_LIGHT_MS = 450
export const LAND_HEAVY_MS = 1300
/** When she is caught, every offset is gone after this long. */
export const CATCH_MS = 100
/** Faster than this she tumbles, and she stops tumbling under the second speed. */
export const SPIN_SPEED = 1500
export const SPIN_STOP_SPEED = 900
export const SPIN_STEP_MS = 150
/** The most that she swings while she tumbles, in degrees. The window cuts her beyond that. */
export const SPIN_TILT = 16
/**
 * The directions that she shows one after another while she tumbles, so that she seems to turn. Set
 * `SPIN_SHOWS_DIRECTIONS` to `false` if the change of direction does not look smooth: then she only swings.
 */
export const SPIN_YAWS: readonly number[] = Object.freeze([0, 45, 90, 180, -90, -45])
export const SPIN_SHOWS_DIRECTIONS = true

const FULL_SIDE_SPEED = 1800
const FULL_FALL_SPEED = 2000
/** The arms wave this many times a second when she starts to fall, and this many when she falls fast. */
const WAVE_SLOW_HZ = 3
const WAVE_FAST_HZ = 6.5
/** How far a hit presses her flat. */
const BUMP_PRESS = 0.12
/**
 * How much a side may change in the air and on the landing: a stretch and a swing as much as an action that
 * stretches, the curl at the top, a hit, and a soft landing as much as a small crouch, and a hard landing as
 * much as a deep one.
 */
const STRETCH_SQUASH = 0.1
const PRESS_SQUASH = 0.12
/** A hit is over fast, so its springs are stiffer. */
const BUMP_STIFFNESS = 2.2
/** The waving of the arms is fast. Springs of the usual stiffness would swallow most of it. */
const WAVE_STIFFNESS = 3

export interface FlightInput {
  vx?: number
  vy?: number
  impact?: MotionImpact
  /** She is quiet, in a game, in do-not-disturb, or hidden. */
  calm?: boolean
}

export interface FlightFrame {
  phase: FlightPhase | undefined
  art: ArtPhase | undefined
  values: ChannelValues
  body: BodyValues
  /** The direction that the tumble asks for, or `undefined` for the direction she has. */
  yaw: number | undefined
  /** How the loose ends of the hair and the skirt are pushed: above 0 they float up, under 0 they are dragged down. */
  lift: number
  /** She is off the ground, so she turns about her middle. */
  airborne: boolean
  /** Something of the flight still moves. */
  active: boolean
}

interface Target {
  values: ChannelValues
  body: BodyValues
  lift: number
}

function clamp(value: number, low = -1, high = 1): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

/** The value of points `[t, value]` at `t`, with a smooth start and end of each step. */
function curve(t: number, points: ReadonlyArray<readonly [number, number]>): number {
  let [from, before] = points[0]!
  for (const [to, value] of points) {
    if (t <= to) {
      const u = to > from ? clamp((t - from) / (to - from), 0, 1) : 1
      return before + (value - before) * u * u * (3 - 2 * u)
    }
    from = to
    before = value
  }
  return before
}

export function createFlight(options: { reducedMotion?: boolean } = {}) {
  let state: MotionState = 'standing'
  let vx = 0
  let vy = 0
  let launchUntil = Number.NEGATIVE_INFINITY
  let bump: { at: number, kind: 'wall' | 'ceiling', side: number } | undefined
  let land: { at: number, heavy: boolean, speed: number } | undefined
  let catching: { at: number, frame: Target } | undefined
  let rising = false
  let apexAt: number | undefined
  let peakFall = 0
  let spin: { at: number, side: number } | undefined
  /** The angle of the waving of her arms. It is added up, so a change of speed does not jump. */
  let wave = 0
  let art: ArtPhase | undefined
  let lastAt: number | undefined
  let last: Target = { values: {}, body: {}, lift: 0 }
  const channelSprings = new Map<Channel, Spring>()
  const bodySprings = new Map<BodyKey, Spring>()
  const liftSpring = restingSpring()

  function rest(): void {
    channelSprings.clear()
    bodySprings.clear()
    liftSpring.value = 0
    liftSpring.velocity = 0
    last = { values: {}, body: {}, lift: 0 }
  }

  function clearAir(): void {
    launchUntil = Number.NEGATIVE_INFINITY
    bump = undefined
    rising = false
    apexAt = undefined
    spin = undefined
    wave = 0
  }

  function moving(): boolean {
    return channelSprings.size > 0 || bodySprings.size > 0 || liftSpring.value !== 0
  }

  function phaseAt(nowMs: number): FlightPhase | undefined {
    if (state === 'air') {
      if (bump && nowMs - bump.at < BUMP_MS)
        return 'bump'
      if (nowMs < launchUntil)
        return 'launch'
      if (apexAt !== undefined && nowMs - apexAt < APEX_HOLD_MS && vy < APEX_SPEED * 2)
        return 'apex'
      if (vy < -APEX_SPEED) {
        rising = true
        apexAt = undefined
        return 'rise'
      }
      if (vy <= APEX_SPEED && rising) {
        apexAt ??= nowMs
        return 'apex'
      }
      rising = false
      return 'fall'
    }
    if (land && nowMs - land.at < (land.heavy ? LAND_HEAVY_MS : LAND_LIGHT_MS))
      return 'land'
    return undefined
  }

  /** What the flight asks of her in this phase, before the springs. */
  function targetOf(phase: FlightPhase | undefined, nowMs: number, dt: number): Target {
    const side = clamp(vx / FULL_SIDE_SPEED)
    const fast = clamp(Math.abs(vy) / FULL_FALL_SPEED, 0, 1)
    switch (phase) {
      case 'launch':
        // Stretched toward where she is thrown, with the arms left behind.
        return {
          values: { armL: -0.9, armR: -0.9, headY: -0.4, headZ: -side * 0.4, bodyY: -0.3, eyeOpenL: 0.3, eyeOpenR: 0.3 },
          body: { sy: 0.1, bend: side * 14 },
          lift: -0.6,
        }
      case 'rise':
        // The body leads into the flight, and the loose ends drag behind and below.
        return {
          values: { armL: -0.6, armR: -0.6, headY: -0.25, headZ: side * 0.2, bodyY: -0.4, bodyZ: side * 0.6, lean: -0.3 },
          body: { sy: 0.03 + 0.05 * fast, bend: side * 11 },
          lift: -1,
        }
      case 'apex':
        // For a moment she floats, curled up, with wide eyes.
        return {
          values: { armL: 0.35, armR: 0.35, headY: 0.25, bodyY: -0.6, lean: 0.55, eyeOpenL: 0.45, eyeOpenR: 0.45 },
          body: { sy: -0.085 },
          lift: 0.2,
        }
      case 'fall': {
        wave += dt / 1000 * 2 * Math.PI * (WAVE_SLOW_HZ + (WAVE_FAST_HZ - WAVE_SLOW_HZ) * fast)
        const swing = Math.sin(wave)
        const twist = Math.sin(wave / 2)
        return {
          values: {
            // One arm goes up while the other one comes down.
            armL: 0.45 + 0.55 * swing,
            armR: 0.45 - 0.55 * swing,
            bodyX: 0.6 * twist,
            bodyZ: side * 0.4 - 0.35 * twist,
            headZ: -0.4 * twist,
            headY: 0.35,
            lean: -0.35,
          },
          body: { sy: 0.03 + 0.04 * fast, bend: side * 7 + 4 * twist },
          lift: 0.5 + 0.5 * fast,
        }
      }
      case 'bump': {
        const t = (nowMs - bump!.at) / BUMP_MS
        const press = curve(t, [[0, 0], [0.25, 1], [0.6, -0.3], [1, 0]])
        const wall = bump!.kind === 'wall'
        return {
          values: { eyeOpenL: -1, eyeOpenR: -1, headZ: -bump!.side * 0.6 * press, headY: wall ? 0 : -0.7 * press, armL: 0.7 * press, armR: 0.7 * press },
          // Pressed flat toward what she hit, and back. The other side goes against it.
          body: wall
            ? { sx: -BUMP_PRESS * press, sy: BUMP_PRESS * VOLUME_SHARE * press, bend: -bump!.side * 8 * press }
            : { sy: -BUMP_PRESS * press, sx: BUMP_PRESS * VOLUME_SHARE * press },
          lift: 0,
        }
      }
      case 'land': {
        const { at, heavy, speed } = land!
        if (!heavy) {
          const t = (nowMs - at) / LAND_LIGHT_MS
          // The knees give a little and she stands up again. The physics lets the skirt come down.
          const depth = 0.55 + 0.45 * clamp(speed / HEAVY_FALL_SPEED, 0, 1)
          const dip = curve(t, [[0, 0], [0.3, -0.115], [0.66, 0.02], [1, 0]]) * depth
          const soft = curve(t, [[0, 0], [0.3, 1], [1, 0]])
          return {
            values: { bodyY: -0.6 * soft, headY: -0.3 * soft, armL: 0.3 * soft, armR: 0.3 * soft },
            body: { sy: dip },
            lift: 0,
          }
        }
        const t = (nowMs - at) / LAND_HEAVY_MS
        // Low for a moment, two sways, a shake of herself, and up.
        const down = curve(t, [[0, 0], [0.09, 1], [0.3, 0.55], [0.55, 0.15], [0.7, 0]])
        const sway = curve(t, [[0.18, 0], [0.32, 6], [0.46, -6], [0.6, 3.5], [0.72, 0]])
        const pat = t > 0.74 && t < 0.92 ? Math.sin((t - 0.74) / 0.18 * Math.PI * 6) : 0
        return {
          values: {
            bodyY: -down,
            headY: -0.7 * down,
            headZ: sway / 9,
            lean: 0.6 * down,
            armL: 0.8 * down + 0.6 * pat,
            armR: 0.8 * down - 0.6 * pat,
            bodyX: 0.35 * pat,
          },
          body: { sy: curve(t, [[0, 0], [0.09, -0.215], [0.18, -0.15], [0.36, -0.09], [0.62, -0.03], [0.75, 0.025], [0.9, 0]]), bend: sway, x: 2.5 * pat },
          lift: 0,
        }
      }
      default:
        return { values: {}, body: {}, lift: 0 }
    }
  }

  return {
    /** Takes one motion message. */
    set(next: MotionState, nowMs: number, input: FlightInput = {}): void {
      const before = state
      state = next
      vx = Number.isFinite(input.vx) ? input.vx! : 0
      vy = Number.isFinite(input.vy) ? input.vy! : 0
      if (input.calm) {
        clearAir()
        land = undefined
        catching = undefined
        state = 'standing'
        rest()
        return
      }
      if (next === 'held') {
        // Caught, in the air or after a landing: all of it goes back to the carried pose at once.
        if (moving())
          catching = { at: nowMs, frame: last }
        clearAir()
        land = undefined
        return
      }
      if (next === 'air') {
        if (before !== 'air') {
          clearAir()
          land = undefined
          catching = undefined
          peakFall = 0
          if (before === 'held' && Math.hypot(vx, vy) >= THROW_SPEED) {
            launchUntil = nowMs + LAUNCH_MS
            rising = vy < 0
          }
        }
        peakFall = Math.max(peakFall, vy)
        const impact = input.impact
        if (impact && impact.kind !== 'land') {
          // The side that she hit is the one that she flew toward.
          bump = { at: nowMs, kind: impact.kind, side: Math.sign(impact.vx) }
          spin = undefined
        }
        return
      }
      if (next === 'landing') {
        const speed = Math.max(peakFall, input.impact?.kind === 'land' ? input.impact.vy : 0)
        land = { at: nowMs, heavy: speed >= HEAVY_FALL_SPEED, speed }
        catching = undefined
        clearAir()
        peakFall = 0
        return
      }
      // Standing or sitting. A landing that runs goes on while she stands.
      if (before === 'air') {
        if (moving())
          catching = { at: nowMs, frame: last }
        clearAir()
      }
      if (next === 'sitting')
        land = undefined
    },

    step(nowMs: number): FlightFrame {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs

      if (catching) {
        const left = 1 - (nowMs - catching.at) / CATCH_MS
        if (left > 0) {
          const fade = <K extends string>(values: Partial<Record<K, number>>): Partial<Record<K, number>> =>
            Object.fromEntries(Object.entries(values).map(([key, value]) => [key, (value as number) * left])) as Partial<Record<K, number>>
          return {
            phase: undefined,
            art: undefined,
            values: fade(catching.frame.values),
            body: fade(catching.frame.body),
            yaw: undefined,
            lift: catching.frame.lift * left,
            airborne: false,
            active: true,
          }
        }
        catching = undefined
        rest()
      }

      const phase = phaseAt(nowMs)
      if (phase === undefined && land)
        land = undefined
      if (phase !== 'bump')
        art = phase === undefined ? undefined : phase === 'launch' ? 'rise' : phase

      const target = targetOf(phase, nowMs, dt)

      const speed = Math.hypot(vx, vy)
      const flying = phase === 'launch' || phase === 'rise' || phase === 'apex' || phase === 'fall'
      if (!flying || options.reducedMotion)
        spin = undefined
      else if (!spin && speed >= SPIN_SPEED)
        spin = { at: nowMs, side: vx < 0 ? -1 : 1 }
      else if (spin && speed < SPIN_STOP_SPEED)
        spin = undefined
      let yaw: number | undefined
      if (spin) {
        const turns = (nowMs - spin.at) / (SPIN_STEP_MS * SPIN_YAWS.length)
        target.body.tilt = spin.side * SPIN_TILT * Math.sin(2 * Math.PI * turns)
        if (SPIN_SHOWS_DIRECTIONS) {
          const step = Math.floor((nowMs - spin.at) / SPIN_STEP_MS) % SPIN_YAWS.length
          yaw = SPIN_YAWS[spin.side > 0 ? step : (SPIN_YAWS.length - step) % SPIN_YAWS.length]
        }
      }

      // The springs give the order (the head first, the arms last) and the small swing past each place.
      const stiffness = phase === 'bump' ? BUMP_STIFFNESS : 1
      const values: ChannelValues = {}
      for (const channel of new Set([...channelSprings.keys(), ...Object.keys(target.values) as Channel[]])) {
        const group: MotionGroup | undefined = CHANNEL_GROUPS[channel]
        const wanted = target.values[channel] ?? 0
        const spring = channelSprings.get(channel) ?? restingSpring()
        // The eyes have no weight, but a blink of one frame would not be seen.
        const quick = group === 'arm' && phase === 'fall' ? WAVE_STIFFNESS : stiffness
        stepSpring(spring, wanted, dt, group ? MOTION_GROUPS[group].omega * quick : 50, group ? undefined : 0.9)
        if (wanted === 0 && hasSettled(spring, 0, 0.002)) {
          channelSprings.delete(channel)
          continue
        }
        channelSprings.set(channel, spring)
        values[channel] = spring.value
      }
      const moved: BodyValues = {}
      for (const key of BODY_KEYS) {
        const wanted = target.body[key] ?? 0
        let spring = bodySprings.get(key)
        if (!spring && wanted === 0)
          continue
        spring ??= restingSpring()
        stepSpring(spring, wanted, dt, MOTION_GROUPS.body.omega * stiffness)
        if (wanted === 0 && hasSettled(spring, 0, BODY_EPSILON[key])) {
          bodySprings.delete(key)
          continue
        }
        bodySprings.set(key, spring)
        moved[key] = spring.value
      }
      stepSpring(liftSpring, target.lift, dt, MOTION_GROUPS.body.omega)
      if (target.lift === 0 && hasSettled(liftSpring, 0, 0.005)) {
        liftSpring.value = 0
        liftSpring.velocity = 0
      }

      const gentle = land || phase === 'apex' || phase === 'bump' ? PRESS_SQUASH : STRETCH_SQUASH
      const body = limitSquash(moved, land?.heavy ? MAX_SQUASH : gentle)
      if (options.reducedMotion) {
        for (const key of Object.keys(body) as BodyKey[])
          body[key] = body[key]! * REDUCED_FIGURE_SCALE
        for (const channel of Object.keys(values) as Channel[])
          values[channel] = values[channel]! * REDUCED_FIGURE_SCALE
      }
      for (const channel of Object.keys(values) as Channel[])
        values[channel] = clamp(values[channel]!)
      const lift = options.reducedMotion ? 0 : clamp(liftSpring.value)

      last = { values, body, lift }
      return {
        phase,
        art,
        values,
        body,
        yaw,
        lift,
        airborne: state === 'air',
        active: phase !== undefined || moving(),
      }
    },
  }
}

export type Flight = ReturnType<typeof createFlight>
