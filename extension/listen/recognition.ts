/**
 * What the right ⌥ key and the name call need from recognition and the voice bank (part 4).
 * `recognition-adapter.ts` puts the real recognizer behind it; the specs give fakes.
 */
export interface Transcript {
  text?: string
  /** The sentence put together from the pieces that were recognized while you spoke. */
  parts?: string
  /** `no_speech`, `local_unavailable`, `asr_error`, or another word of the engine. */
  error?: string
  engine: string
  peak?: number
  ms?: number
}

export interface LiveEvents {
  /** The words so far: the settled part and the part that may still change. */
  text: (final: string, pending: string) => void
  /** One sentence ended. */
  endpoint?: (final: string) => void
  fail?: (kind: string) => void
}

export interface FinishOptions {
  /** A dictation gets no hint with her name. */
  dictation?: boolean
  /** The loudest sample of the recording, from 0 to 1. */
  peak?: number
}

/** The words while you speak. */
export interface LiveSession {
  /** `off`: there is no engine that follows the recording. */
  readonly state: 'off' | 'starting' | 'live'
  /** A local Whisper: it often writes the name alone as something else. */
  readonly localWhisper: boolean
  readonly final: string
  readonly pending: string
  /** How many pieces it recognized, and how long the last one was. */
  readonly segments: number
  readonly lastSegmentSeconds?: number
  /** The words of the whole recording. `done` may come late or never. */
  finish: (file: string, done: (result: Transcript) => void, options?: FinishOptions) => void
  cancel: () => void
}

export interface Recognizer {
  /** The press of the key: an engine that is not loaded starts to load. */
  ensure: () => void
  /** Follows a file while it is written. `call`: the name call, which also needs the end of each sentence. */
  live: (file: string, events: LiveEvents, options?: { call?: boolean }) => LiveSession
  /** One recording without a live session. */
  recognize: (file: string, done: (result: Transcript) => void, options?: FinishOptions) => void
}

export interface VoiceBank {
  /** Moves a recording into the bank with its words, or deletes it. */
  take: (file: string, record: { mode: '按键' | '听写' | 'wake', text?: string, engine: string, error?: string }) => void
}
