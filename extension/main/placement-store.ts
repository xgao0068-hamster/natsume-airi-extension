import type { BaseIssue, BaseSchema, InferOutput } from 'valibot'
import { finite, literal, maxValue, minValue, number, optional, pipe, safeParse, strictObject } from 'valibot'
import { FOOT_GAP, frameIn, windowSizeFor } from '../shared/stage-frame'

/** The size, and her feet while she stood on the Dock. `footY` only tells which of two displays it was. */
export interface Placement {
  scale: number
  footX?: number
  footY?: number
}

const coordinate = pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000))
const scale = pipe(number(), finite(), minValue(0.1), maxValue(4))
const placementSchema = strictObject({ v: literal(1), scale, footX: optional(coordinate), footY: optional(coordinate) })
/** `placement.json` of an earlier version: the left edge and the vertical middle of the frame at its size. */
const oldSchema = strictObject({ v: literal(1), scale, dockX: optional(coordinate), dockY: optional(coordinate) })

const MAX_FILE_CHARS = 1024

/** A file that is missing, too large, or wrong says nothing: it never throws. */
async function read<T extends BaseSchema<unknown, unknown, BaseIssue<unknown>>>(
  schema: T, path: string, readText: (path: string) => Promise<string>,
): Promise<InferOutput<T> | undefined> {
  try {
    const text = await readText(path)
    if (text.length > MAX_FILE_CHARS)
      return undefined
    const parsed = safeParse(schema, JSON.parse(text))
    return parsed.success ? parsed.output : undefined
  }
  catch {
    return undefined
  }
}

/** Reads the kept place. */
export async function loadPlacement(path: string, readText: (path: string) => Promise<string>): Promise<Placement | undefined> {
  const kept = await read(placementSchema, path, readText)
  if (!kept)
    return undefined
  const { v: _v, ...placement } = kept
  return placement
}

/** Reads the place that an earlier version kept, as it is kept now. That file stays, for a step back to it. */
export async function loadOldPlacement(path: string, readText: (path: string) => Promise<string>): Promise<Placement | undefined> {
  const old = await read(oldSchema, path, readText)
  if (!old)
    return undefined
  const size = windowSizeFor(old.scale)
  return {
    scale: old.scale,
    ...(old.dockX === undefined ? {} : { footX: old.dockX + frameIn(size).width / 2 }),
    ...(old.dockY === undefined ? {} : { footY: old.dockY + size.height / 2 - FOOT_GAP }),
  }
}

export function encodePlacement(placement: Placement): string {
  return `${JSON.stringify({ v: 1, ...placement })}\n`
}
