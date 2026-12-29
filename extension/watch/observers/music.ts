/**
 * Whether a song plays, and when it starts, changes, or pauses. The source of `watch/music.lua`: the message
 * of Apple Music, and the system "now playing" while a music application runs. It tells the event only: no
 * title, artist, or player leaves this file.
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

  const tell = (event: MusicEvent): void => ctx.music(event)
  const end = (event: 'pause' | 'stop'): void => {
    misses = 0
    if (!playing)
      return
    playing = false
    tell(event)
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
    const reported = now?.playing === true && (now.music === true || (now.client !== undefined && apps.includes(now.client)))
    const music = reported || (apple && apps.includes(APPLE_MUSIC)) || now?.netease === true
    if (!music) {
      if (playing) {
        misses += 1
        if (misses >= 2)
          end('pause')
      }
      return
    }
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
    if (apps.length === 0)
      return
    if (ctx.locked() || ctx.flags().game) {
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
      if (apps.length === 0)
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

  function returnToDesk(): void {
    if (apps.length > 0) {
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
      if (next.length === apps.length && next.every(app => apps.includes(app)))
        return
      invalidate()
      misses = 0
      apps = next
      if (!apps.includes(APPLE_MUSIC))
        apple = false
      if (apps.length === 0) {
        cancel?.()
        cancel = undefined
        track = undefined
        end('stop')
      }
      else {
        look()
      }
    },
    gameEnded: returnToDesk,
    woke: returnToDesk,
    stop() {
      invalidate()
      cancel?.()
      cancel = undefined
      apps = []
      end('stop')
    },
  }
}
