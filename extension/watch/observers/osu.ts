/**
 * What happens in osu!: you select a map, you play it, you pass or you fail. It follows the lines of the log
 * (see `osu-log.ts`) as `O.step` of `watch/osu.lua` does, and tells what she should answer, only while osu!
 * is in front.
 */
import type { OsuCue, OsuScreen } from '../../shared/desk'
import type { WatchContext, Watcher } from '../context'
import type { OsuLine } from '../osu-log'

export const OSU_APPS: ReadonlySet<string> = new Set(['sh.ppy.osu.lazer', 'sh.ppy.osu'])
/** A play that is shorter than this and did not reach the results is a slip of the hand. */
export const MIN_PLAY_SECONDS = 10
export const LONG_PLAY_SECONDS = 180
/** From this many fails of one map in a row, she only keeps you company. */
export const QUIET_FAILS = 3
/** At this fail she says one caring line. */
export const CARE_FAIL = 5
/** The selection has to rest this long before she peeks, and she peeks this far apart at least. */
export const PEEK_SETTLE_SECONDS = 1.2
export const PEEK_GAP_SECONDS = 8
export const WAIT_SECONDS = 45

interface Play {
  id: string
  map: number | undefined
  at: number
}

/** Your own play: `SoloPlayer`, `MultiplayerPlayer`…, but no replay and no spectating. */
export const isPlayer = (screen: string): boolean => screen.endsWith('Player') && !screen.includes('Replay') && !screen.includes('Spectat')
export const isResults = (screen: string): boolean => screen.endsWith('ResultsScreen') && !screen.includes('Spectat')

export function createOsu(ctx: WatchContext): Watcher {
  let front = false
  let screen: Exclude<OsuScreen, 'none'> = 'select'
  /** The song selection itself shows, and not the menu or a loading screen. */
  let selecting = false
  let map: number | undefined
  let play: Play | undefined
  let streak: { map: number, fails: number } | undefined
  let cancelPeek: (() => void) | undefined
  let cancelWait: (() => void) | undefined
  let peekedAt = Number.NEGATIVE_INFINITY
  let told: string | undefined

  const tell = (cue?: OsuCue, long?: boolean): void => {
    const now: OsuScreen = front ? screen : 'none'
    const move = ctx.config().osuMove
    const key = `${now} ${move}`
    // A cue of a game that you do not look at is dropped.
    const said = front ? cue : undefined
    if (said === undefined && key === told)
      return
    told = key
    ctx.osu({ screen: now, move, ...(said === undefined ? {} : { cue: said }), ...(long === true && said !== undefined ? { long } : {}) })
  }

  const calmDown = (): void => {
    cancelPeek?.()
    cancelWait?.()
    cancelPeek = undefined
    cancelWait = undefined
  }

  const armWait = (): void => {
    cancelWait?.()
    cancelWait = ctx.time.after(WAIT_SECONDS, () => {
      cancelWait = undefined
      if (selecting && front)
        tell('wait')
    })
  }

  const select = (on: boolean): void => {
    selecting = on
    calmDown()
    if (on)
      armWait()
  }

  const finish = (done: Play, passed: boolean, at: number): void => {
    const seconds = at - done.at
    if (!passed && seconds < MIN_PLAY_SECONDS) {
      tell()
      return
    }
    if (passed) {
      const comeback = done.map !== undefined && streak?.map === done.map && streak.fails >= QUIET_FAILS
      streak = undefined
      tell(comeback ? 'comeback' : 'pass', seconds >= LONG_PLAY_SECONDS)
      return
    }
    streak = done.map === undefined ? undefined : { map: done.map, fails: (streak?.map === done.map ? streak.fails : 0) + 1 }
    const fails = streak?.fails ?? 1
    tell(fails < QUIET_FAILS ? 'fail' : fails === CARE_FAIL ? 'failCare' : 'failQuiet')
  }

  const line = (entry: OsuLine): void => {
    if (entry.ev === 'map') {
      if (entry.map === map)
        return
      map = entry.map
      if (!selecting)
        return
      armWait()
      cancelPeek?.()
      cancelPeek = ctx.time.after(PEEK_SETTLE_SECONDS, () => {
        cancelPeek = undefined
        if (!selecting || !front || ctx.time.now() - peekedAt < PEEK_GAP_SECONDS)
          return
        peekedAt = ctx.time.now()
        tell('peek')
      })
      return
    }
    if (entry.ev === 'exit') {
      if (play && play.id === entry.id) {
        const done = play
        play = undefined
        screen = 'select'
        // The song selection is under it, and no line says that it is entered again.
        select(true)
        finish(done, false, entry.at)
      }
      else if (isResults(entry.screen)) {
        screen = 'select'
        select(true)
        tell()
      }
      else if (entry.screen.includes('SongSelect')) {
        select(false)
      }
      return
    }
    if (isPlayer(entry.screen)) {
      const done = play
      play = { id: entry.id, map, at: entry.at }
      screen = 'play'
      select(false)
      // Entered again with no results between: the play before was given up.
      if (done)
        finish(done, false, entry.at)
      else
        tell()
    }
    else if (isResults(entry.screen)) {
      const done = play
      play = undefined
      screen = 'results'
      select(false)
      if (done)
        finish(done, true, entry.at)
      else
        tell()
    }
    else {
      // The menu, the song selection, or the loading screen before a play.
      if (!play) {
        screen = 'select'
        select(entry.screen.includes('SongSelect'))
        tell()
      }
    }
  }

  return {
    sense(fact) {
      if (fact.kind === 'osu') {
        line(fact.line)
      }
      else if (fact.kind === 'front') {
        const on = fact.bundle !== undefined && OSU_APPS.has(fact.bundle)
        if (on === front)
          return
        front = on
        tell()
      }
    },
    configured: () => tell(),
    stop() {
      calmDown()
      front = false
      tell()
    },
  }
}
