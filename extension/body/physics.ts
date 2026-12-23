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

/** The numbers that change how heavy the body feels. A set of them is one "feel". */
export interface Feel {
  /** The gravity, in points per second squared. It is the same while rising and while falling. */
  g: number
  /** The fraction of the vertical speed that is kept, reversed, when the head hits the top of the screen. */
  ceilingKeepY: number
  /** The fraction of the horizontal speed that is kept when the head hits the top of the screen. */
  ceilingKeepX: number
  /** The fraction of the horizontal speed that is kept, reversed, when the body bounces off a wall. */
  wallKeep: number
  /** The part of the horizontal air drag that does not depend on the speed, per second. */
  drag: number
  /** The part of the horizontal air drag that grows with the speed, per point. */
  dragSpeed: number
  /** The longest recovery step after a landing, in points. */
  recoverMax: number
}

/** The feels that can be chosen. Change `FEEL` to use another one. */
export const FEELS = {
  realistic: { g: 2600, ceilingKeepY: 0.35, ceilingKeepX: 0.65, wallKeep: 0.42, drag: 0.1, dragSpeed: 0.00012, recoverMax: 46 },
  light: { g: 1500, ceilingKeepY: 0.55, ceilingKeepX: 0.8, wallKeep: 0.62, drag: 0.3, dragSpeed: 0.00022, recoverMax: 60 },
  steady: { g: 3900, ceilingKeepY: 0.15, ceilingKeepX: 0.5, wallKeep: 0.2, drag: 0.1, dragSpeed: 0.0001, recoverMax: 24 },
} satisfies Record<string, Feel>

/** The feel in use. This is the only line to change for another feel. */
export const FEEL: keyof typeof FEELS = 'realistic'

export interface PhysicsConstants extends Feel {
  /** The fixed step in seconds. */
  dt: number
  /** The speed limit of a throw, in points per second. */
  maxV: number
  /** The speed limit of a fall. */
  maxFall: number
  /** Unused by the code in this module. Kept from the original constants. */
  maxT: number
  /** What happens at the left and right edge of the screen. */
  wall: 'bounce' | 'slide'
  /** A hit on a wall that is slower than this does not bounce, so a body that leans on a wall does not shake. */
  wallMin: number
  /** Unused by the code in this module. Kept from the original constants. */
  restitution: number
  /** Unused by the code in this module. Kept from the original constants. */
  hopMin: number
  /** Unused by the code in this module. Kept from the original constants. */
  slideMin: number
  /** The release snaps to a segment when the feet are at most this far above it. */
  snapUp: number
  /** The release snaps to a segment when the feet are at most this far below it. */
  snapDown: number
  /** A release that is faster than this, in points per second, is a throw: it does not snap. */
  snapSpeed: number
  /** The length of the recovery step for each point per second of horizontal speed at the landing, in seconds. */
  recoverPerSpeed: number
  /** The time constant of the recovery step, in seconds. */
  recoverTau: number
}

