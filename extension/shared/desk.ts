/**
 * The words that Hammerspoon, the main layer, and the watch process share about the desktop watchers. The
 * control socket and the channel of the watch process are both made of them.
 */
import { array, boolean, maxLength, maxValue, minValue, number, optional, pipe, record, strictObject, string } from 'valibot'

/** One watcher each. The file `moved` names them, one on each line. */
export const deskItems = ['unlock', 'sitting', 'meal', 'battery', 'net'] as const
export type DeskItem = typeof deskItems[number]

/** What happens in Hammerspoon that a watcher wants to know: the tea of the menu, "move your wrist" of osu!. */
export const deskEventNames = ['tea', 'sit-reset', 'head-tap'] as const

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
}
export type DeskFlags = { [K in keyof typeof deskFlagEntries]: boolean }

const time = pipe(number(), minValue(0))
const count = pipe(number(), minValue(0), maxValue(10_000))
const short = pipe(string(), maxLength(64))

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
  backFromOut: optional(boolean()),
  perHour: optional(count),
  speak: optional(boolean()),
  speakGreet: optional(boolean()),
  waitTyping: optional(boolean()),
  /** `desktop.lineOverrides`: key to new text, `-` for off. */
  lineOverrides: optional(record(short, pipe(string(), maxLength(300)))),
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
  events: optional(pipe(array(calendarEventSchema), maxLength(MAX_FACT_EVENTS))),
  tally: optional(pipe(string(), maxLength(200))),
  wechatChat: optional(boolean()),
}

/** She just told you to stand up or to eat: a tap on her head then gets another line. */
export const deskNags = {
  sit: boolean(),
  meal: boolean(),
}
