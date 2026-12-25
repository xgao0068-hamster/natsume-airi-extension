/**
 * The numbers of the day: the port of `watch/tally.lua`. It counts the time at the Mac, and makes the words for
 * the end of the bedtime line. Only numbers: no name of a command, a project, or a map is in them.
 */
import type { UseDay } from '../../shared/desk'
import type { WatchContext, Watcher } from '../context'
import type { DayNumbers } from '../records'

import { dayKey } from '../lines'
import { countSince, DAY_TURNS, dayStart, FOCUS_FILE, HISTORY_FILE, parseFocus, parseHistory, tallyBed } from '../records'

/** Seconds that one look counts, as the watchers are looked at. */
const TICK = 10
/** This long without a key or a move of the pointer, you are not at the Mac. */
const AWAY = 5 * 60

export interface TallyWatcher extends Watcher {
  bedWords: () => string | undefined
  /** The time that the other side counted. The greater number of one day stays. */
  adopt: (use: UseDay) => void
}

export function createTally(ctx: WatchContext): TallyWatcher {
  const today = (): string => dayKey(ctx.time.now(), DAY_TURNS)

  const counted = (): number => {
    const use = ctx.kept.get().use
    return use?.day === today() ? use.secs : 0
  }

  const numbers = (): DayNumbers => {
    const day = today()
    const since = dayStart(ctx.time.now())
    return {
      use: Math.floor(counted() / 60),
      focus: parseFocus(ctx.cache.read(FOCUS_FILE)).filter(item => item.date === day).reduce((sum, item) => sum + (Number(item.min) || 0), 0),
      claude: countSince(ctx.cache.read('claude.log'), since, line => line.includes('"ev":"done"')),
      cmds: countSince(ctx.cache.read('cmd.log'), since),
      osu: parseHistory(ctx.cache.read(HISTORY_FILE)).days[day]?.plays.length ?? 0,
    }
  }

  return {
    tick(idle) {
      if (ctx.locked() || idle >= AWAY)
        return
      ctx.kept.set({ use: { day: today(), secs: counted() + TICK } })
    },
    bedWords: () => ctx.config().dayTally ? tallyBed(numbers()) : undefined,
    adopt(use) {
      if (use.day === today() && use.secs > counted())
        ctx.kept.set({ use })
    },
  }
}
