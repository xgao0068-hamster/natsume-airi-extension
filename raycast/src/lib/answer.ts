/**
 * Reads the text of an assistant message of the official channel.
 *
 * The message of the official app is an object with `content`. The content is a string or a
 * list of parts, and only the parts of type `text` are read. The text is not cut here: a long
 * answer is shown whole. When the model wrote a mark wrong and `content` has nothing to show, the reply
 * is read from `categorization.speech` (see `reply-marks.ts`).
 */

import { recoveredSpeech, stripControlMarks } from '../../../extension/shared/reply-marks'

export { stripControlMarks }

const MAX_ANSWER_CHARS = 1_000_000

/** The assistant message of the data of an answer event. */
function assistantMessage(data: unknown): object | undefined {
  if (typeof data !== 'object' || data === null || !('message' in data))
    return undefined
  const message = data.message
  if (typeof message !== 'object' || message === null)
    return undefined
  if ('role' in message && typeof message.role === 'string' && message.role !== 'assistant')
    return undefined
  return message
}

/** Whether the event carries an assistant message, with text or without. */
export function hasAssistantMessage(data: unknown): boolean {
  return assistantMessage(data) !== undefined
}

export function answerText(data: unknown): string | undefined {
  const message = assistantMessage(data)
  if (!message || !('content' in message))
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
  const cut = (value: string): string => value.length > MAX_ANSWER_CHARS ? value.slice(0, MAX_ANSWER_CHARS) : value
  const clean = recoveredSpeech(cut(text), message) ?? stripControlMarks(cut(text))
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
