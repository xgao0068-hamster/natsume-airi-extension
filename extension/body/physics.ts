/**
 * The physics of the one body that moves.
 *
 * The ground is a set of horizontal segments: the exposed top edge of each window, and the top edge
 * of the Dock. A segment is a one-way platform. The body lands on it when it falls, and passes
 * through it when it moves up. All code here is a pure function of its arguments: it does not touch
 * the operating system. Positions are in screen points. The frame of the body is the character box,
 * and the figure is the part of the box that is drawn.
 *
 * A window list is ordered from the front window to the back window. A window "index" is a
 * zero-based position in that list, so the windows in front of index `i` are `wins[0..i-1]`.
 */
import type { Rect, WindowRect } from './geometry'

export interface PhysicsConstants {
  /** The fixed step in seconds. */
  dt: number
  /** The gravity while rising, in points per second squared. */
  gUp: number
  /** The gravity while falling. It is higher than `gUp`, so the body does not float. */
  gDown: number
  /** The speed limit of a throw, in points per second. */
  maxV: number
  /** The speed limit of a fall. */
  maxFall: number
  /** The horizontal air drag, per second. */
  drag: number
  /** Unused by the code in this module. Kept from the original constants. */
  maxT: number
  /** What happens at the left and right edge of the screen. */
  wall: 'bounce' | 'slide'
  /** The fraction of the horizontal speed that is kept, reversed, when the body bounces off a wall. */
  bounce: number
  /** Unused by the code in this module. Kept from the original constants. */
  restitution: number
  /** Unused by the code in this module. Kept from the original constants. */
  hopMin: number
  /** The deceleration of the body while it slides on a segment, in points per second squared. */
  friction: number
  /** Unused by the code in this module. Kept from the original constants. */
  slideMin: number
  /** The release snaps to a segment when the feet are at most this far above it. */
  snapUp: number
  /** The release snaps to a segment when the feet are at most this far below it. */
  snapDown: number
}

/** The tuning numbers. The object is mutable on purpose, so a caller can tune it. */
export const K: PhysicsConstants = {
  dt: 1 / 60,
  gUp: 2200,
  gDown: 3200,
  maxV: 3500,
  maxFall: 2600,
  drag: 0.6,
  maxT: 4,
  wall: 'bounce',
  bounce: 0.3,
  restitution: 0.12,
  hopMin: 900,
  friction: 2400,
  slideMin: 60,
  snapUp: 24,
  snapDown: 60,
}

/** A mouse position at a time in seconds. */
export interface TrailPoint {
  x: number
  y: number
  t: number
}

/** The release velocity from the last 0.1 seconds or so of the pointer trail. The speed is capped at `K.maxV`. */
export function velocity(trail: readonly TrailPoint[]): [vx: number, vy: number] {
  const a = trail[0]
  const b = trail[trail.length - 1]
  if (trail.length < 2 || !a || !b)
    return [0, 0]
  const dt = b.t - a.t
  if (dt <= 0.005)
    return [0, 0]
  let vx = (b.x - a.x) / dt
  let vy = (b.y - a.y) / dt
  const v = Math.sqrt(vx * vx + vy * vy)
  if (v > K.maxV) {
    vx = vx * K.maxV / v
    vy = vy * K.maxV / v
  }
  return [vx, vy]
}

/** A span of x values: `[from, to]`. */
export type Span = [number, number]

/** Removes `[c, d]` from every span and returns what is left. */
function cut(list: readonly Span[], c: number, d: number): Span[] {
  const out: Span[] = []
  for (const s of list) {
    if (d <= s[0] || c >= s[1]) {
      out.push(s)
    }
    else {
      if (c > s[0])
        out.push([s[0], c])
      if (d < s[1])
        out.push([d, s[1]])
    }
  }
  return out
}

/**
 * The x spans in `[left, right]` that no window in front of `index` hides, for the height band
 * from `top` to `bottom`.
 */
export function exposed(wins: readonly Rect[], index: number, left: number, right: number, top: number, bottom: number): Span[] {
  let spans: Span[] = [[left, right]]
  for (let i = 0; i < index; i++) {
    const w = wins[i]
    if (w && w.y < bottom && w.y + w.h > top)
      spans = cut(spans, w.x, w.x + w.w)
  }
  return spans
}

