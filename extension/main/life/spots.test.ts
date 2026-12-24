import type { Destination } from './roam'
import type { Place, Where } from './spots'

import { describe, expect, it } from 'vitest'

import { destinations, Pace, TRIP_GAP_MS, WORKING_AFTER_MS } from './roam'
import { encodeSpots, loadSpots } from './spot-store'
import { allowed, dayTime, MAX_PLACES, put, spots, take } from './spots'

const at = (x: number, on: Where['on'] = 'floor', screen = 0): Where => ({ screen, on, x })

/** You put her at the same place a number of times. */
function putTimes(places: Place[], where: Where, times: number, sit = false): Place[] {
  for (let i = 0; i < times; i++)
    places = put(places, where, sit, 'morning', i + 1)
  return places
}

describe('the places that you put her at', () => {
  it('is hers from the third time, and drops within 150 points are one place', () => {
    let places = putTimes([], at(400), 1)
    places = put(places, at(550), false, 'afternoon', 2)
    expect(spots(places)).toEqual([])
    places = put(places, at(420), true, 'evening', 3)
    expect(places).toHaveLength(1)
    expect(spots(places)).toMatchObject([{ puts: 3, sit: true, times: [1, 1, 1] }])
  })

  it('keeps the Dock edge, a top edge, and each display apart', () => {
    let places = putTimes([], at(400), 1)
    places = putTimes(places, at(400, 'window'), 1)
    places = putTimes(places, at(400, 'floor', 1), 1)
    places = putTimes(places, at(551), 1)
    expect(places).toHaveLength(4)
  })

  it('is left alone after you take her away twice, and is hers again after you put her there three times', () => {
    let places = putTimes([], at(400), 3)
    places = take(places, at(400), 10)
    expect(spots(places)).toHaveLength(1)
    places = take(places, at(380), 11)
    expect(spots(places)).toEqual([])
    expect(allowed(places, at(450))).toBe(false)
    places = putTimes(places, at(400), 2)
    expect(allowed(places, at(400))).toBe(false)
    places = putTimes(places, at(400), 1)
    expect(allowed(places, at(400))).toBe(true)
    expect(spots(places)).toHaveLength(1)
  })

  it('keeps at most 30 places, and the one touched longest ago goes first', () => {
    let places: Place[] = []
    for (let i = 0; i <= MAX_PLACES; i++)
      places = put(places, at(i * 200), false, 'morning', i + 1)
    expect(places).toHaveLength(MAX_PLACES)
    expect(places.some(place => place.x === 0)).toBe(false)
  })

  it('takes the night as a part of the evening', () => {
    expect([4, 5, 11, 12, 17, 18, 23].map(dayTime)).toEqual(['evening', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening'])
  })
})

describe('the file of the places', () => {
  const places = putTimes([], at(400, 'window'), 3, true)

  it('keeps numbers only, and reads what it wrote', async () => {
    const text = encodeSpots({ places, stayUntil: 5000 })
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['places', 'stayUntil', 'v'])
    expect(Object.keys(JSON.parse(text).places[0]).sort()).toEqual(['at', 'back', 'on', 'puts', 'screen', 'sit', 'takes', 'times', 'x'])
    expect(await loadSpots('places.json', async () => text)).toEqual({ places, stayUntil: 5000 })
  })

  it('counts as none when it is missing, broken, too large, or has something else in it', async () => {
    const good = JSON.parse(encodeSpots({ places }))
    const bad = [
      'not json',
      '',
      '[]',
      JSON.stringify({ ...good, v: 2 }),
      JSON.stringify({ ...good, places: [{ ...good.places[0], title: 'a window' }] }),
      JSON.stringify({ ...good, places: [{ ...good.places[0], x: 'left' }] }),
      JSON.stringify({ ...good, places: Array.from({ length: MAX_PLACES + 1 }, () => good.places[0]) }),
      `${JSON.stringify(good)}${' '.repeat(20_000)}`,
    ]
    for (const text of bad)
      expect(await loadSpots('places.json', async () => text)).toEqual({ places: [] })
    expect(await loadSpots('places.json', async () => Promise.reject(new Error('missing')))).toEqual({ places: [] })
  })
})

describe('how often she goes', () => {
  const busy = { seconds: 0, locked: false }
  const rested = { seconds: 90, locked: false }

  it('is twice an hour while you work, and at least 4 minutes apart', () => {
    const pace = new Pace()
    pace.observe(0, busy)
    expect(pace.may(0)).toBe(true)
    pace.went(0)
    expect(pace.may(TRIP_GAP_MS - 1)).toBe(false)
    expect(pace.may(TRIP_GAP_MS)).toBe(true)
    pace.went(TRIP_GAP_MS)
    expect(pace.may(30 * 60_000)).toBe(false)
    expect(pace.may(60 * 60_000)).toBe(true)
  })

  it('is six times an hour while you do not', () => {
    const pace = new Pace()
    let now = 0
    for (let trip = 0; trip < 6; trip++) {
      pace.observe(now, rested)
      expect(pace.may(now)).toBe(true)
      pace.went(now)
      now += TRIP_GAP_MS
    }
    pace.observe(now, rested)
    expect(pace.may(now)).toBe(false)
  })

  it('counts you as working again five minutes after the last rest', () => {
    const pace = new Pace()
    pace.observe(1000, rested)
    expect(pace.working(1000 + WORKING_AFTER_MS - 1)).toBe(false)
    expect(pace.working(1000 + WORKING_AFTER_MS)).toBe(true)
    pace.observe(2000 + WORKING_AFTER_MS, { seconds: 0, locked: true })
    expect(pace.working(2000 + WORKING_AFTER_MS)).toBe(false)
  })
})

describe('where she goes', () => {
  const here: Destination = { screen: 0, on: 'floor', x: 900, sit: false }
  let places = putTimes([], at(200), 3)
  places = putTimes(places, at(500, 'window'), 4, true)
  const go = (reason: Parameters<typeof destinations>[0], extra: Partial<Parameters<typeof destinations>[1]> = {}) =>
    destinations(reason, { places, here, time: 'morning', screens: 1, random: () => 0, ...extra })

  it('goes only to your places', () => {
    expect(go('bored').map(place => place.x)).toEqual([200, 500])
    expect(go('tired')).toEqual([{ screen: 0, on: 'window', x: 500, sit: true }])
    expect(go('away').map(place => place.x)).toEqual([200, 500])
    expect(go('rested').map(place => place.x)).toEqual([200])
  })

  it('leaves out a display that is not there now', () => {
    const second = putTimes([], at(200, 'floor', 1), 3)
    expect(destinations('tired', { places: second, here, time: 'morning', screens: 2, random: () => 0 })).toEqual([])
    expect(destinations('bored', { places: second, here, time: 'morning', screens: 2, random: () => 0 })).toHaveLength(1)
    expect(destinations('bored', { places: second, here, time: 'morning', screens: 1, random: () => 0 })).toEqual([])
  })

  it('goes to the Dock edge when she has no place, and stays when she is on it', () => {
    const none = { places: [] as Place[] }
    expect(go('bored', none)).toEqual([])
    expect(go('bored', { ...none, here: { ...here, on: 'window' } })).toEqual([{ screen: 0, on: 'floor', x: 900, sit: false }])
    expect(go('tired', none)).toEqual([])
  })

  it('goes to the place of this time of day, the one that you use most then', () => {
    let both = put(places, at(1300), false, 'evening', 20)
    both = put(put(both, at(1300), false, 'evening', 21), at(1300), false, 'evening', 22)
    expect(go('time', { places: both, time: 'evening' }).map(place => place.x)).toEqual([1300])
    expect(go('time', { places: both, time: 'morning' }).map(place => place.x)).toEqual([500, 200])
    expect(go('time', { places: both, time: 'afternoon' })).toEqual([])
  })

  it('gets out of the way to another place of hers, and else to the Dock edge, but not where she is left alone', () => {
    const on: Destination = { screen: 0, on: 'window', x: 500, sit: true }
    expect(go('yield', { here: on })[0]).toMatchObject({ x: 200, on: 'floor' })
    let none = take(take([], at(500), 1), at(500), 2)
    none = none.map(place => ({ ...place }))
    expect(go('yield', { places: none, here: on }).map(place => place.x)).toEqual([200, 800])
  })
})
