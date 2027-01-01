/**
 * Reads the reply of an assistant message when the model wrote a control mark wrong.
 *
 * A mark has the form `<|NAME ...|>`. When the model leaves out a part of the closing `|>` of a mark with a
 * JSON payload, the official app (v0.16.2) waits for it and drops all text after the mark. The raw reply is
 * still in `categorization.speech`. A mark with a JSON payload is therefore read by its brackets, and `|>`,
 * `>`, `|`, and nothing all close it.
 *
 * The speech stands in only when `content` has nothing to show. A wrong mark in the middle of a reply leaves
 * the text before it in `content`, and that text is what is shown.
 *
 * AIRI v0.17.3 closes such a mark itself: `content` has the reply again, and it is read as it is. When only a `>`
 * closed the mark, that version leaves the `>` at the start of `content`.
 *
 * This file is shared by the extension and the Raycast extension, so it imports nothing.
 * Only `content` and `categorization.speech` are read. The reasoning of the model is never read.
 */

/** The start of a mark that carries JSON, up to the first bracket of the payload. */
const PAYLOAD_HEAD = /<\|[A-Z]+[ \t:]*(?=[{[])/y
/** Fenced and inline code. A reply may show a mark there. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g
/** A reasoning tag in the text, also one that was never closed. */
const REASONING_TAG = /<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi

/** The index after the JSON object or list that starts at `start`, or -1 when it does not close. */
function payloadEnd(text: string, start: number): number {
  let depth = 0
  let inString = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (char === '\\')
        index++
      else if (char === '"')
        inString = false
    }
    else if (char === '"') {
      inString = true
    }
    else if (char === '{' || char === '[') {
      depth++
    }
    else if ((char === '}' || char === ']') && --depth === 0) {
      return index + 1
    }
  }
  return -1
}

/** The index after the mark that starts at `at`, or -1 when the text there stays. */
function markEnd(text: string, at: number, inCode: (index: number) => boolean): number {
  PAYLOAD_HEAD.lastIndex = at
  if (PAYLOAD_HEAD.test(text)) {
    const end = payloadEnd(text, PAYLOAD_HEAD.lastIndex)
    if (end < 0)
      return -1
    let next = end
    while (/\s/.test(text[next] ?? ''))
      next++
    if (text.startsWith('|>', next))
      return next + 2
    if (inCode(at))
      return -1
    // A lone `>` or `|` belongs to the mark only right after the payload. On a new line it is a quote or a table.
    return text[end] === '>' || text[end] === '|' ? end + 1 : end
  }
  const close = text.indexOf('|>', at + 2)
  if (close < 0 || text.slice(at + 2, close).includes('<|'))
    return -1
  return close + 2
}

/** The marks of the form `<|...|>` are for the stage (for example an action hint). They are not for the reader. */
export function stripControlMarks(text: string): string {
  const ranges = Array.from(text.matchAll(CODE), match => [match.index, match.index + match[0].length] as const)
  const inCode = (index: number): boolean => ranges.some(([from, to]) => index >= from && index < to)
  let out = ''
  let kept = 0
  let at = text.indexOf('<|')
  while (at >= 0) {
    const end = markEnd(text, at, inCode)
    if (end >= 0) {
      out += text.slice(kept, at)
      kept = end
    }
    at = text.indexOf('<|', end >= 0 ? end : at + 2)
  }
  return (out + text.slice(kept)).trim()
}

/**
 * The reply from `categorization.speech`, when it has to stand in for `content`. It returns nothing when
 * `content` is to be read as usual.
 *
 * @param content - The text of the text parts of the message.
 * @param message - The assistant message of the official channel.
 */
export function recoveredSpeech(content: string, message: object): string | undefined {
  const categorization = 'categorization' in message ? message.categorization : undefined
  if (typeof categorization !== 'object' || categorization === null || !('speech' in categorization) || typeof categorization.speech !== 'string')
    return undefined
  const speech = stripControlMarks(categorization.speech.replace(REASONING_TAG, ''))
  if (speech === '')
    return undefined
  const shown = stripControlMarks(content)
  // An app that closes the mark itself can leave the lone `>` at the start of `content`.
  if (shown === '' || (shown.startsWith('>') && shown.slice(1).trim() === speech))
    return speech
  return undefined
}
