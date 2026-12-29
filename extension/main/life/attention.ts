/**
 * How she watches the pointer. It takes only the place of the pointer from her head, keeps nothing but the
 * last place, and writes no log.
 *
 * A pointer that stays near gets her eyes and then her head, and after a while she turns to it. A pointer
 * that only flies past gets her eyes. When it goes away she lets go slowly, and blinks before she turns back.
 */

/** The pointer is near within this distance from her head, in points. She lets go a little farther out. */
export const WATCH_NEAR = 400
export const WATCH_LEAVE = 450
/** A pointer that moved less than this is still in its place. */
export const STILL_RADIUS = 40
export const STILL_MS = 500
/** A pointer faster than this, in points per second, only gets her eyes. */
export const FLICK_SPEED = 700
/** She turns her body to a pointer that stayed this long, when it is this far to a side. */
export const TURN_AFTER_MS = 2500
export const TURN_MIN_SIDE = 90
export const TURN_YAW = 45
/** Leave a band between facing front and turning to a side. */
const FRONT_RADIUS = TURN_MIN_SIDE - STILL_RADIUS
/** She does not turn to the same side again within this time. */
export const SAME_SIDE_MS = 30_000
/** How long the pointer is away before she turns back, and then from the blink to the turn. */
export const LEAVE_MS = 1200
export const BLINK_LEAD_MS = 300

/** One look lasts this long, and is renewed before it ends. */
const LOOK_MS = 700
const RENEW_MS = 500

export interface Offset {
  /** From her head, in points. `x` is to the right and `y` up. */
  x: number
  y: number
}

export interface AttentionHost {
  look: (x: number, y: number, durationMs: number, eyesOnly: boolean) => void
  blink: () => void
  /** Turns her body. 0 is the front. */
  turn: (degrees: number) => void
}

const clamp = (value: number): number => Math.max(-1, Math.min(1, value))

function direction(x: number, yaw: number): number | undefined {
  if (Math.abs(x) > TURN_MIN_SIDE)
    return Math.sign(x)
  // The buffer only protects a turn toward the pointer, never one away from it.
  return Math.abs(x) <= FRONT_RADIUS || x * yaw < 0 ? 0 : undefined
}

export class Attention {
  private last: (Offset & { at: number }) | undefined
  private anchor: (Offset & { since: number, returnBlinkAt?: number }) | undefined
  /** When she began to watch. */
  private since: number | undefined
  private yaw = 0
  private leftAt: number | undefined
  private blinkedAt: number | undefined
  /** When she came back to the front on the way to the other side. */
  private crossedAt: number | undefined
  private sent: { x: number, y: number, at: number } | undefined
  private readonly turnedAt = new Map<number, number>()

  constructor(private readonly host: AttentionHost) {}

  /** How long she has watched without a break, or `undefined` when she does not. */
  watchedMs(now: number): number | undefined {
    return this.since === undefined ? undefined : now - this.since
  }

  private faceFront(now: number): void {
    if (this.yaw !== 0) {
      this.turnedAt.set(Math.sign(this.yaw), now)
      this.yaw = 0
      this.host.turn(0)
    }
  }

  /** She faces the front and forgets the pointer. */
  release(now: number): void {
    this.faceFront(now)
    this.last = undefined
    this.anchor = undefined
    this.since = undefined
    this.leftAt = undefined
    this.blinkedAt = undefined
    this.crossedAt = undefined
    this.sent = undefined
  }

  tick(now: number, pointer: Offset | undefined, canTurn: boolean): void {
    const distance = pointer ? Math.hypot(pointer.x, pointer.y) : Number.POSITIVE_INFINITY
    if (!pointer || distance > (this.since === undefined ? WATCH_NEAR : WATCH_LEAVE)) {
      this.away(now)
      return
    }
    this.leftAt = undefined
    this.blinkedAt = undefined
    const last = this.last
    this.last = { ...pointer, at: now }
    const speed = last && now > last.at ? Math.hypot(pointer.x - last.x, pointer.y - last.y) * 1000 / (now - last.at) : 0
    if (speed > FLICK_SPEED) {
      this.anchor = undefined
      this.look(now, pointer, true)
      return
    }
    const side = direction(pointer.x, this.yaw)
    // After facing front, a brief step past 90 must not inherit the time spent just inside it.
    const turning = this.yaw !== 0 || (this.crossedAt !== undefined && this.since !== undefined)
    // A return blink belongs to this stay. Do not carry it across the buffer or a pause in watching.
    const interrupted = this.anchor?.returnBlinkAt !== undefined && (!canTurn || (last && now - last.at > LOOK_MS))
    if (!this.anchor || interrupted || Math.hypot(pointer.x - this.anchor.x, pointer.y - this.anchor.y) > STILL_RADIUS
      || (turning && side !== direction(this.anchor.x, this.yaw)))
      this.anchor = { ...pointer, since: now }
    const still = now - this.anchor.since
    if (still >= STILL_MS)
      this.since ??= now
    if (this.since === undefined)
      return
    this.look(now, pointer, false)
    if (!canTurn || still < TURN_AFTER_MS)
      return
    if (side === undefined || side * TURN_YAW === this.yaw)
      return
    // Finish a return even if the other side becomes available during the blink.
    if (this.anchor.returnBlinkAt !== undefined) {
      if (now - this.anchor.returnBlinkAt < BLINK_LEAD_MS)
        return
      this.anchor.returnBlinkAt = undefined
      this.faceFront(now)
      this.crossedAt = now
      return
    }
    const before = this.turnedAt.get(side)
    if (side === 0 || (before !== undefined && now - before < SAME_SIDE_MS)) {
      if (this.yaw !== 0) {
        this.anchor.returnBlinkAt = now
        this.host.blink()
      }
      return
    }
    // From one side to the other: first to the front and a blink, then on.
    if (this.yaw !== 0) {
      this.faceFront(now)
      this.crossedAt = now
      this.host.blink()
      return
    }
    if (this.crossedAt !== undefined && now - this.crossedAt < BLINK_LEAD_MS)
      return
    this.crossedAt = undefined
    this.turnedAt.set(side, now)
    this.yaw = side * TURN_YAW
    this.host.turn(this.yaw)
  }

  private look(now: number, pointer: Offset, eyesOnly: boolean): void {
    const x = clamp(pointer.x / 350)
    const y = clamp(pointer.y / 300)
    const sent = this.sent
    if (!eyesOnly && sent && now - sent.at < RENEW_MS && Math.hypot(x - sent.x, y - sent.y) < 0.08)
      return
    this.sent = eyesOnly ? undefined : { x, y, at: now }
    this.host.look(x, y, LOOK_MS, eyesOnly)
  }

  private away(now: number): void {
    this.anchor = undefined
    this.last = undefined
    this.sent = undefined
    if (this.since === undefined && this.yaw === 0)
      return
    this.leftAt ??= now
    if (now - this.leftAt < LEAVE_MS)
      return
    if (this.yaw === 0) {
      this.since = undefined
      return
    }
    if (this.blinkedAt === undefined) {
      this.blinkedAt = now
      this.host.blink()
      return
    }
    if (now - this.blinkedAt >= BLINK_LEAD_MS)
      this.release(now)
  }
}
