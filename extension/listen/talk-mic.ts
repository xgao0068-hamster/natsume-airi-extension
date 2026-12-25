/**
 * The keeper of the microphone as the right ⌥ key asks for it (`talk-ports.ts`). A recording of the key is
 * a segment of `mic.ts`: it ends with `done` after `close`, and with `lost` when something else ended it.
 */
import type { Microphone, Segment, SegmentEnd } from './mic'
import type { Microphone as TalkMicrophone } from './talk-ports'

export function talkMicrophone(mic: Pick<Microphone, 'open' | 'close' | 'cancel'>): TalkMicrophone {
  const closing = new WeakMap<object, (peak: number | undefined) => void>()
  const cancelled = new WeakSet<object>()

  return {
    open(purpose, { pre, max }, events) {
      const opened = mic.open(purpose === 'dictation' ? 'dictation' : 'keys', {
        pre,
        max,
        name: 'key',
        onStart: segment => events.started(segment),
        onEnd: (segment: Segment, end: SegmentEnd) => {
          if (cancelled.has(segment))
            return
          const done = closing.get(segment)
          if (done)
            done(end.peak)
          else
            events.lost(segment, end.why)
        },
      })
      return opened.ok ? opened.segment : { error: opened.error }
    },
    close(recording, done) {
      closing.set(recording, done)
      mic.close(recording as Segment)
    },
    cancel(recording) {
      cancelled.add(recording)
      mic.cancel(recording as Segment)
    },
  }
}
