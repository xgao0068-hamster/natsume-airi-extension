/**
 * Text the way the Lua code reads it. Lua counts the bytes of UTF-8 and its classes and `lower` know ASCII
 * only, so the ported limits and trims must do the same.
 */

/** `#text` of Lua. Every length limit on spoken text is in these bytes. */
export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

export function lowerAscii(text: string): string {
  return text.replace(/[A-Z]/g, letter => letter.toLowerCase())
}

export function isAscii(text: string): boolean {
  return byteLength(text) === text.length
}

/** `%s` of Lua. A full-width space is not one. */
export function trimSpace(text: string): string {
  return text.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '')
}

/** Lower case, without ASCII spaces and ASCII punctuation. */
export function squash(text: string): string {
  return lowerAscii(text).replace(/[ \t\n\v\f\r!-/:-@[-`{-~]/g, '')
}

const TAIL = ['。', '！', '？', '，', '、', '.', '!', '?', ',']
const HEAD = ['，', '。', '、', '！', '？', '：', '…', '～', ',', '.', '!', '?', ':', '~', ' ', '\t']

/** The punctuation at the end of a sentence, mark by mark. */
export function stripTail(text: string): string {
  let out = text
  for (;;) {
    const mark = TAIL.find(item => out.endsWith(item))
    if (mark === undefined)
      return out
    out = out.slice(0, -mark.length)
  }
}

/** Without spaces and punctuation at both ends (`wakeroute.lua`, `trimAll`). */
export function trimAll(text: string): string {
  let out = stripTail(trimSpace(text))
  for (;;) {
    const mark = HEAD.find(item => out.startsWith(item))
    if (mark === undefined)
      return out.replace(/[ \t\n\v\f\r]+$/, '')
    out = out.slice(mark.length)
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}
