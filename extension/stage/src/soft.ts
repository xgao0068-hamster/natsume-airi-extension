/**
 * The soft motion of her hair and her clothes (PRO-1261), on top of the pendulum of the hair and the springs of
 * the skirt: the pieces of each lock, the wave along the hem, the small cloth that comes late, the air of the
 * room, and the dent of a hand. It keeps only springs and times. `hair-field.ts` and `cloth-field.ts` put them on
 * the picture. The numbers to tune are in `softness.ts`.
 *
 * With nothing to follow and between two gusts of air, everything here is exactly zero, so no mesh is touched.
 * It does not touch Pixi or Live2D, so a test can run it.
 */

import type { ClothSoft } from './cloth-field'
import type { Deform } from './figure-motion'
import type { Breeze, HairKind, Strands } from './hair-field'
import type { HairSwing } from './hair-swing'
import type { MeshLayer } from './mesh-deform'
import type { Spring } from './spring'

import { createFollowers } from './follow'
import { MAX_SWING } from './hair-swing'
import { APRON_LINK, BOW_LINK, BREEZE, CLOTH_SEEN, CUFF_LINK, FRILL_CHAIN, HAIR_CHAIN, HEM_COLUMNS, HEM_LINK, LACE_LINK, LANES, POSE_KICKS, PRESS, SKIRT, SMALL_CLOTH } from './softness'
import { restingSpring, stepSpring } from './spring'

/** A gap longer than this is a pause, and everything starts over at rest. */
const PAUSE_MS = 250
/** Below this share of a gust the air is still. */
const FAINT_GUST = 0.08
/** The middle of the places of the hem. */
const MIDDLE = HEM_COLUMNS >> 1
/** A held press spreads the hair by this share of how far it goes down. */
const PRESS_SPREAD = 0.4

/** The share of a gust of air at a time, from 0 to 1. It is exactly 0 in the calm between two gusts. */
export function gustAt(nowMs: number): number {
  const at = ((nowMs % BREEZE.cycleMs) + BREEZE.cycleMs) % BREEZE.cycleMs
  if (at >= BREEZE.gustMs)
    return 0
  const share = Math.sin(Math.PI * at / BREEZE.gustMs) ** 2
  return share < FAINT_GUST ? 0 : share - FAINT_GUST
}

/** The turn that the air gives to the hair at a time. The wave runs from the root to the tip. */
function breezeAt(nowMs: number, kind: HairKind): Breeze {
  const gust = gustAt(nowMs)
  const share = kind === 'front' ? BREEZE.front : 1
  return (side, depth) => gust === 0
    ? 0
    : gust * share * BREEZE.hair * Math.sin(2 * Math.PI * (nowMs / BREEZE.waveMs - depth * 0.35) + side * 2.1 + (kind === 'front' ? 1.3 : 0))
}

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/** How far down a press is, from 1 at the bottom to a little under 0 on the bounce, or `undefined` when it is over. */
export function pressShare(sinceMs: number): number | undefined {
  if (!(sinceMs >= 0) || sinceMs >= PRESS.wholeMs)
    return undefined
  if (sinceMs < PRESS.downMs)
    return Math.sin(Math.PI / 2 * sinceMs / PRESS.downMs)
  const back = (sinceMs - PRESS.downMs) / (PRESS.wholeMs - PRESS.downMs)
  return (1 - back) ** 2 * Math.cos(1.5 * Math.PI * back)
}

/** The dent at a place of the window, `scale` window points for one point of the design window. */
export function createPress(at: { x: number, y: number }, share: number, scale: number): Deform {
  const radius = PRESS.radius * scale
  const by = PRESS.depth * scale * share
  return (point) => {
    const dx = point.x - at.x
    const near = 1 - Math.hypot(dx, point.y - at.y) / radius
    if (!(near > 0))
      return point
    const weight = smooth(near)
    return { x: point.x + dx / radius * by * PRESS_SPREAD * weight, y: point.y + by * weight }
  }
}

/** The small cloth that moves as one piece with its mesh. */
export type WornPart = 'cuff' | 'lace'

/**
 * Which meshes of a model are small cloth, by the ids of the model. The cuffs have meshes of their own on the
 * standing front only: in the other poses a cuff is painted on the forearm.
 */
export function wornParts(ids: readonly string[], pose: string): ReadonlyArray<WornPart | undefined> {
  return ids.map((id) => {
    if (/^ArtMeshHeadwear/.test(id))
      return 'lace'
    return pose === 'standing' && /^ArtMeshHandwear[LR][24]$/.test(id) ? 'cuff' : undefined
  })
}

export interface SoftInput {
  nowMs: number
  swing: Readonly<HairSwing>
  skirt: Readonly<{ puff: number, sway: number }>
  /** She is quiet, in a game, in do-not-disturb, or hidden. */
  calm: boolean
  /** What the governor allows (see `governor.ts`). */
  allow: { segments: boolean, breeze: boolean }
}

export interface SoftSwitches {
  /** The pieces of the hair and the hem, and the small cloth. */
  segments: boolean
  breeze: boolean
  touch: boolean
}

