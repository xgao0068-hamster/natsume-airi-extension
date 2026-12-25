/**
 * A word when headphones are connected, or a screen is plugged in or out. The port of the second half of
 * `watch/net.lua`. Both are off unless `desktop.devices` is on.
 *
 * The default output device is asked in a process of its own (`out-probe.swift`), since CoreAudio can block.
 * Its name does not leave that program.
 */
import type { WatchContext, Watcher } from '../context'

export const HEADPHONES_LINE = '耳机连上了。'
export const SCREEN_ADDED_LINE = '接上外接屏了。'
export const SCREEN_GONE_LINE = '外接屏拔了。'
/** A burst of device changes starts one question. */
export const PROBE_DELAY_SECONDS = 0.3

/** Whether the answer of `natsume-out-probe` names headphones. `undefined` for no answer. */
export function parseOutput(text: string | undefined): boolean | undefined {
  const match = /^\s*out ([a-z]+) ([01])\s*$/i.exec(text ?? '')
  return match ? match[1] === 'bluetooth' || match[2] === '1' : undefined
}

export function createOutput(ctx: WatchContext): Watcher {
  /** `undefined`: not known yet. The first answer is only kept, so what is connected at the start is no news. */
  let wasHead: boolean | undefined
  let screens: ReadonlySet<number> | undefined
  let asked = 0
  let cancel: (() => void) | undefined

  const say = (text: string): void => {
    if (ctx.config().devices)
      ctx.say('devices', undefined, text)
  }

  return {
    sense(fact) {
      // The volume source tells when the default output device is another one, and once at its start.
      if (fact.kind !== 'volume' || !fact.reset)
        return
      cancel?.()
      const mine = ++asked
      cancel = ctx.time.after(PROBE_DELAY_SECONDS, () => ctx.probeOutput((answer) => {
        const head = parseOutput(answer)
        // A failure is not read as "no headphones", and an old answer says nothing.
        if (mine !== asked || head === undefined)
          return
        if (wasHead === false && head)
          say(HEADPHONES_LINE)
        wasHead = head
      }))
    },
    screens(ids) {
      const now = new Set(ids)
      const before = screens
      screens = now
      if (!before)
        return
      if (ids.some(id => !before.has(id)))
        say(SCREEN_ADDED_LINE)
      else if ([...before].some(id => !now.has(id)))
        say(SCREEN_GONE_LINE)
    },
    stop: () => cancel?.(),
  }
}
