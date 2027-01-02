/**
 * In a meeting she steps aside: a bow, one line, and she is gone until it is over. The port of
 * `watch/meeting.lua`. A meeting is a camera in use, or the microphone in use while a meeting application
 * runs and Hammerspoon does not record you itself. Both ways it must hold for 3 seconds.
 */
import type { WatchContext, Watcher } from '../context'

export const SETTLE_SECONDS = 3
/** After a recording of your own, the microphone counts as yours for this long. */
export const RECORDED_SECONDS = 2
/** From her line to the moment she is gone: the bow, and the old fade. */
export const HIDE_SECONDS = 2.05
export const BACK_SECONDS = 0.4

export function createMeeting(ctx: WatchContext): Watcher {
  let camera = false
  let mic = false
  let app = false
  let test = false
  let micSelf = false
  let micSelfUntil = 0
  let on = false
  /** She went for this meeting, so she comes back with a line. */
  let went = false
  let stopSettle: (() => void) | undefined
  let stopHide: (() => void) | undefined

  const looks = (): boolean => test || camera || (mic && app && !micSelf && ctx.time.now() >= micSelfUntil)

  const enter = (): void => {
    on = true
    ctx.own({ meeting: true })
    // Hidden by you: she is left as she is.
    if (!ctx.config().meeting || ctx.userHidden())
      return
    went = true
    ctx.say('meeting', 'bow', ctx.lines.t('meeting.in'), {
      wait: 3,
      // After full screen she is not going any more.
      momentary: true,
      // Also when the line could not be said (full screen, the launcher), she goes.
      done: () => {
        stopHide = ctx.time.after(HIDE_SECONDS, () => {
          if (on && went)
            ctx.quiet('meeting', true)
        })
      },
    })
  }

  const leave = (): void => {
    on = false
    stopHide?.()
    ctx.own({ meeting: false })
    if (!went)
      return
    went = false
    ctx.quiet('meeting', false)
    ctx.time.after(BACK_SECONDS, () => ctx.say('meeting', undefined, ctx.lines.t('meeting.out')))
  }

  const apply = (): void => {
    stopSettle?.()
    stopSettle = undefined
    const now = looks()
    if (now && !on)
      enter()
    else if (!now && on)
      leave()
  }

  const changed = (): void => {
    stopSettle?.()
    stopSettle = ctx.time.after(SETTLE_SECONDS, apply)
  }

  return {
    sense(fact) {
      if (fact.kind !== 'meeting')
        return
      camera = fact.camera
      mic = fact.mic
      app = fact.app
      changed()
    },
    mic(self) {
      micSelf = self
      if (!self)
        micSelfUntil = ctx.time.now() + RECORDED_SECONDS
      changed()
    },
    event(name) {
      // You called her out during the meeting: she stays, and there is no line at its end.
      if (name === 'shown' && went) {
        went = false
        stopHide?.()
      }
      if (name === 'meeting-test-on' || name === 'meeting-test-off') {
        test = name === 'meeting-test-on'
        apply()
      }
    },
    stop() {
      stopSettle?.()
      stopHide?.()
    },
  }
}
