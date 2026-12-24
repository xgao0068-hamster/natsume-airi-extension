/** The file of the places: screen numbers, positions, counts, and times. A wrong file is no file. */

import type { Place } from './spots'

import { array, boolean, finite, integer, literal, maxLength, maxValue, minValue, number, optional, picklist, pipe, safeParse, strictObject, tuple } from 'valibot'

import { MAX_PLACES } from './spots'

export interface SpotFile {
  places: Place[]
  /** She stays where she is until this time of day, in milliseconds. */
  stayUntil?: number
}

const count = pipe(number(), integer(), minValue(0), maxValue(1_000_000))
const time = pipe(number(), finite(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER))

const placeSchema = strictObject({
  screen: pipe(number(), integer(), minValue(0), maxValue(64)),
  on: picklist(['floor', 'window']),
  x: pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000)),
  sit: boolean(),
  puts: count,
  takes: count,
  back: count,
  times: tuple([count, count, count]),
  at: time,
})

const fileSchema = strictObject({
  v: literal(1),
  places: pipe(array(placeSchema), maxLength(MAX_PLACES)),
  stayUntil: optional(time),
})

/** Far more than 30 places take. */
const MAX_FILE_CHARS = 16 * 1024

/** A file that is missing, too large, or wrong has no places: it never throws. */
export async function loadSpots(path: string, readText: (path: string) => Promise<string>): Promise<SpotFile> {
  try {
    const text = await readText(path)
    if (text.length > MAX_FILE_CHARS)
      return { places: [] }
    const parsed = safeParse(fileSchema, JSON.parse(text))
    if (!parsed.success)
      return { places: [] }
    const { places, stayUntil } = parsed.output
    return stayUntil === undefined ? { places } : { places, stayUntil }
  }
  catch {
    return { places: [] }
  }
}

export function encodeSpots(file: SpotFile): string {
  return `${JSON.stringify({ v: 1, ...file })}\n`
}
