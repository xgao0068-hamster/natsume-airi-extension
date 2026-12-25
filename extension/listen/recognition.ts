/**
 * What the name call needs from recognition and the voice bank (part 4). Nothing here does the work: the
 * tests give fakes until part 4 is there.
 */
export interface Recognized {
  text?: string
  /** The sentence put together from the pieces that were recognized while you spoke. */
  parts?: string
  ms?: number
  /** `no_speech`, or why it failed. */
  error?: string
  engine: string
}

export interface LiveEvents {
  /** The words so far: the settled part and the part that may still change. */
  text: (final: string, pending: string) => void
  /** One sentence ended. */
  endpoint: (final: string) => void
  fail: (kind: string) => void
}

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
  /** One pass over the whole recording. */
  finish: (file: string, done: (result: Recognized) => void, peak?: number) => void
  cancel: () => void
}

export interface Recognizer {
  /** Follows a file while it is written. */
  live: (file: string, events: LiveEvents) => LiveSession
}

export interface VoiceBank {
  /** Moves a recording to the bank with its words, or deletes it. */
  keep: (file: string, info: { mode: 'wake', text?: string, engine: string, error?: string }) => void
}
