/**
 * The supervisor of the voice process. It is apart from the supervisor of the body on purpose: after three
 * failures in a row only the sound is off, and she stays.
 */
import type { VoiceInbound, VoiceOutbound } from '../voice/messages'
import type { ProcessHandle, ProcessSupervisorOptions, SpawnProcess } from './process-child'

import { voiceOutboundChannel } from '../voice/messages'
import { ProcessSupervisor } from './process-child'

export type VoiceHandle = ProcessHandle<VoiceInbound>
export type SpawnVoice = SpawnProcess<VoiceInbound>

/** A message about a line, not the heartbeat. */
export type VoiceEventMessage = Exclude<VoiceOutbound, { type: 'voice.heartbeat' }>

export type VoiceSupervisorOptions = ProcessSupervisorOptions<VoiceInbound, VoiceEventMessage>

export class VoiceSupervisor extends ProcessSupervisor<VoiceInbound, VoiceOutbound, VoiceEventMessage> {
  constructor(options: VoiceSupervisorOptions) {
    super('voice', voiceOutboundChannel, 'voice.heartbeat', options)
  }
}
