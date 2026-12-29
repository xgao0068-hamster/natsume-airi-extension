/**
 * Her lines and the judgements that go with them. The port of `natsume-desktop/lines.lua`, for the watchers
 * that moved. Every time is given in seconds since 1970, and read in the local time zone.
 *
 * A line can be changed or switched off (`overrides`, the setting `desktop.lineOverrides`): a new text takes
 * the place of the old one, and `-` means that the line is not said.
 */

/** The keys and texts of `L.LINES` of `lines.lua`. `lines.test.ts` compares the two. */
export const LINE_TABLE: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['greet.hello', '……早。'],
  ['greet.noEvent', '今天没排日程，别睡回去。'],
  ['back', '回来了。'],
  ['back.long', '去了一个多小时。'],
  ['event', '还有 {分钟} 分钟：{日程}。'],
  ['event.link', '⌘空格 回车就能进会议。'],
  ['bedtime', '……都 {时间} 了。'],
  ['bedtime.chat', '……都 {时间} 了。还在聊？'],
  ['sit', '都坐了 {分钟} 分钟了。起来走走？'],
  ['tea.sit', '红茶好了。起来陪我喝一杯？'],
  ['tea.menu', '给，红茶。尝尝？'],
  ['battery.20', '电量 20%。去插电。'],
  ['battery.10', '10% 了，再不插就关机了。'],
  ['battery.ac', '……接上了。'],
  ['net.down', '网断了。'],
  ['net.up', '网好了。'],
  ['meeting.in', '……我先躲开。'],
  ['meeting.out', '开完了？'],
  ['download', '下好了：{文件}。点我一下在访达里打开。'],
  ['download.many', '下好了 {个数} 个。点我一下在访达里打开。'],
  ['shot', '截到了。点我一下，把上面的字认出来。'],
  ['claude.wait', 'Claude 在等你点头：{项目}。'],
  ['claude.done', 'Claude 做完了：{项目}，{时长}。'],
  ['study.start', '……开始了。我在旁边看书。'],
  ['study.more', '嗯。再陪你 {分钟} 分钟。'],
  ['study.done', '{分钟} 分钟到了。做到哪儿了？'],
  ['study.stop', '嗯。'],
  ['study.rested', '休息好了。'],
  ['translate', '要翻译吗？'],
  ['meal.back', '回来了。吃的什么？'],
  ['meal.lunch', '……午饭呢？'],
  ['meal.dinner', '……晚饭呢？'],
  ['out.back', '回来了。{日程}顺利吗？'],
  ['overdue', '『{提醒}』拖了 {天} 天了。'],
  ['days', '……第 {天} 天了。还挺能坚持。'],
  ['notice.late', '……{时间} 了，你连着弄了 {时长}。存一下，剩下的明天再说。'],
  ['notice.lateStuck', '……{时间} 了，又卡着。这会儿转不动很正常，先睡，明天再看。'],
  ['notice.stuck', '……一直报错？点我一下，帮你问问。'],
  ['notice.rough', '还卡着？那就歇五分钟，喝口茶吧。'],
  ['notice.care.tired', '……{哪天}说累。今天好点没？'],
  ['notice.care.upset', '……{哪天}那件烦心事，过去了吗？'],
  ['notice.care.unwell', '……{哪天}说不舒服。现在呢？'],
  ['notice.care.stress', '……{哪天}压力挺大的样子。今天别一口气全扛。'],
  ['notice.care.sleep', '……{哪天}说睡不着。后来睡着了没？'],
])

const DEFAULTS = new Map(LINE_TABLE)
/** The key of a fixed line by its default text. */
const BY_TEXT = new Map(LINE_TABLE.filter(([, text]) => !text.includes('{')).map(([key, text]) => [text, key]))

/** The names of the variables in the lines, as Lua has them. */
const VARIABLES: Readonly<Record<string, string>> = Object.freeze({
  '分钟': 'minutes', '日程': 'schedule', '个数': 'count', '时长': 'duration', '哪天': 'whichDay', '提醒': 'reminder', '天': 'days', '文件': 'file', '项目': 'project',
})

export interface CalendarEvent {
  start: number
  end?: number
  title?: string
  allDay?: boolean
  declined?: boolean
  link?: boolean
  loc?: string
}

/** Only an explicitly empty day gets the no-schedule line. */
export type GreetingSchedule = CalendarEvent | 'empty' | undefined

