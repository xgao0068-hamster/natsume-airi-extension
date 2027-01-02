/**
 * In a meeting she steps aside: a bow, one line, and she is gone until it is over. The port of
 * `watch/meeting.lua`. A meeting is a camera in use, or a meeting application or a browser that uses the
 * microphone. Both ways it must hold for 3 seconds.
 */
import type { WatchContext, Watcher } from '../context'

import { FOLLOW_APPS } from '../../shared/follow-apps'
import { WECHAT } from './wechat'

export const SETTLE_SECONDS = 3
/** From her line to the moment she is gone: the bow, and the old fade. */
export const HIDE_SECONDS = 2.05
export const BACK_SECONDS = 0.4

const BROWSERS = [
  ...FOLLOW_APPS.map(app => app.id).filter(id => id !== 'com.bilibili.bilibiliPC'),
  // Where Safari records, by its name. Not measured.
  'com.apple.WebKit.GPU',
]

/**
 * The applications whose use of the microphone is a meeting, each with the category that is logged.
 */
const MEETING_APPS: ReadonlyMap<string, string> = new Map([
  ['us.zoom.xos', 'zoom'],
  ['com.microsoft.teams2', 'teams'],
  ['com.microsoft.teams', 'teams'],
  ['com.apple.FaceTime', 'facetime'],
  // The system service that carries the calls of FaceTime, by its name. Not measured.
  ['com.apple.avconferenced', 'facetime'],
  ['com.tencent.meeting', 'tencent-meeting'],
  ['com.bytedance.macos.feishu', 'feishu'],
  ['com.electron.lark', 'feishu'],
  ['com.larksuite.macos.lark', 'feishu'],
  ['Cisco-Systems.Spark', 'webex'],
  ...BROWSERS.map(id => [id, 'browser'] as const),
])

export function createMeeting(ctx: WatchContext): Watcher {
  let camera = false
  /** The applications that use the microphone. */
  let users: readonly string[] = []
  let test = false
  let on = false
  /** The applications that were logged in this run: each once. */
  const logged = new Set<string>()
  /** She went for this meeting, so she comes back with a line. */
  let went = false
  let stopSettle: (() => void) | undefined
  let stopHide: (() => void) | undefined

  const looks = (): boolean => test || camera || users.some(id => MEETING_APPS.has(id))

  /** For a look at which applications record a meeting: a category, or the identifier of one not known. */
  const note = (id: string): void => {
    if (logged.has(id))
      return
    logged.add(id)
    const kind = id === WECHAT ? 'wechat' : MEETING_APPS.get(id)
    ctx.log(kind ? 'mic-app' : 'mic-unknown', kind ?? id.slice(0, 64))
  }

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
      const before = looks()
      if (fact.kind === 'meeting') {
        camera = fact.camera
      }
      else if (fact.kind === 'audio') {
        fact.input.forEach(note)
        users = fact.input
      }
      // A change of the sound that is put out, or of another application, does not start the wait again.
      if (looks() !== before)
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
