/**
 * The time in osu!, what was played, "wrist", and the one sentence when you are done. The port of `O.start` of
 * `watch/osu.lua`; what she does while you play is `osu.ts`.
 *
 * While osu! is in front only the time is taken. The log is read when you leave it, once. After 3 seconds it is
 * looked whether osu! still runs: if not, or if you do not come back for 15 minutes, you are done. No name of
 * a map is logged.
 */
import type { WatchContext, Watcher } from '../context'
import type { OsuNamedLine } from '../osu-log'
import type { MissedEvent, SayOptions } from '../say'

import { dayKey } from '../lines'
import { bedWords, DAY_TURNS, dayOf, HISTORY_FILE, parseHistory, prune, recordPlay, summaryLine } from '../records'
import { isPlayer, isResults, OSU_APPS } from './osu'

export const LEAVE_SECONDS = 3
export const OUT_SECONDS = 15 * 60
/** The other lines that were held wait this long after the summary. */
export const AFTER_SUMMARY_SECONDS = 6
/** How long the answer of Hammerspoon about its held lines is waited for. */
const ASK_SECONDS = 2
/** What was held waits at most this long for the sorting of it. */
const HOLD_SECONDS = 10
/** A slow helper must not hold the rest of the summary. */
const ACCESS_WAIT_SECONDS = 0.5

interface Play {
  id: string
  map: string | undefined
  t: number
}

interface Session {
  /** Seconds in front. */
  front: number
  plays: number
  wrist: boolean
  /** The events of the calendar that ended meanwhile, by name. */
  missed: Array<string | MissedEvent>
}

const newSession = (): Session => ({ front: 0, plays: 0, wrist: false, missed: [] })

