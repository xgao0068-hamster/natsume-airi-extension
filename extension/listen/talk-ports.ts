/**
 * What the right ⌥ key needs from the microphone (part 3), recognition and the voice bank (part 4). The
 * microphone is the one of `mic.lua`: one recording at a time, which is closed or cancelled.
 */
export type Purpose = 'key' | 'dictation'

export interface Recording {
  readonly path: string
  /** The microphone writes it now. Before that, nothing that you say is in it. */
  readonly started: boolean
  readonly ended: boolean
}

export interface RecordingEvents {
  started: (recording: Recording) => void
  /** It ended without `close` or `cancel`: the recorder ended, or another recording took its place. */
  lost: (recording: Recording, why: string) => void
}

export interface Microphone {
  /** A recording that starts `pre` seconds before now, or why there is none. */
  open: (purpose: Purpose, options: { pre: number, max: number }, events: RecordingEvents) => Recording | { error: string }
  /** Ends it. `peak` is the loudest sample, from 0 to 1. */
  close: (recording: Recording, done: (peak: number | undefined) => void) => void
  cancel: (recording: Recording) => void
}

export interface Transcript {
  text?: string
  /** `no_speech`, `local_unavailable`, `asr_error`, or another word of the engine. */
  error?: string
  engine: string
  peak?: number
  ms?: number
}

/** The words while you speak. */
export interface LiveTranscription {
  cancel: () => void
}

export interface Recognizer {
  /** The press of the key: an engine that is not loaded starts to load. */
  ensure: () => void
  live: (path: string, words: (final: string, pending: string) => void) => LiveTranscription | undefined
  /** `done` may come late or never: the key does not wait for it. A dictation gets no hint with her name. */
  finish: (request: { path: string, live?: LiveTranscription, dictation: boolean, peak?: number }, done: (result: Transcript) => void) => void
}

export interface VoiceBank {
  /** Moves a recording into the bank, or deletes it. */
  take: (path: string, record: { mode: '按键' | '听写', text?: string, engine: string, error?: string }) => void
}
