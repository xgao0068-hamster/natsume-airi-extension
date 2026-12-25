/**
 * What the right ⌥ key needs from the microphone (part 3): the one of `mic.lua`, with one recording at a time,
 * which is closed or cancelled. Recognition and the voice bank are in `recognition.ts`.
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
