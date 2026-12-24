/**
 * The light of the hour on her: a little warm in the evening, a little cool late at night. It is a color that
 * the whole model is multiplied by, so it costs nothing to draw, and it is so faint that nobody names it.
 * The hour is the local one of the page. It does not touch Live2D, so a test can run it.
 */

export interface Tint {
  r: number
  g: number
  b: number
}

export const DAY_TINT: Readonly<Tint> = Object.freeze({ r: 1, g: 1, b: 1 })
export const EVENING_TINT: Readonly<Tint> = Object.freeze({ r: 1, g: 0.962, b: 0.915 })
export const NIGHT_TINT: Readonly<Tint> = Object.freeze({ r: 0.93, g: 0.952, b: 1 })

/** The color at these hours of the day. Between two of them it goes over little by little. */
const HOURS: ReadonlyArray<readonly [hour: number, tint: Readonly<Tint>]> = Object.freeze([
  [0, NIGHT_TINT],
  [5, NIGHT_TINT],
  [7, DAY_TINT],
  [17, DAY_TINT],
  [18.5, EVENING_TINT],
  [22, EVENING_TINT],
  [23.5, NIGHT_TINT],
  [24, NIGHT_TINT],
])

/** The color at an hour of the day, from 0 to 24. */
export function tintAt(hour: number): Tint {
  const at = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 12
  const next = HOURS.findIndex(([end]) => end >= at)
  if (next <= 0)
    return { ...HOURS[0]![1] }
  const [from, before] = HOURS[next - 1]!
  const [to, after] = HOURS[next]!
  const u = (at - from) / (to - from)
  const mix = (a: number, b: number): number => a + (b - a) * u
  return { r: mix(before.r, after.r), g: mix(before.g, after.g), b: mix(before.b, after.b) }
}

export function hourOf(date: Date): number {
  return date.getHours() + date.getMinutes() / 60
}