export function createSoftBody(options: { reducedMotion?: boolean } = {}) {
  const still = options.reducedMotion === true
  const chain = (kind: HairKind) => LANES.speed.map(speed => createFollowers(HAIR_CHAIN[kind], { limit: MAX_SWING, still: 0.001, speed }))
  const locks = { back: chain('back'), front: chain('front') }
  const hemLinks = Array.from({ length: HEM_COLUMNS }, () => HEM_LINK)
  const cloth = {
    puff: createFollowers(hemLinks, { limit: 1, still: 0.002, seen: CLOTH_SEEN.puff }),
    sway: createFollowers(hemLinks, { limit: 4, still: 0.012, seen: CLOTH_SEEN.sway }),
    frillPuff: createFollowers(FRILL_CHAIN, { limit: 1, still: 0.002, seen: CLOTH_SEEN.puff }),
    frillSway: createFollowers(FRILL_CHAIN, { limit: 4, still: 0.012, seen: CLOTH_SEEN.sway }),
    apronPuff: createFollowers([APRON_LINK], { limit: 1, still: 0.002, seen: CLOTH_SEEN.puff }),
    apronSway: createFollowers([APRON_LINK], { limit: 4, still: 0.012, seen: CLOTH_SEEN.sway }),
    bowPuff: createFollowers([BOW_LINK], { limit: 1, still: 0.002, seen: CLOTH_SEEN.puff }),
    bowSway: createFollowers([BOW_LINK], { limit: 4, still: 0.012, seen: CLOTH_SEEN.sway }),
    cuff: createFollowers([CUFF_LINK], { limit: 1, still: 0.002 }),
    lace: createFollowers([LACE_LINK], { limit: 1, still: 0.002 }),
  }
  const seat: Spring = restingSpring()
  /** The speed that sitting down still has to give to the seat, over about `SKIRT.kickMs`. */
  let seatPush = 0
  const switches: SoftSwitches = { segments: true, breeze: true, touch: true }

  let lastAt: number | undefined
  let now = 0
  let lead = MIDDLE
  let layered = false
  let calm = false
  let breathing = false
  let seated = 0
  let press: { x: number, y: number, at: number, scale: number } | undefined

  const moving = (): boolean =>
    (layered && ([...locks.back, ...locks.front].some(lock => lock.awake) || Object.values(cloth).some(part => part.awake)))
    || seat.value !== 0 || seat.velocity !== 0 || seatPush !== 0 || press !== undefined

  function rest(): void {
    for (const part of [...locks.back, ...locks.front, ...Object.values(cloth)])
      part.stop()
    seat.value = seat.velocity = seated = seatPush = 0
    press = undefined
    lead = MIDDLE
    lastAt = undefined
  }

  /** The pieces of the locks of one kind, none far from those in the middle. */
  function strandsOf(kind: HairKind): Strands {
    const [left, middle, right] = locks[kind]
    const near = (side: readonly number[]): number[] =>
      side.map((value, at) => middle!.values[at]! + Math.max(-LANES.apart, Math.min(LANES.apart, value - middle!.values[at]!)))
    return [near(left!.values), middle!.values, near(right!.values)]
  }

  return {
    switches,
    /** Whether something still moves. The stage draws at its full rate then. The air does not count. */
    get awake(): boolean {
      return moving()
    },
    step(input: SoftInput): void {
      const gap = lastAt === undefined ? 0 : input.nowMs - lastAt
      now = input.nowMs
      if (input.calm || !(gap >= 0) || gap > PAUSE_MS)
        rest()
      calm = input.calm
      lastAt = input.nowMs
      const wanted = switches.segments && input.allow.segments && !calm && !still
      // A change between soft and plain waits until she is still, or the hair would jump.
      if (wanted !== layered && (calm || !switches.segments || !moving()))
        layered = wanted
      breathing = switches.breeze && input.allow.breeze && !calm && !still
      if (press && (!switches.touch || pressShare(now - press.at) === undefined))
        press = undefined
      if (!(gap > 0) || gap > PAUSE_MS || calm)
        return
      for (const [kind, drive] of [['back', input.swing.long], ['front', input.swing.short]] as const) {
        for (const lock of locks[kind])
          lock.step(drive, gap)
      }
      const { puff, sway } = input.skirt
      cloth.puff.step(puff, gap, lead)
      cloth.sway.step(sway, gap, lead)
      cloth.frillPuff.step(puff, gap)
      cloth.frillSway.step(sway, gap)
      cloth.apronPuff.step(puff, gap)
      cloth.apronSway.step(sway, gap)
      cloth.bowPuff.step(puff, gap)
      cloth.bowSway.step(sway, gap)
      cloth.cuff.step(puff, gap)
      cloth.lace.step(puff, gap)
      const { omega, damping } = POSE_KICKS.seat
      const share = 1 - Math.exp(-gap / SKIRT.kickMs)
      seat.velocity += seatPush * share
      seatPush -= seatPush * share
      if (Math.abs(seatPush) < 0.2)
        seatPush = 0
      stepSpring(seat, 0, gap, omega, damping)
      if (seatPush === 0 && Math.abs(seat.value) < 0.02 && Math.abs(seat.velocity) < 0.2)
        seat.value = seat.velocity = 0
      seated = Math.max(-1, Math.min(1, seat.value)) || 0
    },
    /** The pieces of the locks, or `undefined` when the hair hangs plain. */
    get strands(): Readonly<Record<HairKind, Strands>> | undefined {
      return layered ? { back: strandsOf('back'), front: strandsOf('front') } : undefined
    },
    /** The air on the hair, or `undefined` in the calm between two gusts. */
    get breeze(): Readonly<Record<HairKind, Breeze>> | undefined {
      return breathing && gustAt(now) > 0 ? { back: breezeAt(now, 'back'), front: breezeAt(now, 'front') } : undefined
    },
    /** The turn of the tips of the long hair, for the directions that have no hair meshes of their own. */
    tail(plain: number): number {
      const lock = locks.back[1]!
      const value = layered ? lock.values.at(-1)! : plain
      return value + (breathing ? breezeAt(now, 'back')(1, 2.5) : 0)
    },
    /** The soft parts of the skirt, or `undefined` when it moves as one and no air moves it. */
    get cloth(): ClothSoft | undefined {
      const gust = breathing ? gustAt(now) : 0
      if (!layered && gust === 0)
        return undefined
      const breeze = Array.from({ length: HEM_COLUMNS }, (_, at) =>
        gust === 0 ? 0 : gust * BREEZE.hem * Math.sin(2 * Math.PI * now / (BREEZE.waveMs * 1.2) + at * 1.4))
      const none = Array.from({ length: HEM_COLUMNS }, () => 0)
      const off = (puff: { values: readonly number[] }, sway: { values: readonly number[] }) =>
        layered ? { puff: puff.values.at(-1)!, sway: sway.values.at(-1)! } : { puff: 0, sway: 0 }
      return {
        puff: layered ? cloth.puff.values : none,
        sway: layered ? cloth.sway.values : none,
        frill: off(cloth.frillPuff, cloth.frillSway),
        apron: off(cloth.apronPuff, cloth.apronSway),
        bow: off(cloth.bowPuff, cloth.bowSway),
        breeze,
      }
    },
    /** How far the skirt of a sitting body is pressed in, as the `puff` of the skirt. */
    get seat(): number {
      return seated
    },
    /** How far the small cloth is off its place, down the window, in points of the design window. */
    get worn(): Readonly<Record<WornPart, number>> {
      return layered
        ? { cuff: -cloth.cuff.values[0]! * SMALL_CLOTH.cuff || 0, lace: -cloth.lace.values[0]! * SMALL_CLOTH.lace || 0 }
        : { cuff: 0, lace: 0 }
    },
    /** The dent of a hand now, on points where they are drawn. */
    get press(): Deform | undefined {
      const share = press && pressShare(now - press.at)
      return press && share ? createPress(press, share, press.scale) : undefined
    },
    /** A hand on her head, at a place of the resting window. */
    pressHead(x: number, y: number, scale: number, nowMs: number): void {
      if (!still && !calm && switches.touch)
        press = { x, y, scale, at: nowMs }
    },
    /** She turns to another direction by `angle`, the offset that the hair gets: the wave runs from one side. */
    turn(angle: number): void {
      lead = angle > 0 ? 0 : HEM_COLUMNS - 1
      for (const lock of [...locks.back, ...locks.front]) {
        // The pieces stay where the hair was, and follow.
        if (layered && !still)
          lock.kick(angle)
      }
    },
    /** She lands: the wave runs from the middle to both sides. */
    land(): void {
      lead = MIDDLE
    },
    /** She sits down: the skirt falls in, and spreads. */
    sit(): void {
      if (still || calm || !switches.touch)
        return
      seatPush = -POSE_KICKS.seat.omega * POSE_KICKS.seat.speed
    },
    stop: rest,
  }
}

export type SoftBody = ReturnType<typeof createSoftBody>

/**
 * The move of the hair, with the small cloth and the dent of a hand on the headband added to it.
 *
 * @param scale - Window points for one point of the design window.
 */
export function wearLayer(
  parts: ReadonlyArray<WornPart | undefined>,
  hair: MeshLayer | undefined,
  offsets: Readonly<Record<WornPart, number>>,
  press: Deform | undefined,
  scale: number,
): MeshLayer | undefined {
  if (!offsets.cuff && !offsets.lace && !press)
    return hair
  return (drawable) => {
    const below = hair?.(drawable)
    const part = parts[drawable]
    if (!part)
      return below
    const down = offsets[part] * scale
    const dent = part === 'lace' ? press : undefined
    if (!down && !dent)
      return below
    return (point, vertex) => {
      const held = below ? below(point, vertex) : point
      const at = dent ? dent(held) : held
      return down ? { x: at.x, y: at.y + down } : at
    }
  }
}
