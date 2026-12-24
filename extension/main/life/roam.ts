/**
 * Why she goes to another place by herself, where to, and how often. She goes only to your places, and with none
 * to the Dock edge. Everything here is pure.
 */

import type { IdleState } from './away'
import type { DayTime, Place, Where } from './spots'

import { allowed, DAY_TIMES, samePlace, spots } from './spots'

export type RoamReason = 'tired' | 'rested' | 'bored' | 'time' | 'away' | 'yield' | 'asked'

/** The names that the preview and the question of the control socket show. */
export const ROAM_LABELS: Readonly<Record<RoamReason, string>> = Object.freeze({
  tired: '累了，找地方坐',
  rested: '歇够了，起来',
  bored: '待久了，换换',
  time: '到点了，去常待的地方',
  away: '你走开了，去打盹的地方',
  yield: '挡着你了，让开',
  asked: '现在就换一个',
})

/** Below this energy she looks for a seat, and from the next one she gets up again. */
export const TIRED_ENERGY = 30
export const RESTED_ENERGY = 80
/** She has been at one place this long, plus up to the spread: time for another. */
export const BORED_MIN_MS = 20 * 60_000
export const BORED_SPREAD_MS = 15 * 60_000
/** The most trips in an hour while you work, and while you do not. */
export const WORKING_PER_HOUR = 2
export const RESTING_PER_HOUR = 6
export const TRIP_GAP_MS = 4 * 60_000
/** You work when the system has not rested for this long, and a rest is this many seconds without input. */
export const WORKING_AFTER_MS = 5 * 60_000
export const PAUSE_SECONDS = 60
/** After you put her down she stays at least this long, but for being in the way. */
export const PLACED_HOLD_MS = 10 * 60_000
/** A place on the Dock edge that is this far from where she is, when the one straight below does not do. */
const FLOOR_STEP = 300

/** How often she may go: the count of the hour, and the gap between two trips. */
export class Pace {
  private trips: number[] = []
  private pausedAt: number | undefined

  observe(now: number, idle: IdleState | undefined): void {
    if (idle && (idle.locked || idle.seconds >= PAUSE_SECONDS))
      this.pausedAt = now
  }

  /** You used the keyboard or the mouse all of the last five minutes, as far as was seen. */
  working(now: number): boolean {
    return this.pausedAt === undefined || now - this.pausedAt >= WORKING_AFTER_MS
  }

  may(now: number): boolean {
    this.trips = this.trips.filter(at => now - at < 60 * 60_000)
    const last = this.trips.at(-1)
    return this.trips.length < (this.working(now) ? WORKING_PER_HOUR : RESTING_PER_HOUR)
      && (last === undefined || now - last >= TRIP_GAP_MS)
  }

  went(now: number): void {
    this.trips.push(now)
  }
}

/** A place to go to. */
export interface Destination extends Where {
  sit: boolean
}

export interface RoamContext {
  places: readonly Place[]
  /** Where she is now. */
  here: Destination
  time: DayTime
  /** The number of displays that there are now. */
  screens: number
  random: () => number
}

/** The places for a reason, the one to try first at the front. It is empty when she stays. */
export function destinations(reason: RoamReason, context: RoamContext): Destination[] {
  const { places, here } = context
  const own = spots(places).filter(place => place.screen < context.screens)
  const isHere = (place: Destination): boolean => samePlace(place, here) && place.sit === here.sit
  const byPuts = (list: Place[]): Place[] => [...list].sort((a, b) => b.puts - a.puts)
  const plain = (place: Place): Destination => ({ screen: place.screen, on: place.on, x: place.x, sit: place.sit })
  /** The Dock edge, for when she has no place to go to. A place on it that she is left alone at is passed over. */
  const floor = (): Destination[] => [0, -FLOOR_STEP, FLOOR_STEP]
    .map((step): Destination => ({ screen: here.screen, on: 'floor', x: Math.round(here.x + step), sit: false }))
    .filter(place => place.x >= 0 && allowed(places, place))
  const orFloor = (): Destination[] => own.length === 0 && here.on !== 'floor' ? floor().slice(0, 1) : []
  const others = (list: Place[]): Destination[] => list.map(plain).filter(place => !isHere(place))

  switch (reason) {
    case 'tired':
      return others(byPuts(own.filter(place => place.sit)))
    case 'rested': {
      const standing = others(byPuts(own.filter(place => !place.sit)))
      return standing.length > 0 ? standing : floor()
    }
    case 'time': {
      const index = DAY_TIMES.indexOf(context.time)
      const usual = own.filter(place => place.times[index]! > 0).sort((a, b) => b.times[index]! - a.times[index]!)
      // She is at the place of this time of day already.
      if (usual[0] && isHere(plain(usual[0])))
        return []
      return own.length === 0 ? orFloor() : others(usual)
    }
    case 'away': {
      // A nap is on her feet, so a place to stand comes first.
      const nap = [...byPuts(own.filter(place => !place.sit)), ...byPuts(own.filter(place => place.sit))]
      if (nap[0] && isHere(plain(nap[0])))
        return []
      return own.length === 0 ? orFloor() : others(nap)
    }
    case 'yield': {
      // Out of the way: any other place of hers, and else down to the Dock edge.
      return [...others(shuffled(own, context.random)), ...floor()].filter(place => !samePlace(place, here))
    }
    case 'bored':
    case 'asked':
      return own.length === 0 ? orFloor() : others(shuffled(own, context.random))
  }
}

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const left = [...list]
  const out: T[] = []
  while (left.length > 0)
    out.push(...left.splice(Math.min(left.length - 1, Math.floor(random() * left.length)), 1))
  return out
}
