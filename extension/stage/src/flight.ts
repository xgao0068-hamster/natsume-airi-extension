/**
 * What her body does when she is thrown: the moment she leaves the hand, the way up, the top, the way down,
 * a hit on a side or on the top of the screen, and the landing. It works from the motion state and the speed
 * that the main layer sends, so it does not touch Live2D or the physics of the body, and a test can run it.
 *
 * It is the body only. The faces, the comic marks, and what she does after a landing are the director's, in
 * `main/director.ts`. While she is calm (quiet, in a game, in do-not-disturb, or hidden) it does nothing,
 * and she shows the same make-do air pose as before (`pose-motion.ts`).
 *
 * `art` names the pose of the art that goes with the phase, and it changes at the points where the picture
 * changes. When the stage has those poses, it says so as she leaves the ground (`drawn`): then they bend, crouch,
 * and reach by themselves, and the body here only leans and sways the whole picture a little. Without them she
 * flies with the make-do pose, and the numbers here do all of it. See `air-pose.ts`.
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
/**
 * Faster than this she tumbles. Under the second speed she brings the turn that runs to its end, when the time
 * of the landing is not known.
 */
export const SPIN_SPEED = 1500
export const SPIN_STOP_SPEED = 900
/** At the full side speed, each direction of a turn shows for this long. A slower flight turns slower. */
export const SPIN_STEP_MS = 150
/** The most that she swings while she tumbles, in degrees. The window cuts her beyond that. */
export const SPIN_TILT = 16
/**
 * The directions that she can show one after another while she tumbles, so that she seems to turn. It is off:
 * the poses of the air have the front only, so she only swings (PRO-1293).
 */
export const SPIN_YAWS: readonly number[] = Object.freeze([0, 45, 90, 180, -90, -45])
export const SPIN_SHOWS_DIRECTIONS = false
/** One turn at the full side speed. */
export const SPIN_TURN_MS = SPIN_STEP_MS * SPIN_YAWS.length
/** A flight with little side speed still turns at this share of the fastest turn. */
const SPIN_SLOWEST = 0.4
/** To end a turn in time she turns at most this much faster than at the full side speed. */
const SPIN_HURRY = 2
/** The turn is whole this long before the landing, which is about how far the spring of the tilt is behind. */
const SPIN_LEAD_MS = 90
/** A turn that is this little past a whole one goes back to it, and does not go once more around. */
const SPIN_BACK = 0.25

const FULL_SIDE_SPEED = 1800
const FULL_FALL_SPEED = 2000
/** The arms wave this many times a second when she starts to fall, and this many when she falls fast. */
const WAVE_SLOW_HZ = 3
const WAVE_FAST_HZ = 6.5
/** With the art of the air, the whole picture is pressed and drawn out, and bent in the air, only this much. */
export const DRAWN_SQUASH = 0.2
export const DRAWN_BEND = 0.3
/**
 * With the art of the air she springs up a little as she stands, so that the change to the standing picture is
 * inside a move and is not seen. It stretches her from her soles, which stay on the ground. The picture changes
 * when the landing ends, as she rises fastest, and the standing one settles.
 */
export const REBOUND_STRETCH = 0.025
export const REBOUND_RISE_MS = 160
export const REBOUND_SETTLE_MS = 240
/** The stretch of the rebound, this long after the change of picture. Before it the time is under 0. */
export function reboundAt(sinceMs: number): number {
  return REBOUND_STRETCH * curve(sinceMs, [[-REBOUND_RISE_MS / 2, 0], [REBOUND_RISE_MS / 2, 1], [REBOUND_RISE_MS / 2 + REBOUND_SETTLE_MS, 0]])
}
/** What the art of the air does by itself: the arms and the waist. The head, the eyes, and the side lean stay. */
export const DRAWN_CHANNELS: readonly Channel[] = Object.freeze(['armL', 'armR', 'bodyX', 'bodyY', 'lean'])
/** How far the hardest hit presses her flat. */
const BUMP_PRESS = 0.12
/** A hit at this speed into what she hits, in points per second, presses all the way, and a slower one less. */
export const BUMP_FULL_SPEED = 1000
/** The press of the slowest hit, as a share of the hardest one. */
const BUMP_LEAST = 0.3
/** In a corner the hits come close together: a weaker one within this long adds nothing. */
export const BUMP_AGAIN_MS = 200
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
  /** In the air: the seconds until she lands, when it is known. */
  eta?: number
  /** The stage has the art of the air for this flight. It is read as she leaves the ground, and holds to the end. */
  drawn?: boolean
}

