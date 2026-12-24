/**
 * Where you put her. A place is a display, the Dock edge or a top edge of a window, and how far from the left of
 * the display: numbers only, with no window title and no application name. A place that you put her at three
 * times is hers. One that you take her away from twice, after she went there by herself, she leaves alone until
 * you put her there three times again. Everything here is pure.
 */

/** Two places this near to each other, from left to right, are one. */
export const SAME_PLACE = 150
export const PUTS_FOR_SPOT = 3
export const TAKES_TO_BLOCK = 2
export const PUTS_TO_UNBLOCK = 3
/** This many places are kept. The one that was touched longest ago goes first. */
export const MAX_PLACES = 30

export const DAY_TIMES = ['morning', 'afternoon', 'evening'] as const
export type DayTime = typeof DAY_TIMES[number]

/** The part of the day of a place. The night is a part of the evening. */
export function dayTime(hour: number): DayTime {
  if (hour >= 5 && hour < 12)
    return 'morning'
  return hour >= 12 && hour < 18 ? 'afternoon' : 'evening'
}

export interface Where {
  /** The number of the display, from the left. */
  screen: number
  on: 'floor' | 'window'
  /** The middle of her body from the left of the work area of the display, in points. */
  x: number
}

export interface Place extends Where {
  /** How she sat or stood there the last time. */
  sit: boolean
  /** How often you put her there. */
  puts: number
  /** How often you took her away after she went there by herself. */
  takes: number
  /** How often you put her back since it is left alone. */
  back: number
  /** How often you put her there in the morning, the afternoon, and the evening. */
  times: [number, number, number]
  /** When it was touched last, as the time of day in milliseconds. */
  at: number
}

export function samePlace(a: Where, b: Where): boolean {
  return a.screen === b.screen && a.on === b.on && Math.abs(a.x - b.x) <= SAME_PLACE
}

export function blocked(place: Place): boolean {
  return place.takes >= TAKES_TO_BLOCK
}

/** Her place: one that she was put at often enough and is not left alone. */
export function isSpot(place: Place): boolean {
  return place.puts >= PUTS_FOR_SPOT && !blocked(place)
}

export function spots(places: readonly Place[]): Place[] {
  return places.filter(isSpot)
}

/** Whether she may go there by herself: a place that she was taken away from is not one. */
export function allowed(places: readonly Place[], where: Where): boolean {
  return !places.some(place => blocked(place) && samePlace(place, where))
}

/** The kept place that `where` is, the nearest one. */
function find(places: readonly Place[], where: Where): number {
  let best = -1
  for (const [index, place] of places.entries()) {
    if (samePlace(place, where) && (best < 0 || Math.abs(place.x - where.x) < Math.abs(places[best]!.x - where.x)))
      best = index
  }
  return best
}

function keep(places: Place[]): Place[] {
  return places.length <= MAX_PLACES ? places : [...places].sort((a, b) => b.at - a.at).slice(0, MAX_PLACES)
}

function empty(where: Where, sit: boolean, at: number): Place {
  return { screen: where.screen, on: where.on, x: Math.round(where.x), sit, puts: 0, takes: 0, back: 0, times: [0, 0, 0], at }
}

/** You put her down here with your own hand. */
export function put(places: readonly Place[], where: Where, sit: boolean, time: DayTime, at: number): Place[] {
  const index = find(places, where)
  const before = index < 0 ? empty(where, sit, at) : places[index]!
  const times: Place['times'] = [...before.times]
  times[DAY_TIMES.indexOf(time) as 0 | 1 | 2] += 1
  const next: Place = {
    ...before,
    // The middle of all the times that she was put there, so one far drop does not move the place.
    x: Math.round((before.x * before.puts + where.x) / (before.puts + 1)),
    sit,
    puts: before.puts + 1,
    times,
    at,
  }
  if (blocked(before)) {
    next.back = before.back + 1
    if (next.back >= PUTS_TO_UNBLOCK) {
      next.takes = 0
      next.back = 0
    }
  }
  return keep(index < 0 ? [...places, next] : places.map((place, i) => i === index ? next : place))
}

/** You took her away from a place that she went to by herself. */
export function take(places: readonly Place[], where: Where, at: number): Place[] {
  const index = find(places, where)
  const before = index < 0 ? empty(where, false, at) : places[index]!
  const next: Place = { ...before, takes: Math.min(TAKES_TO_BLOCK, before.takes + 1), back: 0, at }
  return keep(index < 0 ? [...places, next] : places.map((place, i) => i === index ? next : place))
}
