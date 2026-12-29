/**
 * Reminders and calendar entries by voice, through the helper `natsume-events.app` that the watchers use
 * too (`natsume-reminders/reminders.lua`: `add`, `addEvent`, `today`, and the skill `add_event`).
 *
 * Titles and list names are never logged.
 */
import type { RunHelper } from '../watch/agenda'
import type { ReminderService, TodayItem } from './reminders'
import type { Skill } from './skills'

import { isRecord, trimSpace } from './text'

const TIMEOUT_MS = 60_000
/** The first question of macOS waits for you. */
const AUTH_TIMEOUT_MS = 95_000
const REMINDERS_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders'
export const CALENDAR_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
const NOT_ASKED_LINE = '还没有日历的权限：在系统弹出的框里允许「夏目提醒（AIRI）」访问日历，再说一遍。'
const WEEK = ['日', '一', '二', '三', '四', '五', '六']

const two = (value: number): string => String(value).padStart(2, '0')
const dayNumber = (date: Date): number => Math.round(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12).getTime() / 86_400_000)

/** 「明天 15:00」「周五」「10月30日」, for the preview. */
export function dueText(due: string | undefined, now: Date): string {
  if (!due)
    return '不定时间'
  const found = /^(\d+)-(\d+)-(\d+)\s*(\d*):?(\d*)/.exec(due)
  if (!found)
    return due
  const [, year, month, day, hour, minute] = found
  const date = new Date(Number(year), Number(month) - 1, Number(day), 12)
  const diff = dayNumber(date) - dayNumber(now)
  const name = diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '后天' : diff > 2 && diff < 7 ? `周${WEEK[date.getDay()]}` : `${Number(month)}月${Number(day)}日`
  return hour ? `${name} ${hour}:${minute}` : name
}

export function errorText(error: unknown): string {
  switch (error) {
    case 'denied-events': return '没有日历的权限：在系统设置的「隐私与安全性」→「日历」里给「夏目提醒（AIRI）」开「完全访问」。'
    case 'denied': return '请在系统设置的「隐私与安全性」→「提醒事项」里允许「夏目提醒（AIRI）」访问提醒事项。'
    case 'undetermined': return '请在系统弹出的框里允许「夏目提醒（AIRI）」访问提醒事项，再说一遍。'
    case 'timeout': return '提醒事项没有回话（超时）。'
    case 'build': return '提醒事项的小程序没编出来，在设置里点「打开日志」查看 extension.log。'
    case 'launch': return '提醒事项的小程序没能启动，在设置里点「打开日志」查看 extension.log。'
    case 'nolist': return '没找到可以放的列表。'
    case 'bad': return '这条提醒看不懂。'
    default: return `提醒事项出错了（${String(error)}）。`
  }
}

export interface ReminderServiceOptions {
  run: RunHelper
  log?: (event: string) => void
  now: () => Date
  config: () => { voiceAdd: boolean, eventMinutes: number, eventAlert: number }
  /** An event was added, or the calendar refused: the watcher of the calendar looks at it again. */
  calendarChanged: () => void
  /** Opens a page of the system settings. */
  openSettings: (pane: string) => void
}