/** What the art of the air is played by. */
export interface AirSense {
  /** The speed up or down now, and as she left the ground, in points per second. Down is above 0. */
  vy: number
  launchVy: number
  /** The time until she lands, when it is known. */
  leftMs?: number
  /** A landing that runs: the time since she touched the ground, how long it lasts, and how fast she came. */
  land?: { sinceMs: number, ms: number, speed: number }
}

export interface FlightFrame {
  phase: FlightPhase | undefined
  art: ArtPhase | undefined
  /** This flight and its landing show the art of the air. */
  drawn: boolean
  air?: AirSense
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
export function curve(t: number, points: ReadonlyArray<readonly [number, number]>): number {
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

/** Leaves to the art of the air what it draws by itself. */
function leaveToArt(target: Target, phase: FlightPhase | undefined): void {
  for (const channel of DRAWN_CHANNELS)
    delete target.values[channel]
  const { body } = target
  for (const key of ['sx', 'sy'] as const) {
    if (body[key] !== undefined)
      body[key] = body[key]! * DRAWN_SQUASH
  }
  // The two sways after a hard landing stay as they are. The art of the landing dips her head by itself.
  if (phase === 'land')
    delete target.values.headY
  else if (body.bend !== undefined)
    body.bend *= DRAWN_BEND
  target.lift = 0
}

export function createFlight(options: { reducedMotion?: boolean } = {}) {
  let state: MotionState = 'standing'
  let vx = 0
  let vy = 0
  let drawn = false
  let launchVy = 0
  /** When the landing of the art of the air changes to the standing picture, while the rebound around it runs. */
  let rebound: number | undefined
  let launchUntil = Number.NEGATIVE_INFINITY
  let bump: { at: number, kind: 'wall' | 'ceiling', side: number, strength: number } | undefined
  let land: { at: number, heavy: boolean, speed: number } | undefined
  let catching: { at: number, frame: Target } | undefined
  let rising = false
  let apexAt: number | undefined
  let peakFall = 0
  /** The turns of the tumble, to the right above 0, and the whole turn that it ends at when she lands. */
  let spin: { turn: number, side: number, target?: number } | undefined
  let landingAt: number | undefined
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
    landingAt = undefined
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

  /** The whole turn that ends a turn that runs: the one just passed, or else the next one. */
  function wholeAhead(turn: number, side: number): number {
    return side > 0 ? Math.ceil(turn - SPIN_BACK) : Math.floor(turn + SPIN_BACK)
  }

  /**
   * Moves the tumble on by `dt`. A faster side speed turns faster, and a hit on a side turns it the other
   * way. With the time of the landing she comes to a whole turn just then, so she never snaps upright.
   * It returns `false` when the tumble is over.
   */
  function turnOn(now: { turn: number, side: number, target?: number }, nowMs: number, dt: number): boolean {
    if (Math.abs(vx) > 100)
      now.side = vx < 0 ? -1 : 1
    const rate = clamp(Math.abs(vx) / FULL_SIDE_SPEED, SPIN_SLOWEST, 1) / SPIN_TURN_MS
    const most = SPIN_HURRY / SPIN_TURN_MS * dt
    if (landingAt !== undefined) {
      const left = Math.max(dt, landingAt - SPIN_LEAD_MS - nowMs)
      const natural = now.turn + now.side * rate * left
      // The end is chosen once, and again only when the flight changed a lot.
      if (now.target === undefined || Math.abs(natural - now.target) > 0.75) {
        const ahead = wholeAhead(now.turn, now.side)
        now.target = now.side > 0 ? Math.max(ahead, Math.round(natural)) : Math.min(ahead, Math.round(natural))
      }
      now.turn += clamp((now.target - now.turn) * dt / left, -most, most)
      return true
    }
    now.target = undefined
    if (Math.hypot(vx, vy) >= SPIN_STOP_SPEED) {
      now.turn += now.side * rate * dt
      return true
    }
    const end = wholeAhead(now.turn, now.side)
    const step = dt / SPIN_TURN_MS * 1.5
    now.turn += clamp(end - now.turn, -step, step)
    return Math.abs(end - now.turn) > 1e-3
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
        const press = curve(t, [[0, 0], [0.25, 1], [0.6, -0.3], [1, 0]]) * bump!.strength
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
        drawn = false
        rebound = undefined
        rest()
        return
      }
      if (next === 'held') {
        // Caught, in the air or after a landing: all of it goes back to the carried pose at once.
        if (moving() || rebound !== undefined)
          catching = { at: nowMs, frame: last }
        clearAir()
        land = undefined
        drawn = false
        rebound = undefined
        return
      }
      if (next === 'air') {
        if (before !== 'air') {
          clearAir()
          land = undefined
          catching = undefined
          rebound = undefined
          peakFall = 0
          drawn = input.drawn === true
          launchVy = vy
          if (before === 'held' && Math.hypot(vx, vy) >= THROW_SPEED) {
            launchUntil = nowMs + LAUNCH_MS
            rising = vy < 0
          }
        }
        peakFall = Math.max(peakFall, vy)
        landingAt = input.eta === undefined || !Number.isFinite(input.eta) ? undefined : nowMs + input.eta * 1000
        const impact = input.impact
        if (impact && impact.kind !== 'land') {
          const into = Math.abs(impact.kind === 'wall' ? impact.vx : impact.vy)
          const strength = clamp(into / BUMP_FULL_SPEED, BUMP_LEAST, 1)
          // The side that she hit is the one that she flew toward.
          if (!bump || nowMs - bump.at >= BUMP_AGAIN_MS || strength > bump.strength)
            bump = { at: nowMs, kind: impact.kind, side: Math.sign(impact.vx), strength }
        }
        return
      }
      if (next === 'landing') {
        const speed = Math.max(peakFall, input.impact?.kind === 'land' ? input.impact.vy : 0)
        land = { at: nowMs, heavy: speed >= HEAVY_FALL_SPEED, speed }
        rebound = drawn ? nowMs + (land.heavy ? LAND_HEAVY_MS : LAND_LIGHT_MS) : undefined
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
        drawn = false
      }
      if (next === 'sitting') {
        land = undefined
        drawn = false
        rebound = undefined
      }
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
            drawn: false,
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
        art = phase === undefined ? undefined : phase === 'launch' ? (vy < 0 ? 'rise' : 'fall') : phase

      const target = targetOf(phase, nowMs, dt)
      if (drawn)
        leaveToArt(target, phase)

      const speed = Math.hypot(vx, vy)
      const flying = phase === 'launch' || phase === 'rise' || phase === 'apex' || phase === 'fall'
      if (state !== 'air' || options.reducedMotion)
        spin = undefined
      else if (!spin && flying && speed >= SPIN_SPEED && (landingAt === undefined || landingAt - nowMs >= SPIN_TURN_MS / 2))
        spin = { turn: 0, side: vx < 0 ? -1 : 1 }
      let yaw: number | undefined
      if (spin && !turnOn(spin, nowMs, dt))
        spin = undefined
      if (spin) {
        target.body.tilt = SPIN_TILT * Math.sin(2 * Math.PI * spin.turn)
        if (SPIN_SHOWS_DIRECTIONS) {
          const share = spin.turn - Math.floor(spin.turn)
          yaw = SPIN_YAWS[Math.round(share * SPIN_YAWS.length) % SPIN_YAWS.length]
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

      if (rebound !== undefined) {
        if (nowMs - rebound >= REBOUND_RISE_MS / 2 + REBOUND_SETTLE_MS) {
          rebound = undefined
        }
        else {
          const up = reboundAt(nowMs - rebound)
          if (up !== 0)
            moved.sy = (moved.sy ?? 0) + up
        }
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
        drawn,
        ...(drawn
          ? {
              air: {
                vy,
                launchVy,
                ...(landingAt === undefined ? {} : { leftMs: Math.max(0, landingAt - nowMs) }),
                ...(land ? { land: { sinceMs: nowMs - land.at, ms: land.heavy ? LAND_HEAVY_MS : LAND_LIGHT_MS, speed: land.speed } } : {}),
              },
            }
          : {}),
        values,
        body,
        yaw,
        lift,
        airborne: state === 'air',
        active: phase !== undefined || moving() || rebound !== undefined,
      }
    },
  }
}

export type Flight = ReturnType<typeof createFlight>
