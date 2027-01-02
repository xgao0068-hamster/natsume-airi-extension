/**
 * Whether a song plays, and when it starts, changes, or pauses. The source of `watch/music.lua`: the message
 * of Apple Music, the system "now playing" while a music application runs, and for NetEase whether it puts out
 * sound. Each of them says when something changed, and nothing is asked. It tells the event only: no title,
 * artist, or player leaves this file.
 *
 * A browser that you picked (`motion.followApps`) also counts, but only while its sound has a beat that holds
 * (`../browser-beat.ts`): the system does not say whether it plays a song or a talk. A music application that
 * plays goes before it.
 */
import type { MusicEvent } from '../../shared/desk'
import type { WatchContext, Watcher } from '../context'
import type { NowPlaying } from '../system'

/** A player that stopped has this long to sound again: there is a gap between two songs. */
export const STOP_SECONDS = 3

const APPLE_MUSIC = 'com.apple.Music'
const NETEASE = 'com.netease.163music'

export function createMusic(ctx: WatchContext, changedTrack?: () => void): Watcher {
  /** The music applications that run. */
  let apps: readonly string[] = []
  /** The last message of Apple Music said that it plays. */
  let apple = false
  /** NetEase, or a helper of it, puts out sound. */
  let netease = false
  /** The script of "now playing" runs, and what it said last. */
  let listening = false
  let now: NowPlaying | undefined
  let playing = false
  let track: number | undefined
  /** Ends the wait for a player that stopped. */
  let cancel: (() => void) | undefined
  /** The followable applications that run, and those of them that you picked. */
  let open: readonly string[] = []
  let picked: readonly string[] = []
  /** The sound of a picked application is on trial, and whether its beat holds. */
  let trying = false
  let steady = false
  /** It held before in this playing: the next time is no new song. */
  let heldBefore = false

  const tell = (event: MusicEvent): void => ctx.music(event)
  const goOn = (): void => {
    cancel?.()
    cancel = undefined
  }
  const end = (event: 'pause' | 'stop'): void => {
    goOn()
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

  function held(beat: boolean): void {
    steady = beat
    if (!beat) {
      end('pause')
      return
    }
    goOn()
    if (!playing) {
      playing = true
      tell(heldBefore ? 'resume' : 'start')
      heldBefore = true
    }
  }

  const heard = (line: NowPlaying | undefined): void => {
    now = line
    update()
  }

  /** Runs the script, or ends it. What it said is gone with it. */
  function listen(on: boolean): void {
    if (on === listening)
      return
    listening = on
    now = undefined
    ctx.nowPlaying(on ? heard : undefined)
  }

  /** Something that it goes by changed. */
  function update(): void {
    const { game, meeting, hidden } = ctx.flags()
    const active = apps.length > 0 || picked.length > 0
    if (!active || ctx.locked() || game) {
      listen(false)
      drop()
      end('stop')
      if (!active)
        track = undefined
      return
    }
    // The script that starts now says at once what plays: that is judged, and so the song from before is known
    // again.
    if (!listening) {
      listen(true)
      return
    }
    const followed = now?.playing === true && picked.some(app => app === now?.client || app === now?.parent)
    const reported = apps.length > 0 && !followed && now?.playing === true && (now.music === true || (now.client !== undefined && apps.includes(now.client)))
    if (reported || (apple && apps.includes(APPLE_MUSIC)) || (netease && apps.includes(NETEASE))) {
      drop()
      play(reported ? now?.track : undefined)
      return
    }
    if (followed && !meeting && !hidden) {
      trying = true
      // The same function each time: saying it again starts nothing anew.
      ctx.audition(held)
      if (steady) {
        goOn()
        return
      }
    }
    // A beat that holds lasts as long as a song does over a gap.
    else if (meeting || hidden || !steady) {
      drop()
    }
    if (playing) {
      cancel ??= ctx.time.after(STOP_SECONDS, () => {
        if (steady)
          drop()
        end('pause')
      })
    }
  }

  function play(next: number | undefined): void {
    goOn()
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

  /** The applications that run or the ones that you picked changed. */
  function changed(): void {
    if (!apps.includes(APPLE_MUSIC))
      apple = false
    if (picked.length === 0)
      drop()
    update()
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

  return {
    sense(fact) {
      if (fact.kind === 'musicNote') {
        apple = fact.playing
        // The message comes before the line of the script, which may still say that Apple Music plays.
        if (!apple && now?.client === APPLE_MUSIC)
          now = undefined
        update()
        return
      }
      if (fact.kind === 'audio') {
        netease = fact.output.some(id => id === NETEASE || id.startsWith(`${NETEASE}.`))
        update()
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
    flagged: update,
    woke: update,
    stop() {
      apps = []
      open = []
      picked = []
      update()
    },
  }
}
