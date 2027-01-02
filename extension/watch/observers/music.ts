/**
 * Whether a song plays, and when it starts, changes, or pauses. The source of `watch/music.lua`: the message
 * of Apple Music, and the system "now playing" while a music application runs. It tells the event only: no
 * title, artist, or player leaves this file.
 *
 * A browser that you picked (`motion.followApps`) also counts, but only while its sound has a beat that holds
 * (`../browser-beat.ts`): the system does not say whether it plays a song or a talk. A music application that
 * plays goes before it.
 */
import type { MusicEvent } from '../../shared/desk'
import type { WatchContext, Watcher } from '../context'
import type { NowPlaying } from '../system'

export const POLL_SECONDS = 3
/** After one look that says that nothing plays, the second look comes this soon. */
export const CONFIRM_SECONDS = 1.5
/** While the screen is locked or a game is in front, nothing is read. */
export const IDLE_SECONDS = 10

const APPLE_MUSIC = 'com.apple.Music'
const NETEASE = 'com.netease.163music'

export function createMusic(ctx: WatchContext, changedTrack?: () => void): Watcher {
  /** The music applications that run. */
  let apps: readonly string[] = []
  /** The last message of Apple Music said that it plays. */
  let apple = false
  let playing = false
  let track: number | undefined
  let misses = 0
  let session = 0
  let asking = false
  /** A change came while a look was on its way: look again at once. */
  let again = false
  let cancel: (() => void) | undefined
  /** The followable applications that run, and those of them that you picked. */
  let open: readonly string[] = []
  let picked: readonly string[] = []
  /** The sound of a picked application is on trial, and whether its beat holds. */
  let trying = false
  let steady = false
  /** It held before in this playing: the next time is no new song. */
  let heldBefore = false

  const active = (): boolean => apps.length > 0 || picked.length > 0
  const tell = (event: MusicEvent): void => ctx.music(event)
  const end = (event: 'pause' | 'stop'): void => {
    misses = 0
    if (!playing)
      return
    playing = false
    tell(event)
  }

  /** No more listening for a beat of a picked application. */
  const drop = (): void => {
    steady = heldBefore = false
    if (!trying)
      return
    trying = false
    ctx.audition(undefined)
  }

  function held(now: boolean): void {
    steady = now
    if (!now) {
      end('pause')
    }
    else if (!playing) {
      misses = 0
      playing = true
      tell(heldBefore ? 'resume' : 'start')
      heldBefore = true
    }
  }

  const schedule = (seconds: number): void => {
    cancel?.()
    cancel = ctx.time.after(seconds, look)
  }

  // A new read of the same stream would immediately return its previous line.
  function invalidate(): void {
    session += 1
    again = false
    ctx.forgetSong()
  }

  function seen(now: NowPlaying | undefined): void {
    const followed = now?.playing === true && picked.some(app => app === now.client || app === now.parent)
    const reported = apps.length > 0 && !followed && now?.playing === true && (now.music === true || (now.client !== undefined && apps.includes(now.client)))
    const music = reported || (apple && apps.includes(APPLE_MUSIC)) || now?.netease === true
    if (!music) {
      const { meeting, hidden } = ctx.flags()
      if (followed && !meeting && !hidden) {
        trying = true
        // The same function each time: a look that says the same starts nothing anew.
        ctx.audition(held)
        if (steady) {
          misses = 0
          return
        }
      }
      // One odd answer does not end a beat that holds.
      else if (steady && !meeting && !hidden && misses < 1) {
        misses += 1
        return
      }
      else {
        drop()
      }
      if (playing) {
        misses += 1
        if (misses >= 2)
          end('pause')
      }
      return
    }
    drop()
    misses = 0
    const next = reported ? now.track : undefined
    // A different song after a pause is a start, while reopening the player
    // can also be a start with no evidence of a different song.
    const changed = next !== undefined && track !== undefined && next !== track
    if (changed)
      changedTrack?.()
    if (!playing) {
      playing = true
      tell(next !== undefined && next === track ? 'resume' : 'start')
    }
    else if (changed) {
      tell('change')
    }
    track = next ?? track
  }

  function look(): void {
    // Only one chain of looks: a look that was asked for replaces the one that waits.
    cancel?.()
    cancel = undefined
    if (!active())
      return
    if (ctx.locked() || ctx.flags().game) {
      drop()
      end('stop')
      schedule(IDLE_SECONDS)
      return
    }
    if (asking) {
      again = true
      return
    }
    const current = session
    asking = true
    ctx.nowPlaying(apps.includes(NETEASE), (now) => {
      asking = false
      if (!active())
        return
      if (ctx.locked() || ctx.flags().game) {
        look()
        return
      }
      if (current === session)
        seen(now)
      if (again) {
        again = false
        look()
        return
      }
      schedule(misses > 0 ? CONFIRM_SECONDS : POLL_SECONDS)
    })
  }

  /** The applications that run or the ones that you picked changed. */
  function changed(): void {
    invalidate()
    misses = 0
    if (!apps.includes(APPLE_MUSIC))
      apple = false
    if (picked.length === 0)
      drop()
    if (active()) {
      look()
      return
    }
    cancel?.()
    cancel = undefined
    track = undefined
    end('stop')
  }

  /** `false` when it is the same set as before. */
  function pick(): boolean {
    const wanted = ctx.config().followApps
    const next = open.filter(app => wanted[app] === 'on')
    if (next.length === picked.length && next.every(app => picked.includes(app)))
      return false
    picked = next
    return true
  }

  function returnToDesk(): void {
    if (active()) {
      invalidate()
      misses = 0
      look()
    }
  }

  return {
    sense(fact) {
      if (fact.kind === 'musicNote') {
        if (!fact.playing && apps.includes(APPLE_MUSIC))
          invalidate()
        apple = fact.playing
        look()
        return
      }
      if (fact.kind !== 'music')
        return
      const next = [...new Set(fact.apps)]
      const same = next.length === apps.length && next.every(app => apps.includes(app))
      apps = next
      open = fact.followable ?? []
      if (pick() || !same)
        changed()
    },
    configured() {
      if (pick())
        changed()
    },
    // A meeting or hiding ends the listening at once, and not at the next look.
    main() {
      if (picked.length > 0)
        look()
    },
    gameEnded: returnToDesk,
    woke: returnToDesk,
    stop() {
      invalidate()
      cancel?.()
      cancel = undefined
      apps = []
      open = []
      picked = []
      drop()
      end('stop')
    },
  }
}
