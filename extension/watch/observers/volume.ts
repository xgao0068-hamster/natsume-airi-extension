/**
 * A small gesture when you change the volume. The port of `watch/volume.lua`: presses in a row count once,
 * one second after the last one, by the direction and by the volume you stopped at.
 */
import type { WatchContext, Watcher } from '../context'

export const SETTLE_SECONDS = 1

export const volumeLevel = (volume: number): 'Low' | 'Mid' | 'High' => volume < 34 ? 'Low' : volume < 67 ? 'Mid' : 'High'

interface Reading { volume?: number, muted?: boolean }

/** The name of the gesture for a change from `from` to `to`, or `undefined` for none. */
export function pickVolume(from: Reading, to: Reading): string | undefined {
  if (from.muted && to.muted === false)
    return 'unmute'
  if (from.muted === false && to.muted)
    return 'mute'
  if (to.muted || from.volume === undefined || to.volume === undefined || Math.abs(to.volume - from.volume) < 1)
    return undefined
  return `${to.volume > from.volume ? 'volUp' : 'volDown'}${volumeLevel(to.volume)}`
}

export function createVolume(ctx: WatchContext): Watcher {
  let last: Reading = {}
  let from: Reading | undefined
  let stopSettle: (() => void) | undefined

  return {
    sense(fact) {
      if (fact.kind !== 'volume')
        return
      const now: Reading = { volume: fact.volume, muted: fact.muted }
      // Another output device: only how things are now.
      if (fact.reset) {
        stopSettle?.()
        from = undefined
        last = now
        return
      }
      from ??= last
      last = now
      stopSettle?.()
      stopSettle = ctx.time.after(SETTLE_SECONDS, () => {
        const pose = pickVolume(from ?? last, last)
        from = undefined
        if (pose !== undefined && ctx.config().volume)
          ctx.act('volume', pose)
      })
    },
    stop: () => stopSettle?.(),
  }
}