/** A window for the ground. `top` is the top of the usable area of the screen that has the top edge. */
export interface PlatformWindow extends WindowRect {
  top: number
}

export interface SegmentOptions {
  /** The size multiplier. */
  k: number
  /** The height of the character box at size 1, times `k` by the caller. */
  bh: number
  /** The gap between the bottom of the box and the sole of the foot. */
  foot: number
  /** The left and right edge of the figure inside the box, at size 1. */
  fig: { l: number, r: number }
  /** The width of the top edge, from its left end, where she does not stand. */
  left: number
  /** The width of the top edge, from its right end, where she does not stand. */
  right: number
}

/** A place to stand. `lo` and `hi` are the range of the left edge of the box. `y` is the bottom of the box. */
export interface Segment {
  lo: number
  hi: number
  y: number
  id?: number
  pid?: number
  floor?: false
}

/** The Dock top edge, as a landing result. It has no horizontal range. */
export interface FloorLanding {
  floor: true
  y: number
}

export type Landing = Segment | FloorLanding

/**
 * The segments for a window list. A window gives nothing when there is no room above it for the box,
 * or when `stand` is `false`. The part of a top edge that a window in front hides, at the height of
 * the figure, is cut out.
 */
export function segments(wins: readonly PlatformWindow[], o: SegmentOptions): Segment[] {
  const k = o.k
  const l = o.fig.l * k
  const r = o.fig.r * k
  const out: Segment[] = []
  for (const [i, w] of wins.entries()) {
    const y1 = w.y + o.foot - o.bh // the top of the box, with the feet on the top edge
    const y2 = w.y
    if (y1 >= w.top && w.stand !== false) {
      const spans = exposed(wins, i, w.x + o.left, w.x + w.w - o.right, y1, y2)
      for (const s of spans) {
        const lo = s[0] - l
        const hi = s[1] - r
        if (hi >= lo)
          out.push({ lo, hi, y: w.y + o.foot, id: w.id, pid: w.pid })
      }
    }
  }
  return out
}

/** The rectangle of the figure. `x` is the left edge of the box and `base` is the bottom of the box. */
export function body(x: number, base: number, o: Pick<SegmentOptions, 'k' | 'bh' | 'foot' | 'fig'>): Rect {
  return { x: x + o.fig.l * o.k, y: base - o.bh, w: (o.fig.r - o.fig.l) * o.k, h: o.bh - o.foot }
}

