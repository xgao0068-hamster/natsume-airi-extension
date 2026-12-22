import { errorCode } from './ports'

export type BodyOwnerReason = 'extension' | 'hammerspoon' | 'missing' | 'unreadable' | 'unknown-value'

export interface BodyOwnerDecision {
  /** True only when the file says `extension`. */
  openWindow: boolean
  reason: BodyOwnerReason
}

/** The file holds one word. A longer file is not a valid value, and the reader does not look at it. */
const MAX_OWNER_CHARS = 64

/**
 * Reads the "who is the body" switch: a small file with one word, `hammerspoon` or `extension`.
 *
 * The extension opens its window only for `extension`. A missing file means
 * `hammerspoon`, which is the default. A file that cannot be read, or has any other
 * value, also means no window: a second Natsume on the desktop is worse than none.
 */
export async function resolveBodyOwner(path: string, readText: (path: string) => Promise<string>): Promise<BodyOwnerDecision> {
  let text: string
  try {
    text = await readText(path)
  }
  catch (error) {
    if (errorCode(error) === 'ENOENT')
      return { openWindow: false, reason: 'missing' }
    return { openWindow: false, reason: 'unreadable' }
  }
  const word = text.length > MAX_OWNER_CHARS ? '' : text.trim()
  if (word === 'extension')
    return { openWindow: true, reason: 'extension' }
  if (word === 'hammerspoon')
    return { openWindow: false, reason: 'hammerspoon' }
  return { openWindow: false, reason: 'unknown-value' }
}
