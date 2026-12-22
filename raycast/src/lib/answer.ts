/**
 * Reads the text of an assistant message of the official channel.
 *
 * The message of the official app is an object with `content`. The content is a string or a
 * list of parts, and only the parts of type `text` are read. The text is not cut here: a long
 * answer is shown whole.
 */

const MAX_ANSWER_CHARS = 1_000_000

/** The marks of the form `<|...|>` are for the stage (for example an action hint). They are not for the reader. */
export function stripControlMarks(text: string): string {
  return text.replace(/<\|[\s\S]*?\|>/g, '').trim()
}

export function answerText(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null || !('message' in data))
    return undefined
  const message = data.message
  if (typeof message !== 'object' || message === null)
    return undefined
  if ('role' in message && typeof message.role === 'string' && message.role !== 'assistant')
    return undefined
  if (!('content' in message))
    return undefined
  const content = message.content
  let text = ''
  if (typeof content === 'string') {
    text = content
  }
  else if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'object' && part !== null && 'type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string')
        text += part.text
      if (text.length > MAX_ANSWER_CHARS)
        break
    }
  }
  const clean = stripControlMarks(text.length > MAX_ANSWER_CHARS ? text.slice(0, MAX_ANSWER_CHARS) : text)
  return clean.length > 0 ? clean : undefined
}

/**
 * The text of the input that the stage says it answered, when the event carries it.
 *
 * The stage puts the input of the turn in `gen-ai:chat.input` and spreads the fields of the input over
 * the data of the event. The first place is read first, and the second is the net.
 */
export function echoedQuestion(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null)
    return undefined
  if ('gen-ai:chat' in data) {
    const chat = data['gen-ai:chat']
    if (typeof chat === 'object' && chat !== null && 'input' in chat) {
      const input = chat.input
      if (typeof input === 'object' && input !== null && 'data' in input) {
        const inner = input.data
        if (typeof inner === 'object' && inner !== null && 'text' in inner && typeof inner.text === 'string')
          return inner.text
      }
    }
  }
  if ('text' in data && typeof data.text === 'string')
    return data.text
  return undefined
}
