/** The settings of recognition (`L.config` of `listen.lua`), and the numbers of the engine pool. */

export interface RecognitionConfig {
  /** `whisper`: this machine only. `soniox`: online first, then this machine. */
  asr: 'whisper' | 'soniox'
  /** Words appear while you speak. */
  live: boolean
  /** How long a pause ends a sentence for the local live recognition, in seconds. */
  localEnd: number
  /** The language of SenseVoice. A change needs a new process. */
  svLang: string
  soniox: { url: string, model: string, timeout: number, final: number }
}

export const DEFAULT_RECOGNITION_CONFIG: Readonly<RecognitionConfig> = {
  asr: 'whisper',
  live: true,
  localEnd: 0.6,
  svLang: 'zh',
  soniox: { url: 'wss://stt-rt.soniox.com/transcribe-websocket', model: 'stt-rt-v5', timeout: 8, final: 4 },
}

/** An engine that is not used for this long is unloaded. */
export const ENGINE_IDLE_SECONDS = 300

/** What the engines may hold together, in MiB. Over it, the least recently used one is unloaded. */
export const ENGINE_BUDGET_MIB = 1536

/**
 * What each engine holds when it is loaded, in MiB, rounded up from `docs/speech-helpers.md`: SenseVoice with
 * `MallocSpaceEfficient=1`, and Whisper with Metal.
 */
export const ENGINE_MIB = { sensevoice: 90, whisper: 800 }
