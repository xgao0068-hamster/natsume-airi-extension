import type { BaseIssue, GenericSchema } from 'valibot'

import { check, array, pipe, safeParse, unknown } from 'valibot'

export type ParseFailureReason = 'too-large' | 'bad-json' | 'invalid'

/**
 * The result of reading or writing one message.
 *
 * A failure carries a short reason and a detail with the field path and the rule
 * that failed. The detail never has the value of a field, so a log line with it
 * cannot leak the text of a chat.
 */
export type CodecResult<T>
  = | { ok: true, value: T }
    | { ok: false, reason: ParseFailureReason, detail: string }

export interface Channel<T> {
  readonly name: string
  readonly maxBytes: number
  /** Reads one message. The input is a JSON string or an already parsed value. */
  parse: (input: unknown) => CodecResult<T>
  /** Checks one outgoing message and returns its JSON text. */
  encode: (message: unknown) => CodecResult<string>
}

const textEncoder = new TextEncoder()

/** Returns the UTF-8 size of a string without allocating for a string that is surely too long. */
function utf8Size(text: string, limit: number): number {
  // Each UTF-16 code unit takes at least one byte in UTF-8.
  if (text.length > limit)
    return text.length
  return textEncoder.encode(text).byteLength
}

function describe(issues: [BaseIssue<unknown>, ...BaseIssue<unknown>[]]): string {
  const issue = issues[0]
  const path = issue.path?.map(item => String(item.key)).join('.') || '<root>'
  return `${path}: ${issue.type}`
}

/**
 * An array schema that rejects a too long array before it checks any item.
 *
 * The plain `array` schema checks every item first and the length after that.
 */
export function boundedArray<TItem extends GenericSchema>(item: TItem, maxItems: number) {
  return pipe(
    unknown(),
    check(value => !Array.isArray(value) || value.length <= maxItems, 'Too many items.'),
    array(item),
  )
}

/**
 * Defines one message channel with a schema and a size limit.
 *
 * Use it for every boundary between two layers. Do not read a message with
 * `JSON.parse` and a cast.
 */
export function defineChannel<T>(name: string, schema: GenericSchema<unknown, T>, maxBytes: number): Channel<T> {
  function validate(value: unknown): CodecResult<T> {
    const result = safeParse(schema, value)
    if (!result.success)
      return { ok: false, reason: 'invalid', detail: describe(result.issues) }
    return { ok: true, value: result.output }
  }

  return {
    name,
    maxBytes,
    parse(input) {
      if (typeof input === 'string') {
        if (utf8Size(input, maxBytes) > maxBytes)
          return { ok: false, reason: 'too-large', detail: `<root>: more than ${maxBytes} bytes` }
        let value: unknown
        try {
          value = JSON.parse(input)
        }
        catch {
          return { ok: false, reason: 'bad-json', detail: '<root>: not JSON' }
        }
        return validate(value)
      }

      const checked = validate(input)
      if (!checked.ok)
        return checked
      // The schema bounds every array and string, so this stringify is cheap.
      if (utf8Size(JSON.stringify(checked.value), maxBytes) > maxBytes)
        return { ok: false, reason: 'too-large', detail: `<root>: more than ${maxBytes} bytes` }
      return checked
    },
    encode(message) {
      const checked = validate(message)
      if (!checked.ok)
        return checked
      const text = JSON.stringify(checked.value)
      if (utf8Size(text, maxBytes) > maxBytes)
        return { ok: false, reason: 'too-large', detail: `<root>: more than ${maxBytes} bytes` }
      return { ok: true, value: text }
    },
  }
}