/** The tuning numbers. The object is mutable on purpose, so a caller can tune it. */
export const K: PhysicsConstants = {
  ...FEELS[FEEL],
  dt: 1 / 60,
  maxV: 3500,
  maxFall: 2600,
  maxT: 4,
  wall: 'bounce',
  wallMin: 120,
  restitution: 0.12,
  hopMin: 900,
  slideMin: 60,
  snapUp: 24,
  snapDown: 60,
  snapSpeed: 250,
  recoverPerSpeed: 0.04,
  recoverTau: 0.04,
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
 * Whether the release is close enough to a top edge to stand on it at once. The body must be put down
 * gently: `speed` is at most `snapSpeed`. The feet must be at most `snapUp` above and `snapDown` below the
 * edge, and `x` must be in range. The nearest segment wins.
 */
export function snap(segs: readonly Segment[], x: number, feet: number, speed = 0): Segment | undefined {
  if (speed > K.snapSpeed)
    return undefined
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

/** A hit on the top of the screen, on a side of the screen, or on the ground. */
export interface Impact {
  kind: 'land' | 'wall' | 'ceiling'
  /** The velocity just before the hit, in points per second. */
  vx: number
  vy: number
}

/** The state of the body. `x` is the left edge of the box and `y` is the bottom. */
export interface BodyState {
  x: number
  y: number
  vx: number
  vy: number
  /** The hit that nobody has read yet. The caller clears it. */
  hit?: Impact
  /** The part of the recovery step after a landing that is still to do, in points. Positive is right. */
  recover?: number
}

export interface World {
  /** The range of the left edge of the box. */
  left: number
  right: number
  /** The highest place of the top of the figure. */
  top: number
  /** The height of the box. */
  bh: number
  /** The bottom of the box when she stands on the Dock. */
  floor: number
}

/** Keeps one hit until it is read: a landing wins, and else the faster hit. */
function record(b: BodyState, hit: Impact): void {
  if (!b.hit || hit.kind === 'land' || Math.hypot(hit.vx, hit.vy) > Math.hypot(b.hit.vx, b.hit.vy))
    b.hit = hit
}

/**
 * The recovery step for a landing at `x` with the horizontal speed `vx`: a short distance in the
 * direction of the speed, at most `recoverMax`, that does not leave `[lo, hi]`.
 */
export function recovery(x: number, vx: number, lo: number, hi: number): number {
  const d = Math.sign(vx) * Math.min(K.recoverMax, Math.abs(vx) * K.recoverPerSpeed)
  const move = Math.max(lo, Math.min(hi, x + d)) - x
  return Math.abs(move) < 0.5 ? 0 : move
}

/** One fixed step of the recovery step. It is fast at first and slow at the end. It returns `true` when done. */
export function recover(b: BodyState, dt: number): boolean {
  const left = b.recover ?? 0
  let move = left * (1 - Math.exp(-dt / K.recoverTau))
  if (Math.abs(left - move) < 0.5)
    move = left
  b.x = b.x + move
  b.recover = move === left ? undefined : left - move
  return b.recover === undefined
}

/**
 * One fixed step in the air. It returns the segment she has landed on, or `undefined` while she still flies.
 *
 * The gravity is the same while rising and while falling, and the fall speed is limited. The horizontal
 * speed has air drag that grows with the speed. A screen side bounces her back (`wall` = `bounce`) by the
 * speed of the hit, and holds her when the hit is slow or `wall` is `slide`. The top of the screen
 * throws her back down and takes a part of the horizontal speed. The landing is a sweep: of the top
 * edges that the feet crossed in this step, the first one that is hit wins, so a fast throw does not
 * tunnel. She does not land on a top edge while she moves up.
 *
 * The landing does not bounce, and it clears the speed. It sets `recover`, the short step that the
 * caller does with `recover()`. Each hit is left in `b.hit`.
 */
export function step(b: BodyState, dt: number, w: World, segs?: readonly Segment[]): Landing | undefined {
  const px = b.x
  const py = b.y
  const speed = Math.hypot(b.vx, b.vy)
  b.vy = Math.min(K.maxFall, b.vy + K.g * dt)
  b.vx = b.vx * Math.max(0, 1 - (K.drag + K.dragSpeed * speed) * dt)
  b.x = b.x + b.vx * dt
  b.y = b.y + b.vy * dt
  if (b.x < w.left || b.x > w.right) {
    b.x = Math.max(w.left, Math.min(w.right, b.x))
    if (K.wall === 'bounce' && Math.abs(b.vx) >= K.wallMin) {
      record(b, { kind: 'wall', vx: b.vx, vy: b.vy })
      b.vx = -b.vx * K.wallKeep
    }
    else {
      b.vx = 0
    }
  }
  // Only a body that moves up hits the top. One that starts above it and falls is left to fall.
  if (b.vy < 0 && b.y - w.bh < w.top) {
    record(b, { kind: 'ceiling', vx: b.vx, vy: b.vy })
    b.y = w.top + w.bh
    b.vy = -b.vy * K.ceilingKeepY
    b.vx = b.vx * K.ceilingKeepX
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
  record(b, { kind: 'land', vx: b.vx, vy: b.vy })
  const move = recovery(b.x, b.vx, best.floor ? w.left : best.lo, best.floor ? w.right : best.hi)
  b.recover = move === 0 ? undefined : move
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
