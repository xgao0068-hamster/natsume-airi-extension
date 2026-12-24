/** The messages between the main layer and the voice process. */
import type { InferOutput } from 'valibot'

import { boolean, integer, literal, maxLength, maxValue, minValue, number, optional, picklist, pipe, strictObject, string, variant } from 'valibot'

import { defineChannel } from '../shared/codec'
import { LIMITS } from '../shared/limits'

const version = literal(1)
const id = pipe(number(), integer(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER))
const text = pipe(string(), maxLength(LIMITS.textChars))
const duration = pipe(number(), integer(), minValue(0), maxValue(600_000))

/** The settings of the voice, as the settings panel of Hammerspoon has them. */
export const voiceConfigEntries = {
  engine: picklist(['fish', 'sovits']),
  vary: boolean(),
  timeoutS: pipe(number(), minValue(1), maxValue(60)),
  /** The folder of the natsume project, for the local voice. */
  sovitsRoot: optional(pipe(string(), maxLength(1024))),
}

export const voiceInboundSchema = variant('type', [
  /** With `waitMs`, a sound that is not there in that time is not played. It is made all the same, for the next time. */
  strictObject({ v: version, type: literal('voice.say'), id, text, japanese: optional(text), waitMs: optional(duration) }),
  strictObject({ v: version, type: literal('voice.stop') }),
  strictObject({ v: version, type: literal('voice.hold'), durationMs: duration }),
  strictObject({ v: version, type: literal('voice.configure'), ...voiceConfigEntries }),
])
export type VoiceInbound = InferOutput<typeof voiceInboundSchema>

export const voiceOutboundSchema = variant('type', [
  strictObject({ v: version, type: literal('voice.heartbeat') }),
  strictObject({ v: version, type: literal('voice.started'), id, durationMs: duration }),
  strictObject({ v: version, type: literal('voice.ended'), id }),
  strictObject({ v: version, type: literal('voice.silent'), id }),
])
export type VoiceOutbound = InferOutput<typeof voiceOutboundSchema>

export const voiceInboundChannel = defineChannel('voice-inbound', voiceInboundSchema, LIMITS.messageBytes)
export const voiceOutboundChannel = defineChannel('voice-outbound', voiceOutboundSchema, LIMITS.messageBytes)
