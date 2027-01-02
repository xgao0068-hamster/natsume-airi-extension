/**
 * Where each line goes while her display shows a full-screen window.
 *
 * | kind | in full screen |
 * | --- | --- |
 * | `event`, `todo` | bubble without sound. Not seen: the system notification. |
 * | `battery10`, `claudeWait`, `studyDone`, `bedtime` | bubble without sound. Not seen: kept. |
 * | `botAsk` | bubble without sound. Refused or not seen: its watcher keeps it. |
 * | `botDone` | not said. Its watcher keeps it, and tries again after full screen. |
 * | `greet`, `meal`, `sit`, `care`, `days`, `overdue`, `late`, `lateStuck`, `stuck` | kept |
 * | `back`, `outBack`, `battery`, `net`, `devices`, `claudeDone`, `shell`, `download`, `osz`, `shot` | kept |
 * | `osuDone`, `wrist`, `wechatBacklog`, `wechatReport` | kept |
 * | `meeting` | the line at the end is kept. The one at the start is not said: it is over with that moment. |
 * | `studyStart`, `studyMore`, `studyStop`, `tea`, the answers `touch` and `ocr` | as always: you asked |
 *
 * `botAsk` and `botDone` are kept by `observers/bots.ts`, not here: they are in neither `KEEP` nor
 * `FULLSCREEN_KEEP`, else one item would be said twice.
 *
 * "Kept" is said after full screen, unless it is over by then. A meeting, do-not-disturb, a game, and the
 * other reasons of the gate come first, as before. With the setting off, the first two rows are kept too.
 *
 * Over a full-screen window of a quiet application, `APP_OK` takes the place of the first two rows: what may
 * be said there gets the bubble, and all the others are kept as in this table. Those wait until you are out of
 * the full screen and out of the application.
 * `fullscreen.test.ts` checks that each kind that a watcher says is in this table.
 */
import type { Flags } from './gate'

/** These are still said in full screen, as a bubble without sound. */
export const URGENT: ReadonlySet<string> = new Set(['event', 'todo', 'battery10', 'claudeWait', 'studyDone', 'bedtime', 'botAsk'])

/** What is still said while a quiet application is in front. */
export const APP_OK: ReadonlySet<string> = new Set(['event', 'claudeWait', 'studyDone', 'meeting', 'stuck', 'botAsk'])

/**
 * The kinds that are kept for full screen only, and for how many seconds. The other reasons to keep a line
 * do not keep these. The kinds of `KEEP` of the gate are kept as long as there.
 */
export const FULLSCREEN_KEEP: Readonly<Record<string, number>> = Object.freeze({
  greet: 3600, back: 600, outBack: 1800, days: 3600, overdue: 3600, stuck: 600,
  net: 600, devices: 600, osuDone: 1800, wrist: 600, meeting: 600,
})

/** A full-screen window of one of these is a talk that you give: not a word. */
export const PRESENTERS: ReadonlySet<string> = new Set(['com.apple.iWork.Keynote', 'com.microsoft.Powerpoint'])

/** Whether a bubble may come up for `kind` over the full-screen window. */
export function mayBubble(kind: string, flags: Flags): boolean {
  return flags.fullscreenBubble === true && !flags.presenting && (flags.appQuiet ? APP_OK : URGENT).has(kind)
}
