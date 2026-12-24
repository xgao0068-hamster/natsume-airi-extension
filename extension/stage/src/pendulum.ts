/**
 * The motions that have weight: how she hangs while she is held, how she keeps her balance on a window that
 * moves, and how the swing under a window goes on after she sits down or gets up. Each one is a number that the
 * scene turns or bends her by. It does not touch Pixi, so a test can run it.
 *
 * The signs are those of `figure-motion.ts`: an angle or a lean above 0 is clockwise, so the top goes to the
 * right. For a body that hangs, clockwise takes the feet to the left.
 */

import type { Rect } from './geometry'

/** The longest step of the solution, in seconds. A longer frame is cut into steps of this. */
const STEP = 1 / 120
/** A frame that is later than this, in seconds, counts as this: nothing flies off after a pause. */
const LONGEST_FRAME = 0.1

function frame(dtMs: number): { steps: number, dt: number } {
  const seconds = Math.max(0, Math.min(LONGEST_FRAME, dtMs / 1000))
  const steps = Math.max(1, Math.ceil(seconds / STEP))
  return { steps, dt: seconds / steps }
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0
}

// ---------------------------------------------------------------------------
// Held
// ---------------------------------------------------------------------------

/**
 * The hanging body. `omega` and `damping` are chosen for the look and not from her drawn length: she swings
 * twice in about a second after the pointer stops. `length` is the distance from the grip to her weight, in
 * screen points.
 */
export const PENDULUM = Object.freeze({
  omega: 12,
  damping: 0.18,
  length: 150,
  /** The most that she swings to a side, in radians. The window may hold less: see `keepInWindow`. */
  maxAngle: 35 * Math.PI / 180,
  /** A pointer that sends nothing for this long, in milliseconds, is still. */
  stillMs: 60,
  /** The time between two samples that the speed is taken over is at least this, in milliseconds. */
  minSampleMs: 8,
  /** How fast the angle goes away after she is let go, per second. */
  letGoPerSecond: 16,
})

/** Under these she hangs still, and nothing is left to draw. */
const ANGLE_REST = 0.008
const RATE_REST = 0.08

export function createPendulum() {
  /** The angle in radians and its rate. */
  let angle = 0
  let rate = 0
  let held = false
  /** The speed of the grip that the body has felt, in points per second. */
  let grip = 0
  let sample: { x: number, t: number } | undefined
  let sampleAt = Number.NEGATIVE_INFINITY
  let lastAt: number | undefined

  /** The grip changes its speed to `next`: the body lags behind, so it turns against the change. */
  function feel(next: number): void {
    rate += (next - grip) / PENDULUM.length * Math.cos(angle)
    grip = next
  }

  return {
    get held() {
      return held
    },
    get angle() {
      return angle
    },
    /** Something of it still moves. */
    get active() {
      return held || angle !== 0 || rate !== 0
    },
    /**
     * She is taken in the hand. `vx` is the speed that she had, for a catch in the air: the hand stops her
     * grip, and the rest of her goes on.
     */
    hold(vx = 0): void {
      if (held)
        return
      held = true
      sample = undefined
      grip = finite(vx)
      sampleAt = Number.NEGATIVE_INFINITY
      if (grip !== 0)
        feel(0)
    },
    /**
     * A place of the pointer, in screen points. `tMs` is the time of the pointer event, which gives the speed,
     * and `nowMs` the time of the page, which tells when the pointer is still.
     */
    pointer(x: number, tMs: number, nowMs = tMs): void {
      if (!held || !Number.isFinite(x) || !Number.isFinite(tMs))
        return
      if (!sample) {
        sample = { x, t: tMs }
        sampleAt = nowMs
        return
      }
      const ms = tMs - sample.t
      if (ms < PENDULUM.minSampleMs)
        return
      feel((x - sample.x) / (ms / 1000))
      sample = { x, t: tMs }
      sampleAt = nowMs
    },
    /**
     * Lets her go and returns the speed of her weight about the grip, in points per second. It is added to the
     * speed of the pointer, so a swing carries her on.
     */
    release(): { vx: number, vy: number } {
      const sway = held
        ? { vx: -Math.cos(angle) * rate * PENDULUM.length, vy: -Math.sin(angle) * rate * PENDULUM.length }
        : { vx: 0, vy: 0 }
      held = false
      rate = 0
      grip = 0
      sample = undefined
      return sway
    },
    stop(): void {
      held = false
      angle = 0
      rate = 0
      grip = 0
      sample = undefined
    },
    /** Moves it to the time `nowMs` and returns the angle. */
    step(nowMs: number): number {
      const { steps, dt } = frame(lastAt === undefined ? 16 : nowMs - lastAt)
      lastAt = nowMs
      if (!held) {
        // Let go: the angle that is left goes away fast, and without a jump.
        angle *= Math.exp(-dt * steps * PENDULUM.letGoPerSecond)
        if (Math.abs(angle) < ANGLE_REST)
          angle = 0
        return angle
      }
      if (grip !== 0 && nowMs - sampleAt > PENDULUM.stillMs)
        feel(0)
      const { omega, damping, maxAngle } = PENDULUM
      for (let i = 0; i < steps; i += 1) {
        rate += (-omega * omega * Math.sin(angle) - 2 * damping * omega * rate) * dt
        angle += rate * dt
        if (Math.abs(angle) > maxAngle) {
          angle = Math.sign(angle) * maxAngle
          if (rate * angle > 0)
            rate = 0
        }
      }
      if (Math.abs(angle) < ANGLE_REST && Math.abs(rate) < RATE_REST) {
        angle = 0
        rate = 0
      }
      return angle
    },
  }
}

export type Pendulum = ReturnType<typeof createPendulum>