export function createReminderService({ run: helper, log, now, config, calendarChanged, openSettings }: ReminderServiceOptions) {
  const run: RunHelper = async (args, timeout) => {
    try {
      const result = await helper(args, timeout)
      if (!result.ok && (result.error === 'build' || result.error === 'launch'))
        log?.(`reminder.${result.error}-failed`)
      return result
    }
    catch (error) {
      log?.('reminder.launch-failed')
      throw error
    }
  }
  let lists: string[] = []
  let defaultList = ''
  let requestingReminders = false

  /** Only for voice commands. Leave the retry to the user so a grant never writes a reminder. */
  const reminderError = (error: string, detail?: string): string => {
    if (error !== 'denied')
      return error
    if (detail !== 'undetermined') {
      openSettings(REMINDERS_PANE)
      return error
    }
    if (!requestingReminders) {
      requestingReminders = true
      void run(['auth', '--request', '--entity', 'reminders'], AUTH_TIMEOUT_MS)
        .catch(() => {})
        .finally(() => { requestingReminders = false })
    }
    return 'undetermined'
  }

  const readToday = (source: 'voice' | 'refresh', done: Parameters<ReminderService['today']>[0]) => {
    void run(['today'], TIMEOUT_MS).then((result) => {
      if (!result.ok) {
        done(undefined, source === 'voice' ? reminderError(result.error, result.detail) : result.error)
        return
      }
      const { items, lists: names, default: name } = result.data
      lists = Array.isArray(names) ? names.filter((item): item is string => typeof item === 'string') : lists
      defaultList = typeof name === 'string' ? name : defaultList
      done((Array.isArray(items) ? items : []).filter(isRecord).map((item): TodayItem => ({
        ...(typeof item.due === 'number' ? { due: item.due } : {}),
        ...(item.overdue === true ? { overdue: true } : {}),
      })))
    }).catch(() => done(undefined, 'launch'))
  }

  const service: ReminderService = {
    get voiceAdd() {
      return config().voiceAdd
    },
    get defaultList() {
      return defaultList
    },
    lists: () => lists,
    dueText: due => dueText(due, now()),
    errorText,
    today: done => readToday('voice', done),
    add(item, done) {
      const args = ['add', '--title', item.title]
      if (item.due)
        args.push('--due', item.due)
      if (item.list)
        args.push('--list', item.list)
      void run(args, TIMEOUT_MS).then((result) => {
        if (!result.ok)
          done(undefined, reminderError(result.error, result.detail))
        else
          done({ list: typeof result.data.list === 'string' ? result.data.list : '', fellBack: result.data.fellBack === true })
      }).catch(() => done(undefined, 'launch'))
    },
  }

  const clock = (seconds: unknown): { day: string, time: string } => {
    const date = new Date(Number(seconds) * 1000)
    return { day: `${two(date.getMonth() + 1)}-${two(date.getDate())}`, time: `${two(date.getHours())}:${two(date.getMinutes())}` }
  }

  /** `add_event`: DeepSeek picks it and fills the parameters, and the preview shows before it is made. */
  const addEvent: Skill = {
    name: 'add_event',
    label: '建日程',
    description: '在日历里建一个日程：有具体事情、又有时间约束的活动（「明天下午三点开会」「周五晚上七点和朋友吃饭」「下周一上午见导师」）。'
      + '只要到点叫一下、没说事情的用 set_alarm；没有开始时间的待办（「提醒我交报告」「记一下买牛奶」）用 add_reminder。',
    params: {
      title: { type: 'string', description: '事情，简短，不带时间（开会、和朋友吃饭）' },
      start: { type: 'string', description: '开始时间，本地时间 YYYY-MM-DD HH:MM；只说了哪天没说几点就写 YYYY-MM-DD（建全天）' },
      minutes: { type: 'number', description: '多长（分钟），用户没说就不填（默认 60）' },
      location: { type: 'string', description: '地点，没说就不填' },
    },
    required: ['title', 'start'],
    run(args, done) {
      const title = typeof args.title === 'string' ? trimSpace(args.title) : ''
      const start = typeof args.start === 'string' ? args.start : ''
      if (title === '' || !/^\d{4}-\d\d-\d\d(?: \d\d?:\d\d)?$/.test(start)) {
        done(false, '什么时候、什么事？没听清。')
        return
      }
      const { eventMinutes, eventAlert } = config()
      // As `R.addEvent`: any number is taken, also 0. The default is only for what is no number.
      const asked = typeof args.minutes === 'string' && trimSpace(args.minutes) === '' ? Number.NaN : Number(args.minutes ?? Number.NaN)
      const minutes = Math.floor(Number.isFinite(asked) ? asked : eventMinutes)
      const argv = ['addEvent', '--title', title, '--start', start, '--minutes', String(minutes), '--alert', String(Math.floor(eventAlert))]
      if (typeof args.location === 'string' && args.location !== '')
        argv.push('--location', args.location)
      void run(argv, TIMEOUT_MS).then((result) => {
        // Also after an event that could only be written: what may be read is for the watcher to find out.
        if (result.ok || result.error === 'denied')
          calendarChanged()
        if (!result.ok && result.error === 'denied' && result.detail === 'undetermined') {
          // The page of the system settings lists an application only after it asked. So it asks, as the button
          // of the old panel did.
          void run(['auth', '--request', '--entity', 'events'], AUTH_TIMEOUT_MS).then(() => calendarChanged()).catch(() => {})
          done(false, NOT_ASKED_LINE)
          return
        }
        if (!result.ok) {
          if (result.error === 'denied')
            openSettings(CALENDAR_PANE)
          done(false, errorText(result.error === 'denied' ? 'denied-events' : result.error))
          return
        }
        const from = clock(result.data.start)
        const when = result.data.allDay === true ? `${from.day} 全天` : `${from.day} ${from.time}–${clock(result.data.end).time}`
        done(true, `记进日历了：${title} · ${when}`)
      }).catch(() => done(false, errorText('launch')))
    },
  }

  return {
    service,
    skills: [addEvent] as readonly Skill[],
    /** Reads the names of the lists, for DeepSeek. */
    refresh: () => readToday('refresh', () => {}),
  }
}
