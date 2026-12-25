/** The messages between the main layer and the listen process. */
import type { InferOutput } from 'valibot'

import { boolean, integer, literal, maxLength, maxValue, minValue, number, optional, pipe, record, strictObject, string, union, unknown, variant } from 'valibot'

import { defineChannel } from '../shared/codec'
import { LIMITS } from '../shared/limits'

const version = literal(1)
const short = pipe(string(), maxLength(LIMITS.nameChars))
const path = pipe(string(), maxLength(1024))
const duration = pipe(number(), integer(), minValue(0), maxValue(600_000))

/** The files of the vocabulary, as Hammerspoon names them. */
export const listenFilesSchema = strictObject({ vocabulary: path, private: optional(path) })
export type ListenFiles = InferOutput<typeof listenFilesSchema>

export const listenInboundSchema = variant('type', [
  /** The `listen.*` and `reminders.*` settings that the process reads, with their defaults filled in. */
  strictObject({ v: version, type: literal('listen.configure'), values: record(short, union([boolean(), number(), pipe(string(), maxLength(1024))])), files: optional(listenFilesSchema) }),
  /** What only the main layer knows. */
  strictObject({ v: version, type: literal('listen.facts'), meeting: boolean(), locked: boolean(), reduceMotion: boolean() }),
  /** How long the line that she starts to say now sounds. 0: she stopped. */
  strictObject({ v: version, type: literal('listen.speaking'), ms: duration }),
  /** The Mac woke up: the audio devices may be others. */
  strictObject({ v: version, type: literal('listen.woke') }),
  /**
   * Whether the extension has `listen` now: without it, no key and no microphone is used. It comes at each
   * change and then each second. A process that hears none for a while lets go of both.
   */
  strictObject({ v: version, type: literal('listen.active'), on: boolean() }),
  /** A message of the voice page of the settings window. */
  strictObject({ v: version, type: literal('listen.page'), message: record(short, unknown()) }),
])
export type ListenInbound = InferOutput<typeof listenInboundSchema>

export const listenOutboundSchema = variant('type', [
  strictObject({ v: version, type: literal('listen.heartbeat') }),
  /** Whether it can do all of `listen` now, and what the voice page shows. */
  strictObject({ v: version, type: literal('listen.state'), ready: boolean(), why: optional(short), page: record(short, unknown()) }),
  /** `busy`: you are recorded now. `mic`: the recorder holds the microphone. */
  strictObject({ v: version, type: literal('listen.busy'), busy: boolean(), mic: boolean(), phase: short }),
  strictObject({ v: version, type: literal('listen.turn'), name: short, ear: optional(boolean()) }),
  strictObject({ v: version, type: literal('listen.react'), kind: short, text: optional(pipe(string(), maxLength(LIMITS.textChars))), feedback: optional(short) }),
  /** A command of hers. */
  strictObject({ v: version, type: literal('listen.command'), command: short }),
  strictObject({ v: version, type: literal('listen.reload') }),
  /** An event was added, or the calendar refused: the watch process looks at the calendar again. */
  strictObject({ v: version, type: literal('listen.calendar') }),
  /** Stop what she says, or keep her quiet for this long. */
  strictObject({ v: version, type: literal('listen.quiet'), holdMs: optional(duration) }),
  /** For the log. No words, no names of devices or applications. */
  strictObject({ v: version, type: literal('listen.log'), event: short, fields: optional(record(short, union([boolean(), number(), short]))) }),
])
export type ListenOutbound = InferOutput<typeof listenOutboundSchema>

export const listenInboundChannel = defineChannel('listen-inbound', listenInboundSchema, LIMITS.messageBytes)
export const listenOutboundChannel = defineChannel('listen-outbound', listenOutboundSchema, LIMITS.messageBytes)
