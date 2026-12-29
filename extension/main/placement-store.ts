import { finite, literal, maxValue, minValue, number, optional, pipe, safeParse, strictObject } from 'valibot'

/** The size and the frame's left edge and vertical center while she stands on the Dock. */
export interface Placement {
  scale: number
  dockX?: number
  dockY?: number
}

const coordinate = pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000))
const placementSchema = strictObject({
  v: literal(1),
  scale: pipe(number(), finite(), minValue(0.1), maxValue(4)),
  dockX: optional(coordinate),
  dockY: optional(coordinate),
})

const MAX_FILE_CHARS = 1024

/** Reads the kept place. A file that is missing, too large, or wrong is no place: it never throws. */
export async function loadPlacement(path: string, readText: (path: string) => Promise<string>): Promise<Placement | undefined> {
  try {
    const text = await readText(path)
    if (text.length > MAX_FILE_CHARS)
      return undefined
    const parsed = safeParse(placementSchema, JSON.parse(text))
    if (!parsed.success)
      return undefined
    const { scale, dockX, dockY } = parsed.output
    return dockX === undefined ? { scale } : { scale, dockX, dockY }
  }
  catch {
    return undefined
  }
}

export function encodePlacement(placement: Placement): string {
  return `${JSON.stringify({ v: 1, ...placement })}\n`
}