export interface Weather {
  text?: string
  min?: number
  max?: number
  rain?: number
}

const pad = (value: number): string => String(value).padStart(2, '0')

/** The date of a day, with the day turning at `cut` o'clock. */
export function dayKey(time: number, cut = 0): string {
  const date = new Date((time - cut * 3600) * 1000)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function hm(time: number): string {
  const date = new Date(time * 1000)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function minuteOfDay(time: number): number {
  const date = new Date(time * 1000)
  return date.getHours() * 60 + date.getMinutes()
}

/** `10 点` or `10:30`. */
export function clockWord(time: number): string {
  const date = new Date(time * 1000)
  return date.getMinutes() === 0 ? `${date.getHours()} 点` : `${date.getHours()}:${pad(date.getMinutes())}`
}

/** `00:30` as the minute of the day. Empty or wrong: `undefined`, which means off. */
export function parseHM(text: string): number | undefined {
  const match = /^\s*(\d\d?):(\d\d)\s*$/.exec(text)
  if (!match)
    return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour > 23 || minute > 59 ? undefined : hour * 60 + minute
}

/** Whether the minute is in the time from `bed` to 05:00. */
export function inBedWindow(now: number, bed: number | undefined, end = 5 * 60): boolean {
  if (bed === undefined)
    return false
  const mod = (value: number): number => ((value % 1440) + 1440) % 1440
  return mod(now - bed) < mod(end - bed)
}

/** The first event with a time that has not started yet, before `until`. */
export function firstEvent(events: readonly CalendarEvent[] | undefined, now: number, until?: number): CalendarEvent | undefined {
  let best: CalendarEvent | undefined
  for (const event of events ?? []) {
    if (!event.allDay && !event.declined && event.start > now && (until === undefined || event.start < until) && (!best || event.start < best.start))
      best = event
  }
  return best
}

export function rainy(weather: Weather | undefined): boolean {
  return weather !== undefined && ((weather.text ?? '').includes('雨') || (weather.rain ?? 0) >= 60)
}

export const TEA_FROM = 14 * 60 + 30
export const TEA_TO = 16 * 60 + 30
export const teaTime = (minute: number): boolean => minute >= TEA_FROM && minute < TEA_TO

/** `11:30-13:30` as the two minutes of the day. Empty or wrong: off. */
export function mealRange(text: string): [number, number] | undefined {
  const match = /^\s*(\d\d?:\d\d)\s*(?:-|\u2013|~)\s*(\d\d?:\d\d)\s*$/.exec(text)
  if (!match)
    return undefined
  const from = parseHM(match[1]!)
  const to = parseHM(match[2]!)
  return from === undefined || to === undefined || to <= from ? undefined : [from, to]
}

/** The event that ended while you were away, outside, and not online: the one that ended last. */
export function outEvent(events: readonly CalendarEvent[] | undefined, from: number, to: number): CalendarEvent | undefined {
  let best: CalendarEvent | undefined
  for (const event of events ?? []) {
    const end = event.end
    const place = (event.loc ?? '').toLowerCase()
    if (end === undefined || event.allDay || event.link || end <= from || end > to || place.trim() === '')
      continue
    if (/^\s*https?:\/\//.test(place) || place.includes('zoom.us'))
      continue
    if (!best || end > best.end!)
      best = event
  }
  return best
}

/** A reminder that is overdue since before today, in the words of `L.overduePick`. */
export interface OverduePick { text: string, id: string }

/**
 * The reminder that is late the longest and was brought up less than twice in the last week. `count`: how many
 * are late from before today.
 */
export function overduePick(
  lines: Lines,
  items: readonly { id: string, title: string, due?: number }[],
  now: number,
  said: Readonly<Record<string, readonly number[]>>,
): { count: number, pick?: OverduePick } {
  const midnight = new Date(now * 1000)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime() / 1000
  const late = items.filter(item => item.due !== undefined && item.due < today).sort((a, b) => a.due! - b.due!)
  const next = late.find(item => (Object.hasOwn(said, item.id) ? said[item.id]! : []).filter(time => now - time < 7 * 86400).length < 2)
  if (!next)
    return { count: late.length }
  const days = Math.max(1, Math.floor((today - next.due!) / 86400) + 1)
  let text = lines.t('overdue', { reminder: next.title, days })
  if (text === undefined)
    return { count: late.length }
  if (late.length > 1)
    text += `还有 ${late.length - 1} 件。`
  return { count: late.length, pick: { text, id: next.id } }
}

/** The days on which the days together get a line. */
export const MILESTONES: ReadonlySet<number> = new Set([7, 30, 100, 365])

export const SOLAR_TERMS: Readonly<Record<string, string>> = Object.freeze({
  '2026-02-04': '立春', '2026-05-05': '立夏', '2026-08-07': '立秋', '2026-11-07': '立冬', '2026-12-22': '冬至',
  '2027-02-04': '立春', '2027-05-06': '立夏', '2027-08-08': '立秋', '2027-11-07': '立冬', '2027-12-22': '冬至',
  '2028-02-04': '立春', '2028-05-05': '立夏', '2028-08-07': '立秋', '2028-11-07': '立冬', '2028-12-21': '冬至',
  '2029-02-03': '立春', '2029-05-05': '立夏', '2029-08-07': '立秋', '2029-11-07': '立冬', '2029-12-21': '冬至',
  '2030-02-04': '立春', '2030-05-05': '立夏', '2030-08-07': '立秋', '2030-11-07': '立冬', '2030-12-22': '冬至',
})

/**
 * The words for the end of the greeting: the solar term of today. The first cold and the first heat of the
 * year need the weather, which the extension does not read.
 */
export function season(day: string): string | undefined {
  const term = SOLAR_TERMS[day]
  return term === undefined ? undefined : `今天${term}。`
}

export class Lines {
  overrides: Readonly<Record<string, string>> = {}

  /** The line with its variables filled. `undefined` when it is switched off. */
  t(key: string, variables: Readonly<Record<string, string | number>> = {}): string | undefined {
    const override = Object.hasOwn(this.overrides, key) ? this.overrides[key] : undefined
    if (override === '-')
      return undefined
    const text = override !== undefined && override.trim() !== '' ? override : DEFAULTS.get(key) ?? ''
    return text.replace(/\{(.*?)\}/g, (found, name: string) => {
      const value = variables[VARIABLES[name] ?? name] ?? variables[name]
      return value === undefined ? found : String(value)
    })
  }

  /** A fixed line by its default text: the changed one, or `undefined` when it is off. Other text stays. */
  fix(text: string | undefined): string | undefined {
    const key = text === undefined ? undefined : BY_TEXT.get(text)
    return key === undefined ? text : this.t(key)
  }

  greet(weather: Weather | undefined, event: GreetingSchedule, tail?: string): string {
    const degree = (value: number | undefined): number => Math.floor((value ?? 0) + 0.5)
    let out = this.t('greet.hello') ?? ''
    if (weather?.text)
      out += `今天${weather.text}，${degree(weather.min)}–${degree(weather.max)} 度${rainy(weather) ? '，带伞' : ''}。`
    if (event === undefined)
      return out + (tail ?? '')
    if (event !== 'empty')
      return `${out}第一件事是 ${hm(event.start)} 的${event.title ?? '日程'}。${tail ?? ''}`
    return out + (this.t('greet.noEvent') ?? '') + (tail ?? '')
  }

  back(awaySeconds: number): string | undefined {
    return this.t(awaySeconds >= 3600 ? 'back.long' : 'back')
  }

  outBack(event: CalendarEvent): string | undefined {
    return this.t('out.back', { schedule: event.title ?? '' })
  }

  /** `event`: the first one after the night, or `undefined`. `tally`: the words about today, or `undefined`. */
  bedtime(now: number, event: CalendarEvent | undefined, tally?: string): string | undefined {
    const start = this.t('bedtime', { '时间': hm(now) })
    if (start === undefined)
      return undefined
    const out = start + (tally ?? '')
    if (!event)
      return `${out}早点休息吧。`
    let clock = clockWord(event.start)
    if (!clock.endsWith('点'))
      clock += ' '
    const day = dayKey(now) === dayKey(event.start) ? '今天' : '明天'
    return `${out}${day} ${clock}有${event.title ?? '事'}。早点休息吧。`
  }

  bedtimeChat(now: number): string | undefined {
    return this.t('bedtime.chat', { '时间': hm(now) })
  }

  sit(minutes: number): string | undefined {
    return this.t('sit', { minutes })
  }

  /** The line before an event, `minutes` ahead. */
  event(minutes: number, event: { title?: string, link?: boolean }): string | undefined {
    const text = this.t('event', { minutes, schedule: event.title ?? '日程' })
    if (text === undefined)
      return undefined
    return event.link ? `${text}${this.t('event.link') ?? ''}` : text
  }

  /** It started while she could not say so. */
  eventOn(event: { title?: string, link?: boolean }): string {
    return `${event.title ?? '日程'} 已经开始了。${event.link ? '⌘空格 回车就能进会议。' : ''}`
  }

  battery(which: 10 | 20 | 'ac'): string | undefined {
    return this.t(which === 'ac' ? 'battery.ac' : which === 10 ? 'battery.10' : 'battery.20')
  }

  net(up: boolean): string | undefined {
    return this.t(up ? 'net.up' : 'net.down')
  }

  claudeWait(project: string): string | undefined {
    return this.t('claude.wait', { project: project === '' ? 'Claude' : project })
  }

  claudeDone(project: string, seconds: number | undefined): string | undefined {
    const name = project === '' ? 'Claude' : project
    return seconds === undefined ? `Claude 做完了：${name}。` : this.t('claude.done', { project: name, duration: duration(seconds) })
  }

  /** Several that ended close together become one sentence. */
  claudeDoneMany(list: readonly ClaudeDone[]): string | undefined {
    if (list.length === 1)
      return this.claudeDone(list[0]!.project, list[0]!.seconds)
    return `${NUMERALS[list.length - 1] ?? list.length}个 Claude 都做完了。`
  }

  downloads(names: readonly string[]): string | undefined {
    return names.length === 1 ? this.t('download', { file: names[0]! }) : this.t('download.many', { count: names.length })
  }

  shot(): string | undefined {
    return this.t('shot')
  }
}

/** The word after a click on the line of a screenshot. */
export const ocrLine = (count: number): string => count === 0 ? '没认出字。' : `认出 ${count} 个字，复制好了。`

const NUMERALS = ['一', '两', '三', '四', '五', '六', '七', '八', '九']

/** `45 秒`, `2 分 14 秒`, `1 小时 5 分`. */
export function duration(seconds: number): string {
  const all = Math.max(0, Math.floor(seconds + 0.5))
  if (all < 60)
    return `${all} 秒`
  if (all < 3600) {
    const rest = all % 60 > 0 ? ` ${all % 60} 秒` : ''
    return `${Math.floor(all / 60)} 分${rest}`
  }
  const minutes = Math.floor((all % 3600) / 60)
  const rest = minutes > 0 ? ` ${minutes} 分` : ''
  return `${Math.floor(all / 3600)} 小时${rest}`
}

/** A name from a log line or the disk, cut so that a line stays short. */
export function clip(name: string, max: number): string {
  const units = [...name]
  return units.length > max ? units.slice(0, max).join('') : name
}

/** One command that ended, as `zsh-hook.zsh` writes it. */
export interface CommandEntry {
  cmd: string
  hasArgs: boolean
  seconds: number
  code: number
  app: string
}

/** These stay open or are interactive, and get no word. */
const LONG_RUNNING: ReadonlySet<string> = new Set(['vim', 'nvim', 'vi', 'less', 'more', 'man', 'top', 'htop', 'btop', 'ssh', 'mosh', 'tmux', 'screen', 'claude', 'watch'])
/** These are interactive without arguments. */
const BARE_ONLY: ReadonlySet<string> = new Set(['python', 'python3', 'ipython', 'node', 'irb', 'lua', 'R'])
/** Ctrl-C, and the two ways to suspend. */
const STOPPED_CODES: ReadonlySet<number> = new Set([130, 146, 148])

export type ShellVerdict
  = | { text: string, ok: boolean }
    | { text?: undefined, why: 'none' | 'short' | 'stopped' | 'open' | 'interactive' }

/** The port of `L.shell`: the word for a command that ended, or why there is none. */
export function shellLine(entry: CommandEntry, minSeconds: number): ShellVerdict {
  const words = entry.cmd.split(/\s+/).filter(word => word !== '')
  const first = words[0]?.split('/').pop()
  if (!first)
    return { why: 'none' }
  if (entry.seconds < minSeconds)
    return { why: 'short' }
  if (STOPPED_CODES.has(entry.code))
    return { why: 'stopped' }
  if (LONG_RUNNING.has(first))
    return { why: 'open' }
  if (BARE_ONLY.has(first) && !entry.hasArgs && words.length === 1)
    return { why: 'interactive' }
  const name = clip(first, 60)
  return entry.code === 0
    ? { text: `跑完了：${name}，${duration(entry.seconds)}。`, ok: true }
    : { text: `${name} 没过，退出码 ${entry.code}。`, ok: false }
}

/** One line of `claude.log`, as `claude-hook.sh` writes it. Nothing that Claude said is in it. */
export interface ClaudeEntry {
  t?: number
  ev: 'start' | 'wait' | 'done'
  session: string
  project: string
  app: string
}

export interface ClaudeDone {
  project: string
  seconds: number | undefined
  app: string
}

export interface ClaudeState {
  /** The time at which each session began its turn. */
  starts: Map<string, number>
  /** The last time that each session was said to wait. */
  waited: Map<string, number>
}

export const newClaude = (): ClaudeState => ({ starts: new Map(), waited: new Map() })

/** One session says that it waits at most once in this time. */
export const CLAUDE_WAIT_GAP = 30

export type ClaudeStep
  = | { kind: 'wait', project: string, app: string }
    | ({ kind: 'done' } & ClaudeDone)
    | { kind: 'none', why: 'start' | 'off' | 'watching' | 'said' | 'short' }

/** The port of `L.claudeStep`. `front`: the application of the session is in front, so you see it. */
export function claudeStep(
  state: ClaudeState,
  entry: ClaudeEntry,
  options: { now: number, front: boolean, wait: boolean, minSeconds: number },
): ClaudeStep {
  const { session } = entry
  const none = (why: Extract<ClaudeStep, { kind: 'none' }>['why']): ClaudeStep => ({ kind: 'none', why })
  if (entry.ev === 'start') {
    state.starts.set(session, entry.t ?? options.now)
    return none('start')
  }
  if (entry.ev === 'wait') {
    if (!options.wait)
      return none('off')
    if (options.front)
      return none('watching')
    const last = state.waited.get(session)
    if (last !== undefined && options.now - last < CLAUDE_WAIT_GAP)
      return none('said')
    state.waited.set(session, options.now)
    return { kind: 'wait', project: clip(entry.project, 80), app: entry.app }
  }
  const started = state.starts.get(session)
  state.starts.delete(session)
  state.waited.delete(session)
  if (options.minSeconds <= 0)
    return none('off')
  const seconds = started === undefined ? undefined : (entry.t ?? options.now) - started
  if (seconds !== undefined && seconds < options.minSeconds)
    return none('short')
  if (options.front)
    return none('watching')
  return { kind: 'done', project: clip(entry.project, 80), seconds, app: entry.app }
}

const TEMPORARY = /\.(?:crdownload|download|part|tmp|partial|opdownload)$/

/** A file that is still being downloaded, or a hidden one. */
export const isTemporary = (name: string): boolean => name.startsWith('.') || TEMPORARY.test(name)

const SHOT_PREFIXES = ['截屏', '截图', '屏幕快照', 'Screenshot', 'Screen Shot']
const SHOT_EXTENSIONS = /\.(?:png|jpg|jpeg|heic|tiff)$/i

/** A screenshot of the system. A screen recording is none. */
export const isShot = (name: string): boolean =>
  !name.startsWith('.') && SHOT_EXTENSIONS.test(name) && SHOT_PREFIXES.some(prefix => name.startsWith(prefix))

export const isBeatmap = (path: string): boolean => path.toLowerCase().endsWith('.osz')

/** `2229417 artist - Title [no video].osz` to `Title`. The port of `O.oszName`. */
export function beatmapName(path: string): string {
  let name = (path.split('/').pop() ?? path).replace(/\.osz$/i, '')
  name = name.replace(/\s*\(\d+\)$/, '').replaceAll('_', ' ').replace(/^\d+\s+/, '').replace(/\s*[[(]no video[\])]/i, '')
  return /^.*? - (.+)$/.exec(name)?.[1] ?? name
}

export const beatmapLine = (paths: readonly string[]): string =>
  paths.length === 1 ? `新图：${clip(beatmapName(paths[0]!), 100)}。` : `新图 ${paths.length} 张。`

/** The step that the battery went down over, from `before` to `now` in percent. */
export function batteryCross(before: number | undefined, now: number | undefined): 10 | 20 | undefined {
  if (before === undefined || now === undefined)
    return undefined
  if (before > 10 && now <= 10)
    return 10
  if (before > 20 && now <= 20)
    return 20
  return undefined
}
