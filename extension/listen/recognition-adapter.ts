/** The recognizer of part 4 (`asr/recognizer.ts`) as the key and the name call ask for it. */
import type { Recognizer as Engines } from './asr/recognizer'
import type { Heard } from './asr/types'
import type { FinishOptions, Recognizer, Transcript } from './recognition'

export type EnginePorts = Pick<Engines, 'warm' | 'liveStart' | 'liveFinish' | 'liveCancel' | 'recognize'>

const transcript = (heard: Heard, engine: string): Transcript => ({ ...heard, engine })
const request = ({ dictation, peak }: FinishOptions) => ({ kind: dictation ? 'dictate' as const : 'cmd' as const, peak })

export function recognition(engines: EnginePorts): Recognizer {
  return {
    ensure: () => void engines.warm(),
    live(file, events, { call } = {}) {
      let pending = ''
      const handle = engines.liveStart(file, (final, rest) => {
        pending = rest
        events.text(final, rest)
      }, {
        call,
        onEndpoint: (final) => {
          pending = ''
          events.endpoint?.(final)
        },
        onFail: error => events.fail?.(error),
      })
      return {
        get state() {
          return handle.state === 'live' || handle.state === 'starting' ? handle.state : 'off'
        },
        get localWhisper() {
          return handle.label === '本机 whisper'
        },
        get final() {
          return handle.final
        },
        get pending() {
          return pending
        },
        get segments() {
          return handle.sentences
        },
        get lastSegmentSeconds() {
          return handle.sentenceSeconds
        },
        finish: (path, done, options = {}) =>
          engines.liveFinish(handle, path, (heard, engine) => done(transcript(heard, engine)), request(options)),
        cancel: () => engines.liveCancel(handle),
      }
    },
    recognize: (file, done, options = {}) =>
      engines.recognize(file, (heard, engine) => done(transcript(heard, engine)), request(options)),
  }
}
