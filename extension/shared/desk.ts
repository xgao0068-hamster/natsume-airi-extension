/**
 * The words that Hammerspoon, the main layer, and the watch process share about the desktop watchers. The
 * control socket and the channel of the watch process are both made of them.
 */
import type { InferOutput } from 'valibot'

import { array, boolean, check, integer, maxLength, maxValue, minValue, number, optional, picklist, pipe, record, regex, strictObject, string } from 'valibot'

/** One watcher each. */
export const deskItems = ['unlock', 'sitting', 'meal', 'battery', 'net', 'game', 'apps', 'meeting', 'volume', 'screen', 'focus', 'music', 'osu', 'shell', 'claude', 'files', 'osuday', 'study', 'tally', 'clock', 'menu', 'keys', 'wechat', 'window', 'output', 'touch', 'reminders', 'calendar', 'typing', 'notice', 'morning', 'bots'] as const
export type DeskItem = typeof deskItems[number]

/**
 * What happens in Hammerspoon that a watcher wants to know: the tea of the menu, "move your wrist" of osu!.
 * The two `meeting-test` names are for a check on a Mac: they stand for a camera that goes on and off.
 */
export const senderEventNames = ['tea', 'sit-reset', 'meeting-test-on', 'meeting-test-off', 'study-begin', 'study-stop', 'study-more', 'study-rest', 'study-done', 'study-gone'] as const
/**
 * `shown`: a command showed her, also out of a meeting. `tea-menu`: you picked tea in the menu of the
 * extension. `greeted`: the greeting of the morning was said.
 */
export const deskEventNames = [...senderEventNames, 'head-tap', 'shown', 'tea-menu', 'greeted'] as const

/** The reasons to be quiet that only Hammerspoon sees. */
export const deskFlagEntries = {
  meeting: boolean(),
  focus: boolean(),
  game: boolean(),
  wechat: boolean(),
  wechatNight: boolean(),
  studying: boolean(),
  appQuiet: boolean(),
  appMore: boolean(),
  busy: boolean(),
  chatOpen: boolean(),
  /**
   * The sender itself uses the microphone (a talk key, a recording, the wake word), so that is no meeting.
   * It is sent only when the meeting watcher is taken over.
   */
  micSelf: optional(boolean()),
  /** The sender counts the keys, and the typing looks stuck. Sent only when it counts them: `typing` is not taken. */
  stuck: optional(boolean()),
}
export type DeskFlags = { [K in Exclude<keyof typeof deskFlagEntries, 'micSelf' | 'stuck'>]: boolean } & { micSelf?: boolean, stuck?: boolean }

/** What the extension tells the sender of the states that it took over. A state that it did not take is left out. */
export const deskStateEntries = {
  meeting: optional(boolean()),
  focus: optional(boolean()),
  game: optional(boolean()),
  appQuiet: optional(boolean()),
  appMore: optional(boolean()),
  /** A focus round runs. */
  studying: optional(boolean()),
  wechat: optional(boolean()),
  /** The typing looks stuck: the sender may still have a line about it (the mood of a chat). */
  stuck: optional(boolean()),
}
export type DeskState = { [K in keyof typeof deskStateEntries]?: boolean }

/** The reasons to be quiet that a watcher puts on her. They are apart from the ones of the control commands. */
export const deskQuietReasons = ['meeting', 'dnd', 'game'] as const
export type DeskQuietReason = typeof deskQuietReasons[number]

export const MAX_APP_MODES = 100
export const MAX_BOTS_CHARS = 1000

const time = pipe(number(), minValue(0))
const count = pipe(number(), minValue(0), maxValue(10_000))
const short = pipe(string(), maxLength(64))
const bundle = pipe(string(), maxLength(200))

