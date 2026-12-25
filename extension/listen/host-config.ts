/** The settings as the parts of listening read them. A value that is absent keeps the default of its part. */
import type { RecognitionConfig } from './asr/config'
import type { VoiceBankConfig } from './asr/voicebank'
import type { ListenConfig } from './config'
import type { TalkConfig } from './talk-config'
import type { WakeConfig, WakeSense } from './wake-config'

import { join } from 'node:path'

import { DEFAULT_RECOGNITION_CONFIG } from './asr/config'
import { VOICE_BANK_LIMITS } from './asr/voicebank'
import { DEFAULT_LISTEN_CONFIG } from './config'
import { DEFAULT_TALK_CONFIG } from './talk-config'
import { DEFAULT_WAKE_CONFIG, SENSE } from './wake-config'

export interface Configs {
  talk: TalkConfig
  wake: WakeConfig
  listen: ListenConfig
  recognition: RecognitionConfig
  bank: VoiceBankConfig
  reminders: { voiceAdd: boolean, eventMinutes: number, eventAlert: number }
}

export type ConfigValues = Readonly<Record<string, unknown>>

/** `cache`: `~/Library/Caches/zhimo-natsume`. */
export function listenConfigs(values: ConfigValues, cache: string): Configs {
  const num = (key: string, fallback: number): number => typeof values[key] === 'number' ? values[key] : fallback
  const bool = (key: string, fallback: boolean): boolean => typeof values[key] === 'boolean' ? values[key] : fallback
  const sense = values['listen.wakeSense']
  return {
    talk: {
      ...DEFAULT_TALK_CONFIG,
      hold: num('listen.hold', DEFAULT_TALK_CONFIG.hold),
      dictate: bool('listen.dictate', DEFAULT_TALK_CONFIG.dictate),
      liveTip: bool('listen.liveTip', DEFAULT_TALK_CONFIG.liveTip),
    },
    wake: {
      wake: bool('listen.wake', DEFAULT_WAKE_CONFIG.wake),
      wakeSense: typeof sense === 'string' && Object.hasOwn(SENSE, sense) ? sense as WakeSense : DEFAULT_WAKE_CONFIG.wakeSense,
      wakeFrames: num('listen.wakeFrames', DEFAULT_WAKE_CONFIG.wakeFrames),
      wakeCheck: bool('listen.wakeCheck', DEFAULT_WAKE_CONFIG.wakeCheck),
      wakeEnd: num('listen.wakeEnd', DEFAULT_WAKE_CONFIG.wakeEnd),
      wakeName: num('listen.wakeName', DEFAULT_WAKE_CONFIG.wakeName),
      wakeHear: num('listen.wakeHear', DEFAULT_WAKE_CONFIG.wakeHear),
      wakeDuck: num('listen.wakeDuck', DEFAULT_WAKE_CONFIG.wakeDuck),
      voiceprint: bool('listen.voiceprint', DEFAULT_WAKE_CONFIG.voiceprint),
      voiceprintMin: num('listen.voiceprintMin', DEFAULT_WAKE_CONFIG.voiceprintMin),
      aec: bool('listen.aec', DEFAULT_WAKE_CONFIG.aec),
    },
    listen: {
      ...DEFAULT_LISTEN_CONFIG,
      preview: num('listen.preview', DEFAULT_LISTEN_CONFIG.preview),
      useDeepseek: bool('listen.deepseek', DEFAULT_LISTEN_CONFIG.useDeepseek),
      shortcutFuzz: num('listen.shortcutFuzz', DEFAULT_LISTEN_CONFIG.shortcutFuzz),
      wakeFuzz: num('listen.wakeFuzz', DEFAULT_LISTEN_CONFIG.wakeFuzz),
    },
    recognition: {
      ...DEFAULT_RECOGNITION_CONFIG,
      asr: values['listen.asr'] === 'soniox' ? 'soniox' : 'whisper',
      live: bool('listen.live', DEFAULT_RECOGNITION_CONFIG.live),
      localEnd: num('listen.localEnd', DEFAULT_RECOGNITION_CONFIG.localEnd),
    },
    bank: {
      on: bool('listen.bank', true),
      dir: join(cache, 'asr', '语音库'),
      max: num('listen.bankMax', VOICE_BANK_LIMITS.max),
      maxMB: num('listen.bankMB', VOICE_BANK_LIMITS.maxMB),
    },
    reminders: {
      voiceAdd: bool('reminders.voiceAdd', true),
      eventMinutes: num('reminders.eventMinutes', 60),
      eventAlert: num('reminders.eventAlert', 10),
    },
  }
}