export function createOsuDay(ctx: WatchContext): Watcher {
  let inOsu = false
  let visit = 0
  let frontAt = 0
  let session = newSession()
  let map: string | undefined
  let play: Play | undefined
  let cancelLeave: (() => void) | undefined
  let cancelOut: (() => void) | undefined

  const today = (): string => dayKey(ctx.time.now(), DAY_TURNS)
  const history = () => parseHistory(ctx.cache.read(HISTORY_FILE))
  const save = (value: ReturnType<typeof history>): void => {
    prune(value, ctx.time.now())
    ctx.cache.write(HISTORY_FILE, JSON.stringify(value))
  }

  const close = (at: number, passed: boolean) => {
    if (!play)
      return undefined
    const done = { t: play.t, secs: at - play.t, passed, ...(play.map === undefined ? {} : { map: play.map }) }
    play = undefined
    return done
  }

  /** A play that ended with this line. `O.step`. */
  const step = (line: OsuNamedLine) => {
    if (line.ev === 'map') {
      map = line.name
      return undefined
    }
    if (line.ev === 'enter') {
      if (isPlayer(line.screen)) {
        // Entered again with no results between: the play before was given up.
        const done = close(line.at, false)
        play = { id: line.id, map, t: line.at }
        return done
      }
      return isResults(line.screen) ? close(line.at, true) : undefined
    }
    return play?.id === line.id ? close(line.at, false) : undefined
  }

  const readLog = (): void => {
    const read = ctx.readOsu(ctx.kept.get().cursor)
    if (read.anew) {
      map = undefined
      play = undefined
    }
    ctx.kept.set({ cursor: read.cursor })
    const records = history()
    let added = 0
    for (const line of read.lines) {
      const done = step(line)
      if (done && recordPlay(records, today(), done))
        added += 1
    }
    if (added > 0)
      save(records)
    session.plays += added
  }

  const stopOut = (): void => {
    cancelOut?.()
    cancelOut = undefined
  }

  const finish = (extra: { wrist?: boolean, bed?: (said: boolean) => void, senderBed?: boolean } = {}): void => {
    stopOut()
    const done = session
    session = newSession()
    const day = history().days[today()] ?? { secs: 0, plays: [] }
    ctx.log('osu-done', `plays=${day.plays.length}`)
    if (!ctx.config().osuSummary || (done.front < 60 && done.plays === 0))
      return
    const bed = extra.bed !== undefined || extra.senderBed === true ? bedWords(ctx.time.now()) : undefined
    const summary = (allowed: boolean): string => {
      const missed = done.missed.flatMap(item => typeof item === 'string' ? item : allowed ? item.title() ?? [] : [])
      return summaryLine(day, { missed, wrist: extra.wrist === true, ...(bed === undefined ? {} : { bed }) })
    }
    const text = summary(false)
    const options: SayOptions = { wait: 30, done: said => extra.bed?.(said) }
    if (done.missed.some(item => typeof item !== 'string')) {
      const ended = visit
      const cancelled = () => ended !== visit || inOsu || !ctx.config().osuSummary
      let checked = false
      options.checkAtTurn = true
      options.requireFresh = true
      options.recheck = (answer) => {
        if (cancelled())
          return answer(undefined)
        const local = done.missed.find((item): item is MissedEvent => typeof item !== 'string' && item.title() !== undefined)
        // A new interruption after the check gets only the safe part of the line.
        if (!local || checked)
          return answer(text)
        checked = true
        let settled = false
        const finishCheck = (allowed: boolean): void => {
          if (settled)
            return
          settled = true
          cancel()
          answer(cancelled() ? undefined : summary(allowed))
        }
        const cancel = ctx.time.after(ACCESS_WAIT_SECONDS, () => finishCheck(false))
        local.check(finishCheck)
      }
    }
    // With "wrist" she stretches, and bows else.
    ctx.say('osuDone', extra.wrist ? 'stretch' : 'bow', text, options)
  }

  /** You left osu! a moment ago: is it closed, and what of the held lines goes into the summary? */
  const decide = (): void => {
    cancelLeave = undefined
    if (inOsu)
      return
    readLog()
    ctx.osuRunning((running) => {
      if (inOsu)
        return
      const config = ctx.config()
      const quit = !running
      const summary = quit && config.osuSummary && (session.front >= 60 || session.plays > 0)
      const wrist = !session.wrist && config.osuWrist > 0 && session.front >= config.osuWrist * 60
      ctx.ask('osu', ASK_SECONDS, (facts) => {
        // Back in the game while the answer was on its way: the time and the plays stay for later.
        if (inOsu)
          return
        const held = ctx.catchUp.sortAfterOsu({ wrist, summary })
        if (wrist) {
          session.wrist = true
          // She just said it: the time at the desk starts anew.
          ctx.emit('sit-reset')
        }
        // What was held here, and what Hammerspoon held while the calendar is its own.
        session.missed.push(...held.missed ?? [], ...facts?.missed ?? [])
        ctx.log('osu-out', quit ? 'quit' : 'away')
        if (quit) {
          finish({ wrist: wrist && summary, bed: held.bed, senderBed: facts?.bed })
          ctx.time.after(summary ? AFTER_SUMMARY_SECONDS : 0, () => ctx.catchUp.release())
          return
        }
        ctx.catchUp.release()
        stopOut()
        cancelOut = ctx.time.after(OUT_SECONDS, () => {
          cancelOut = undefined
          if (inOsu)
            return
          readLog()
          finish()
        })
      }, { quit: summary, wrist })
    })
  }

  const enter = (): void => {
    visit += 1
    inOsu = true
    frontAt = ctx.time.now()
    cancelLeave?.()
    cancelLeave = undefined
    stopOut()
  }

  const leave = (): void => {
    inOsu = false
    const seconds = ctx.time.now() - frontAt
    session.front += seconds
    const records = history()
    dayOf(records, today()).secs += seconds
    save(records)
    ctx.catchUp.pause(HOLD_SECONDS)
    cancelLeave?.()
    cancelLeave = ctx.time.after(LEAVE_SECONDS, decide)
  }

  // Where the log ends now: what is in it already is old.
  if (!ctx.kept.get().cursor)
    ctx.kept.set({ cursor: ctx.readOsu(undefined).cursor })

  return {
    sense(fact) {
      if (fact.kind !== 'front')
        return
      const on = fact.bundle !== undefined && OSU_APPS.has(fact.bundle)
      if (on && !inOsu) {
        enter()
      }
      else if (!on && inOsu) {
        leave()
      }
      else if (!on && cancelOut) {
        // It can be closed while you are elsewhere.
        ctx.osuRunning((running) => {
          if (running || inOsu || !cancelOut)
            return
          stopOut()
          const left = visit
          ctx.time.after(2, () => {
            if (left !== visit)
              return
            readLog()
            finish()
          })
        })
      }
    },
    gameEnded() {
      // What was held is said after the summary, not before it.
      if (inOsu || cancelLeave)
        ctx.catchUp.pause(HOLD_SECONDS)
    },
    stop() {
      visit += 1
      cancelLeave?.()
      stopOut()
    },
  }
}
