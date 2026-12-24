/**
 * The battery: a word when it falls below 20 and 10 percent without power, and each time the power comes.
 * The port of `watch/battery.lua`.
 */
import type { WatchContext, Watcher } from '../context'

import { batteryCross } from '../lines'

export interface BatteryWatcher extends Watcher {
  reading: (percent: number, onPower: boolean) => void
}

export function createBattery(ctx: WatchContext): BatteryWatcher {
  let before: { percent: number, onPower: boolean } | undefined

  return {
    reading(percent, onPower) {
      const last = before
      before = { percent, onPower }
      // The first reading only tells how things are.
      if (!last || !ctx.config().battery)
        return
      if (onPower && !last.onPower) {
        const pose = ctx.actRecent('plug') ? (percent <= 20 ? 'plugRed' : 'plugGreen') : undefined
        ctx.say('battery', pose, ctx.lines.battery('ac'))
      }
      else if (!onPower) {
        const which = batteryCross(last.percent, percent)
        if (which !== undefined)
          ctx.say(which === 10 ? 'battery10' : 'battery', 'akimbo', ctx.lines.battery(which))
      }
    },
  }
}
