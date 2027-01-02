import type { Rect } from './ports'
import { array, finite, literal, maxLength, maxValue, minValue, number, optional, pipe, safeParse, strictObject, string } from 'valibot'

/** A display with a key that stays the same when it is unplugged and plugged in again, as far as the system tells. */
export interface ScreenSpot {
  key: string
  /** The whole display in screen points. */
  bounds: Rect
}

/** What the system says of a display. */
export interface DisplayFacts {
  id: number
  label?: string
  internal?: boolean
  bounds: Rect
}

const MAX_KEY_CHARS = 128
const MAX_SCREENS = 16
const MAX_FILE_CHARS = 8192

/**
 * The built-in display is one key. Another display goes by the name of its model, which stays after a replug,
 * a restart, or a change of its resolution. Two of the same model, or one without a name, go by their number.
 */
export function screenSpots(displays: readonly DisplayFacts[]): ScreenSpot[] {
  return displays.map(({ id, label, internal, bounds }) => {
    const name = (label ?? '').slice(0, 100)
    const alone = displays.filter(other => !other.internal && (other.label ?? '').slice(0, 100) === name).length === 1
    const key = internal ? 'internal' : name && alone ? `name:${name}` : `id:${id}`
    return { key, bounds }
  })
}

/**
 * The key of the display that has the feet of the window: its bottom middle. A new size around the feet does not
 * move that point, so a change of the size never takes her to another display.
 */
export function screenAt(screens: readonly ScreenSpot[], window: Rect): string | undefined {
  const x = window.x + window.width / 2
  const y = window.y + window.height - 1
  return screens.find(({ bounds }) => x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height)?.key
}

const key = pipe(string(), maxLength(MAX_KEY_CHARS))
const fileSchema = strictObject({
  v: literal(1),
  /** The display that she was on last. */
  current: optional(key),
  screens: pipe(array(strictObject({ screen: key, scale: pipe(number(), finite(), minValue(0.1), maxValue(4)) })), maxLength(MAX_SCREENS)),
})

/**
 * The size of each display. It is a file of its own beside `placement.json`, whose format an older version must
 * still read. `placement.json` keeps the size of the display that she is on.
 */
export class ScreenSizes {
  private readonly sizes = new Map<string, number>()
  /** The display that the size of now belongs to. It is not known before she was seen on one. */
  private here: string | undefined
  private last: string | undefined
  private written: string | undefined

  get screen(): string | undefined {
    return this.here
  }

  /** A file that is missing, too large, or wrong says nothing: it never throws. */
  async load(read: () => Promise<string>): Promise<void> {
    try {
      const text = await read()
      if (text.length > MAX_FILE_CHARS)
        return
      const parsed = safeParse(fileSchema, JSON.parse(text))
      if (!parsed.success)
        return
      for (const { screen, scale } of parsed.output.screens)
        this.sizes.set(screen, scale)
      this.last = parsed.output.current
      this.written = this.encode()
    }
    catch {
      // No file yet.
    }
  }

  /**
   * She is on a display with the size `scale`. The answer is the size to take, when that display has one of its
   * own. A display that was never seen keeps the size of now.
   */
  arrive(screen: string, scale: number): number | undefined {
    if (screen === this.here)
      return undefined
    // At the start on the same display as last time, the size of `placement.json` is the newer one: an older
    // version that ran in between wrote only there.
    const restarted = this.here === undefined && (this.last === undefined || this.last === screen)
    const kept = restarted ? undefined : this.sizes.get(screen)
    this.record(screen, kept ?? scale)
    return kept === undefined || kept === scale ? undefined : kept
  }

  /** The size was chosen on this display. */
  record(screen: string, scale: number): void {
    this.here = screen.slice(0, MAX_KEY_CHARS)
    this.last = this.here
    // The newest one is last, so the one not seen for the longest goes when there are too many.
    this.sizes.delete(this.here)
    this.sizes.set(this.here, scale)
    for (const old of this.sizes.keys()) {
      if (this.sizes.size <= MAX_SCREENS)
        break
      this.sizes.delete(old)
    }
  }

  /** The text to write, or `undefined` when the file says it already. */
  take(): string | undefined {
    const text = this.encode()
    if (this.last === undefined || text === this.written)
      return undefined
    this.written = text
    return text
  }

  /** The last write failed. */
  failed(): void {
    this.written = undefined
  }

  private encode(): string {
    return `${JSON.stringify({ v: 1, current: this.last, screens: [...this.sizes].map(([screen, scale]) => ({ screen, scale })) })}\n`
  }
}
