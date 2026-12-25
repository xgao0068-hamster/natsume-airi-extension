/** What recognition gives, and what every engine looks like. */

/** The result of one recording, with the fields of the Lua tables. */
export interface Heard {
  text?: string
  /** `no_speech`, `made_up`, `bad_audio`, `local_unavailable`, `model_missing`, `asr_error`, `soniox`, `net`, `timeout`, `local_only`. */
  error?: string
  detail?: string
  ms?: number
  /** The loudest sample, from 0 to 1. */
  peak?: number
  /** The pieces of a live recognition before the last pass over the whole recording. */
  parts?: string
}

export type EngineId = 'whisper' | 'sensevoice'

export interface RecognizeOptions {
  /** Words that Whisper gets before the audio. */
  hint?: string
  /** Whisper may try once more without the hint when the text is made up. For commands only. */
  retry?: boolean
}

/** A local engine that recognizes one whole recording. It does not matter what program is behind it. */
export interface Engine {
  readonly id: EngineId
  /** What it holds when it is loaded, for the budget. */
  readonly mib: number
  readonly loaded: boolean
  /** Nothing when it can work. Otherwise why not, for the user. */
  missing: () => Promise<string | undefined>
  /** Starts to load. It resolves when the model is loaded. */
  warm: () => Promise<void>
  recognize: (path: string, options?: RecognizeOptions) => Promise<Heard>
  /** Ends its process. The next use loads it again. */
  unload: () => void
}
