import { clamp } from './geometry'

/** The shortest time that a bubble stays, in milliseconds. A short line stays for this long. */
export const BUBBLE_MIN_HOLD_MS = 2500
/** The longest time that a bubble stays. The message channel does not allow more. */
export const BUBBLE_MAX_HOLD_MS = 60_000

const holdBaseMs = 1500
const holdPerCharMs = 130
const scrollLeadMs = 1200
const scrollTailMs = 800

/**
 * How long a bubble stays when the message gives no time: 2.5 seconds for a short line, and more
 * for a long text, so that it can be read.
 */
export function bubbleHoldMs(text: string): number {
  const chars = Array.from(text).length
  return clamp(holdBaseMs + holdPerCharMs * chars, BUBBLE_MIN_HOLD_MS, BUBBLE_MAX_HOLD_MS)
}

/**
 * How far the text of a long bubble has moved up, in pixels, after some time.
 *
 * The text waits for a moment, moves up at an even speed, and rests at its end, so the reader sees
 * the whole text within the time that the bubble stays.
 * With reduced motion the text jumps one page at a time and nothing slides.
 *
 * @param elapsedMs - The time since the bubble was shown.
 * @param holdMs - The time that the bubble stays.
 * @param contentHeight - The height of the whole text.
 * @param viewHeight - The height of the room for the text.
 */
export function scrollOffsetAt(
  elapsedMs: number,
  holdMs: number,
  contentHeight: number,
  viewHeight: number,
  reducedMotion: boolean,
): number {
  const overflow = contentHeight - viewHeight
  if (!(overflow > 0) || !(viewHeight > 0) || !(holdMs > 0))
    return 0

  const time = clamp(elapsedMs, 0, holdMs)
  if (reducedMotion) {
    const pages = Math.ceil(contentHeight / viewHeight)
    const page = Math.min(pages - 1, Math.floor((time / holdMs) * pages))
    return Math.min(page * viewHeight, overflow)
  }

  const lead = Math.min(scrollLeadMs, holdMs * 0.2)
  const tail = Math.min(scrollTailMs, holdMs * 0.1)
  const span = Math.max(1, holdMs - lead - tail)
  return overflow * clamp((time - lead) / span, 0, 1)
}
