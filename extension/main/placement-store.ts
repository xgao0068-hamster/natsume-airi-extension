import { finite, literal, maxValue, minValue, number, optional, pipe, safeParse, strictObject } from 'valibot'

/** What is kept between two runs: the size, and the left side of the window while she stands on the Dock. */
export interface Placement {
  scale: number
  dockX?: number
}

const placementSchema = strictObject({
  v: literal(1),
  scale: pipe(number(), finite(), minValue(0.1), maxValue(4)),
  dockX: optional(pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000))),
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
    return parsed.output.dockX === undefined
      ? { scale: parsed.output.scale }
      : { scale: parsed.output.scale, dockX: parsed.output.dockX }
  }
  catch {
    return undefined
  }
}

export function encodePlacement(placement: Placement): string {
  return `${JSON.stringify({ v: 1, ...placement })}\n`
}
