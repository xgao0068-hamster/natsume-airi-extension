/**
 * The slide after a landing: she goes on in the direction of the flight and is braked by friction,
 * and a very fast landing first hops once or twice. It is a function of the time since the landing,
 * so any frame rate draws the same motion, and a late timer does not stop it for a frame.
 */

export const SLIDE = {
  /** The part of the braking that grows with the speed, per second. */
  drag: 11,
  /** The part of the braking that does not, in points per second squared. With it the slide ends. */
  friction: 200,
  /** A landing slower than this sideways does not slide. */
  minSpeed: 60,
  /** A landing hops when it is faster than this sideways. */
  hopSpeed: 1500,
  /** A landing hops too when it falls faster than this. */
  hopFall: 2000,
  /** The speed above the limit that gives the highest hop. */
  hopRange: 1500,
  hopLow: 12,
  /** The highest hop, in points. It stays under 40. */
  hopHigh: 36,
  /** The second hop is this much of the first one. It is left out after a low first hop. */
  hopNext: 0.35,
  hopNextFrom: 20,
  /** At the edge of a window, a slide that is still faster than this takes her off it. */
  leaveSpeed: 220,
} as const

export interface Hop {
  height: number
  seconds: number
}

export interface Slide {
  /** 1 to the right, -1 to the left. */
  dir: 1 | -1
  /** The sideways speed at the landing, or 0 when she only hops. */
  speed: number
  /** The hops, each lower than the one before. */
  hops: Hop[]
  /** The time until the slide and the hops are over, in seconds. */
  seconds: number
}

export interface SlideState {
  /** How far she went from the place of the landing, in points. It is never negative. */
  distance: number
  speed: number
  /** How high she is over the ground, in points. */
  height: number
  done: boolean
}

/** The time until the friction stops a slide of this speed. */
function stopSeconds(speed: number): number {
  return Math.log(1 + SLIDE.drag * speed / SLIDE.friction) / SLIDE.drag
}

/** How far a slide of this speed goes: about 80 points at 1000 and 260 at 3000. */
export function slideDistance(speed: number): number {
  return stateAt({ dir: 1, speed, hops: [], seconds: stopSeconds(speed) }, Number.POSITIVE_INFINITY).distance
}

/** The slide of a landing with the velocity `(vx, vy)`, or `undefined` when she stands still at once. */
export function createSlide(vx: number, vy: number, g: number): Slide | undefined {
  const sideways = Math.abs(vx)
  const speed = sideways >= SLIDE.minSpeed ? sideways : 0
  const over = Math.max(sideways - SLIDE.hopSpeed, vy - SLIDE.hopFall)
  const hops: Hop[] = []
  if (over > 0) {
    const height = SLIDE.hopLow + (SLIDE.hopHigh - SLIDE.hopLow) * Math.min(1, over / SLIDE.hopRange)
    const hop = (h: number): Hop => ({ height: h, seconds: 2 * Math.sqrt(2 * h / g) })
    hops.push(hop(height))
    if (height >= SLIDE.hopNextFrom)
      hops.push(hop(height * SLIDE.hopNext))
  }
  if (speed === 0 && hops.length === 0)
    return undefined
  const air = hops.reduce((sum, hop) => sum + hop.seconds, 0)
  return { dir: vx < 0 ? -1 : 1, speed, hops, seconds: Math.max(speed > 0 ? stopSeconds(speed) : 0, air) }
}

export function stateAt(slide: Slide, seconds: number): SlideState {
  const t = Math.max(0, seconds)
  const { drag, friction } = SLIDE
  const stop = slide.speed > 0 ? stopSeconds(slide.speed) : 0
  const u = Math.min(t, stop)
  const decay = Math.exp(-drag * u)
  const lead = slide.speed + friction / drag
  const distance = slide.speed > 0 ? lead * (1 - decay) / drag - friction * u / drag : 0
  const speed = t < stop ? lead * decay - friction / drag : 0
  let left = t
  let height = 0
  for (const hop of slide.hops) {
    if (left < hop.seconds) {
      const share = left / hop.seconds
      height = 4 * hop.height * share * (1 - share)
      break
    }
    left -= hop.seconds
  }
  return { distance, speed: Math.max(0, speed), height, done: t >= slide.seconds }
}