// ---------------------------------------------------------------------------
// Balance on a window that moves
// ---------------------------------------------------------------------------

export const BALANCE = Object.freeze({
  omega: 10,
  damping: 0.35,
  /** Degrees per second of lean for each point per second that the window changes its speed by. */
  leanPerSpeed: 0.17,
  maxLean: 14,
  /** Scale per second of the knees for each point per second. */
  kneePerSpeed: 0.0016,
  maxKnee: 0.1,
})

/**
 * Her balance on a window. `lean` is the bend of her upper body in degrees: against a window that sets off,
 * and on forward when it stops. `knee` is added to her height: under 0 her knees give.
 */
export function createBalance() {
  const lean = { value: 0, velocity: 0 }
  const knee = { value: 0, velocity: 0 }
  let lastAt: number | undefined

  function rest(): void {
    lean.value = lean.velocity = knee.value = knee.velocity = 0
  }

  return {
    get active() {
      return lean.value !== 0 || lean.velocity !== 0 || knee.value !== 0 || knee.velocity !== 0
    },
    /** The window changed its speed by this much, in points per second, with `vy` downward. */
    jolt(vx: number, vy: number): void {
      lean.velocity -= finite(vx) * BALANCE.leanPerSpeed
      // A window that sets off upward, or that stops on the way down, presses her down.
      knee.velocity += finite(vy) * BALANCE.kneePerSpeed
    },
    stop: rest,
    step(nowMs: number): { lean: number, knee: number } {
      const { steps, dt } = frame(lastAt === undefined ? 16 : nowMs - lastAt)
      lastAt = nowMs
      const { omega, damping, maxLean, maxKnee } = BALANCE
      for (let i = 0; i < steps; i += 1) {
        for (const [spring, max] of [[lean, maxLean], [knee, maxKnee]] as const) {
          spring.velocity += (-omega * omega * spring.value - 2 * damping * omega * spring.velocity) * dt
          spring.value = Math.max(-max, Math.min(max, spring.value + spring.velocity * dt))
        }
      }
      if (Math.abs(lean.value) < 0.15 && Math.abs(lean.velocity) < 1.5 && Math.abs(knee.value) < 0.002 && Math.abs(knee.velocity) < 0.02)
        rest()
      return { lean: lean.value, knee: knee.value }
    },
  }
}

export type Balance = ReturnType<typeof createBalance>

// ---------------------------------------------------------------------------
// The swing
// ---------------------------------------------------------------------------

export const SEAT_SWING = Object.freeze({
  /** One swing to and fro, in milliseconds. */
  periodMs: 620,
  /** It is over after this long. */
  durationMs: 1600,
  /** The angle that it starts at when she sits down, and when she gets up, in degrees. It is never more than 5. */
  sitDegrees: 5,
  leaveDegrees: 4,
  /** Once in a while, while she sits, it moves a little. */
  idleDegrees: 1.2,
  idleEveryMs: 14_000,
  idleSpreadMs: 9_000,
})

/** The measures of `SEAT` in `body/window-seat.ts` that place the edge of the window over the seat. */
export const SEAT_HANG = Object.freeze({ boardDepth: 113, headroom: 105 })

/**
 * The point that the seat under a window hangs from: the top edge of the window, over the middle of her. The
 * body process puts the seat line `boardDepth` below that edge, at the scale of her size.
 */
export function seatHang(body: Rect, seatY: number): { x: number, y: number } {
  const scale = (seatY - body.y) / SEAT_HANG.headroom
  return { x: body.x + body.width / 2, y: seatY - SEAT_HANG.boardDepth * scale }
}

/**
 * The swing under her. It is pushed when she sits down and when she gets up, and after it is still it moves a
 * little once in a while. While she is calm, and with reduced motion, it does not move.
 */
export function createSeatSwing(options: { reducedMotion?: boolean, random?: () => number } = {}) {
  const random = options.random ?? Math.random
  let seated = false
  let quiet = false
  let swing: { at: number, degrees: number } | undefined
  let nextAt: number | undefined
  let degrees = 0

  function push(nowMs: number, amplitude: number): void {
    swing = { at: nowMs, degrees: amplitude }
  }

  function wait(nowMs: number): number {
    return nowMs + SEAT_SWING.idleEveryMs + random() * SEAT_SWING.idleSpreadMs
  }

  return {
    get active() {
      return swing !== undefined
    },
    /** She sits on the board (`on`), or she does not any more. */
    set(on: boolean, calm: boolean, nowMs: number): void {
      quiet = calm || options.reducedMotion === true
      if (quiet) {
        swing = undefined
        nextAt = undefined
        degrees = 0
      }
      if (on === seated) {
        if (on && !quiet)
          nextAt ??= wait(nowMs)
        return
      }
      seated = on
      nextAt = undefined
      if (quiet)
        return
      push(nowMs, on ? SEAT_SWING.sitDegrees : SEAT_SWING.leaveDegrees)
      if (on)
        nextAt = wait(nowMs)
    },
    /** The angle at the time `nowMs`, in degrees. */
    step(nowMs: number): number {
      if (!swing && seated && !quiet && nextAt !== undefined && nowMs >= nextAt) {
        push(nowMs, SEAT_SWING.idleDegrees)
        nextAt = wait(nowMs)
      }
      if (!swing)
        return 0
      const t = (nowMs - swing.at) / SEAT_SWING.durationMs
      if (t >= 1 || t < 0) {
        swing = undefined
        degrees = 0
        return 0
      }
      // It dies away to nothing at the end, with no last jump.
      degrees = swing.degrees * (1 - t) ** 2 * Math.sin(2 * Math.PI * (nowMs - swing.at) / SEAT_SWING.periodMs)
      return degrees
    },
  }
}

export type SeatSwing = ReturnType<typeof createSeatSwing>