function hit(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** Whether a window in front of position `index` hides the figure. */
export function covered(figure: Rect, wins: readonly Rect[], index: number): boolean {
  for (let j = 0; j < index; j++) {
    const w = wins[j]
    if (w && hit(figure, w))
      return true
  }
  return false
}

/**
 * Whether the release is close enough to a top edge to stand on it at once. The feet must be at most
 * `snapUp` above and `snapDown` below the edge, and `x` must be in range. The nearest segment wins.
 */
export function snap(segs: readonly Segment[], x: number, feet: number): Segment | undefined {
  let best: Segment | undefined
  let bd: number | undefined
  for (const s of segs) {
    const d = feet - s.y
    if (d >= -K.snapUp && d <= K.snapDown && x >= s.lo && x <= s.hi && (bd === undefined || Math.abs(d) < bd)) {
      best = s
      bd = Math.abs(d)
    }
  }
  return best
}

/** The state of the body. `x` is the left edge of the box and `y` is the bottom. `on` is the segment she slides on. */
export interface BodyState {
  x: number
  y: number
  vx: number
  vy: number
  on?: Landing
}

export interface World {
  /** The range of the left edge of the box. */
  left: number
  right: number
  /** The top of the screen. */
  top: number
  /** The height of the box. */
  bh: number
  /** The bottom of the box when she stands on the Dock. */
  floor: number
}

/**
 * One fixed step. It returns the segment she has stopped on, or `undefined` while she still moves.
 *
 * In the air: the gravity is `gUp` while rising and `gDown` while falling, the fall speed is limited,
 * and the horizontal speed has air drag. A screen side bounces her back (`wall` = `bounce`) or holds
 * her (`slide`). The top of the screen stops the rise. The landing is a sweep: of the top edges that
 * the feet crossed in this step, the first one that is hit wins, so a fast throw does not tunnel.
 * She does not land on a top edge while she moves up.
 *
 * The landing does not bounce, and it clears the horizontal speed. The landing animation shows
 * the body settling, not the physics.
 */
export function step(b: BodyState, dt: number, w: World, segs?: readonly Segment[]): Landing | undefined {
  if (b.on) { // sliding on a top edge
    const s = b.on
    const dv = K.friction * dt
    if (Math.abs(b.vx) <= dv)
      b.vx = 0
    else
      b.vx = b.vx - dv * (b.vx > 0 ? 1 : -1)
    b.x = b.x + b.vx * dt
    const lo = s.floor ? w.left : s.lo
    const hi = s.floor ? w.right : s.hi
    if (b.x < lo || b.x > hi) {
      if (s.floor) {
        b.x = Math.max(lo, Math.min(hi, b.x))
        b.vx = 0
      }
      else { // slid off the end: fall
        b.on = undefined
        b.vy = 0
        return undefined
      }
    }
    if (b.vx === 0)
      return s
    return undefined
  }
  const px = b.x
  const py = b.y
  b.vy = Math.min(K.maxFall, b.vy + (b.vy < 0 ? K.gUp : K.gDown) * dt)
  b.vx = b.vx * Math.max(0, 1 - K.drag * dt)
  b.x = b.x + b.vx * dt
  b.y = b.y + b.vy * dt
  if (b.x < w.left || b.x > w.right) {
    b.x = Math.max(w.left, Math.min(w.right, b.x))
    b.vx = K.wall === 'bounce' ? -b.vx * K.bounce : 0
  }
  if (b.y - w.bh < w.top) {
    b.y = w.top + w.bh
    if (b.vy < 0)
      b.vy = 0
  }
  if (b.vy <= 0)
    return undefined
  let best: Landing | undefined
  let bt: number | undefined
  for (const s of segs ?? []) {
    if (py <= s.y && b.y >= s.y) {
      const t = b.y > py ? (s.y - py) / (b.y - py) : 0
      const x = px + (b.x - px) * t
      if (x >= s.lo && x <= s.hi && (bt === undefined || t < bt)) {
        best = s
        bt = t
      }
    }
  }
  if (best !== undefined && bt !== undefined) {
    b.x = px + (b.x - px) * bt
    b.y = best.y
  }
  else if (b.y >= w.floor) {
    best = { floor: true, y: w.floor }
    b.y = w.floor
  }
  else {
    return undefined
  }
  b.vy = 0
  b.vx = 0
  return best
}

export interface AdvanceResult {
  /** Where she stopped, or `undefined` while she still moves. */
  landed: Landing | undefined
  /** The time that is not yet used, in seconds. It is 0 after a landing. */
  acc: number
}

/**
 * The fixed-step loop. The timer gives the real time `elapsed`. It is added to `acc` and used in steps
 * of `K.dt`, so a timer that is late or jittery does not change how far a throw goes. One call uses at
 * most 0.25 seconds of `elapsed`.
 */
export function advance(b: BodyState, acc: number, elapsed: number, w: World, segs?: readonly Segment[]): AdvanceResult {
  acc = acc + Math.min(elapsed, 0.25)
  while (acc >= K.dt) {
    acc = acc - K.dt
    const r = step(b, K.dt, w, segs)
    if (r)
      return { landed: r, acc: 0 }
  }
  return { landed: undefined, acc }
}

/**
 * The first top edge straight below the box, for the landing shadow while she is held.
 * `undefined` means the Dock.
 */
export function below(segs: readonly Segment[], x: number, feet: number): Segment | undefined {
  let best: Segment | undefined
  for (const s of segs) {
    if (s.y >= feet && x >= s.lo && x <= s.hi && (best === undefined || s.y < best.y))
      best = s
  }
  return best
}

/**
 * Another window moves from `old` to `now` and its left or right edge sweeps into the figure.
 * It returns how far she must move sideways (positive is right), or 0 when nothing hits her.
 */
export function push(figure: Rect, old: Rect, now: Rect): number {
  if (!(now.y < figure.y + figure.h && now.y + now.h > figure.y))
    return 0
  const bl = figure.x
  const br = figure.x + figure.w
  if (now.x + now.w > bl && old.x + old.w <= bl + 1 && now.x < bl) // its right edge comes from the left
    return now.x + now.w - bl
  if (now.x < br && old.x >= br - 1 && now.x + now.w > br) // its left edge comes from the right
    return now.x - br
  return 0
}