export const deskConfigEntries = {
  greet: optional(boolean()),
  backAfter: optional(count),
  bedtime: optional(short),
  sitMinutes: optional(count),
  battery: optional(boolean()),
  net: optional(boolean()),
  meal: optional(boolean()),
  lunch: optional(short),
  dinner: optional(short),
  tea: optional(boolean()),
  season: optional(boolean()),
  /** `desktop.overdue` and `desktop.days`: the second line of the morning. */
  overdue: optional(boolean()),
  days: optional(boolean()),
  backFromOut: optional(boolean()),
  perHour: optional(count),
  speak: optional(boolean()),
  speakGreet: optional(boolean()),
  waitTyping: optional(boolean()),
  meeting: optional(boolean()),
  focus: optional(boolean()),
  perApp: optional(boolean()),
  /** `desktop.appModes`: the bundle identifier of an application to `quiet`, `normal`, or `more`. */
  appModes: optional(pipe(record(bundle, short), check(map => Object.keys(map).length <= MAX_APP_MODES))),
  /** `motion.followApps`: the picked browsers whose sound she listens to, each `on`. Empty while she does not follow the beat. */
  followApps: optional(pipe(record(bundle, short), check(map => Object.keys(map).length <= 20))),
  volume: optional(boolean()),
  screen: optional(boolean()),
  /** `desktop.osuMove`: whether she moves a little while you play. */
  osuMove: optional(boolean()),
  /** `desktop.shellSeconds`: a command that ran at least this long gets a word. 0 is off. */
  shellSeconds: optional(count),
  claudeWait: optional(boolean()),
  /** `desktop.claudeSeconds`: a turn of Claude Code that took at least this long gets a word. 0 is off. */
  claudeSeconds: optional(count),
  downloads: optional(boolean()),
  shots: optional(boolean()),
  /** `desktop.osuMaps`: a downloaded map of osu! gets its own line, and a click imports it. */
  osuMaps: optional(boolean()),
  /** `desktop.osuSummary`: a word when you are done with osu!. */
  osuSummary: optional(boolean()),
  /** `desktop.osuWrist`: after this many minutes in osu!, "wrist". 0 is off. */
  osuWrist: optional(count),
  /** `desktop.focusMode`: the focus rounds. */
  focusMode: optional(boolean()),
  /** `desktop.dayTally`: the bedtime line takes the numbers of the day. */
  dayTally: optional(boolean()),
  /** `desktop.keys`: a small gesture at ⌘S, ⌘Z, ⌘C, and ⌘V. */
  keys: optional(boolean()),
  /** `desktop.devices`: a line for headphones and for an external screen. */
  devices: optional(boolean()),
  /** `desktop.wechat`, `wechat.quiet`, and `wechat.call`. */
  wechat: optional(boolean()),
  wechatQuiet: optional(boolean()),
  wechatCall: optional(boolean()),
  /** `wechat.night`: without Hammerspoon, it is read from here and not from its states. */
  wechatNight: optional(boolean()),
  /** `reminders.alert`: the line when a reminder is due. */
  reminderAlert: optional(boolean()),
  /** `desktop.eventLead`: the minutes before an event. 0: no line. */
  eventLead: optional(count),
  notice: optional(boolean()),
  noticeLate: optional(count),
  noticeErrors: optional(count),
  /** `desktop.noticeTyping`: whether the keys are counted. */
  noticeTyping: optional(boolean()),
  /** `desktop.fullscreenBubble`: what is urgent comes up in full screen, without sound. */
  fullscreenBubble: optional(boolean()),
  /** `desktop.lineOverrides`: key to new text, `-` for off. */
  lineOverrides: optional(record(short, pipe(string(), maxLength(300)))),
  /** `desktop.orcaBots`: the Orca bots whose items she tells of, as `bot@server`. Empty is off. */
  orcaBots: optional(pipe(string(), maxLength(MAX_BOTS_CHARS))),
}
/** The `desktop.*` settings of Hammerspoon that the watchers read. */
export const deskConfigSchema = strictObject(deskConfigEntries)
/** An event of the calendar, cut to what the lines need. */
export const calendarEventSchema = strictObject({
  start: time,
  end: optional(time),
  title: optional(pipe(string(), maxLength(120))),
  allDay: optional(boolean()),
  declined: optional(boolean()),
  link: optional(boolean()),
  loc: optional(pipe(string(), maxLength(120))),
})

export const MAX_FACT_EVENTS = 20
export const deskFactsEntries = {
  freshBed: optional(boolean()),
  events: optional(pipe(array(calendarEventSchema), maxLength(MAX_FACT_EVENTS))),
  tally: optional(pipe(string(), maxLength(200))),
  wechatChat: optional(boolean()),
  /** The events of the calendar that ended while you were in osu!, by name. */
  missed: optional(pipe(array(pipe(string(), maxLength(120))), maxLength(MAX_FACT_EVENTS))),
  /** A bedtime line was held back: the summary of osu! says it. */
  bed: optional(boolean()),
}

/** What the sender asks of her with `study-begin`. */
export const deskEventEntries = {
  minutes: optional(pipe(number(), integer(), minValue(0), maxValue(10_000))),
}

/** How far the log of osu! was read. `file` is a name in the folder of the logs. */
export const osuCursorSchema = strictObject({ file: pipe(string(), maxLength(64)), offset: pipe(number(), integer(), minValue(0)) })
export type OsuCursor = InferOutput<typeof osuCursorSchema>
/** The focus round as `natsume-desktop` keeps it. Without a field, there is none. */
export const studyEntries = {
  at: optional(time),
  min: optional(count),
  total: optional(count),
  rec: optional(time),
  asked: optional(boolean()),
  rest: optional(time),
}
export const studySchema = strictObject(studyEntries)
export type StudyKept = InferOutput<typeof studySchema>
/** The seconds at the Mac of one day, the day turning at 4 o'clock. */
export const useDaySchema = strictObject({ day: pipe(string(), maxLength(10)), secs: pipe(number(), minValue(0), maxValue(200_000)) })
export type UseDay = InferOutput<typeof useDaySchema>
/** The stores of Hammerspoon that are not files. Each side tells the other when one changes. */
export const deskKeepEntries = {
  cursor: optional(osuCursorSchema),
  study: optional(studySchema),
  use: optional(useDaySchema),
}
export interface DeskKeep { cursor?: OsuCursor, study?: StudyKept, use?: UseDay }

/** What the extension asks the sender to do: only the sender has the cards and the model. */
export const deskRequests = ['studyCard', 'studyCardClose', 'chat'] as const
export type DeskRequest = typeof deskRequests[number]

/** What the song of a player does. `resume`: the same song goes on after a pause. */
export const musicEvents = ['start', 'resume', 'change', 'pause', 'stop'] as const
export type MusicEvent = typeof musicEvents[number]

/** The screen of osu! that is in front, or `none` when osu! is not. */
export const osuScreens = ['none', 'select', 'play', 'results'] as const
export type OsuScreen = typeof osuScreens[number]

/** What happened in osu! that she answers. */
export const osuCues = ['pass', 'comeback', 'fail', 'failQuiet', 'failCare', 'peek', 'wait'] as const
export type OsuCue = typeof osuCues[number]

const energies = ['quiet', 'normal', 'lively'] as const
export type MusicEnergy = typeof energies[number]

/**
 * The beat of the song that sounds: `in` milliseconds from now comes a strong one, `period` apart she moves.
 * `accent`: how much stronger every second one is. `size`: how loud it is now against the last while.
 */
export const beatEntries = {
  energy: optional(picklist(energies)),
  in: pipe(number(), integer(), minValue(-4000), maxValue(8000)),
  period: pipe(number(), integer(), minValue(250), maxValue(2000)),
  accent: pipe(number(), minValue(0), maxValue(0.5)),
  size: pipe(number(), minValue(0.5), maxValue(1.5)),
}
export interface BeatEstimate { in: number, period: number, accent: number, size: number, energy?: MusicEnergy }

/** "Screen & System Audio Recording", as far as it is known. */
export const beatPermissions = ['unknown', 'granted', 'missing'] as const
export type BeatPermission = typeof beatPermissions[number]

/** She just told you to stand up or to eat: a tap on her head then gets another line. */
export const deskNags = {
  sit: boolean(),
  meal: boolean(),
}

/**
 * A reminder or an event that is done with: said, sent as a notification, or put away. `h` is made from the id
 * and the time (see `watch/ledger.ts` and `natsume/ledger.lua`), so no id and no title is in it. `again`: you
 * picked "later", and it is said once more at this time.
 */
export const doneEntrySchema = strictObject({
  h: pipe(string(), regex(/^[0-9a-f]{8}$/)),
  t: time,
  again: optional(time),
  snoozed: optional(boolean()),
})
export interface DoneEntry { h: string, t: number, again?: number, snoozed?: boolean }
export const MAX_DONE_ENTRIES = 60
export const doneListSchema = pipe(array(doneEntrySchema), maxLength(MAX_DONE_ENTRIES))

/** The two kinds of data that the helper of the extension asks a permission for. */
export const agendaEntities = ['reminders', 'events'] as const
export type AgendaEntity = typeof agendaEntities[number]

/** A system notification in place of a line that she could not say. */
export const noticeEntries = {
  title: pipe(string(), maxLength(40)),
  body: pipe(string(), maxLength(300)),
  /** A click on it opens the Reminders app. */
  reminders: optional(boolean()),
}
export interface Notice { title: string, body: string, reminders?: boolean }
