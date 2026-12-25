/**
 * The judgements and the files of the summary of osu!, the focus study, and the numbers of the day. The port of
 * the pure parts of `watch/osu.lua`, `watch/study.lua`, and `watch/tally.lua` of `natsume-desktop`. Each time is
 * in seconds since 1970.
 *
 * The files stay where they are and keep their form, so that Hammerspoon reads and writes them as before.
 */
import { clockWord, dayKey, duration } from './lines'

/** A day of the records turns at 4 o'clock. */
export const DAY_TURNS = 4

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0

function json(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '')
  }
  catch {
    return undefined
  }
}

// osu!, the file `osu-history.json` --------------------------------------------------------------------

export const HISTORY_FILE = 'osu-history.json'
export const KEEP_DAYS = 60
/** A play that is shorter than this and did not reach the results is not counted. */
export const MIN_PLAY = 10
/** From this many fails of one map, the summary names it. */
export const SUMMARY_FAILS = 5
export const WRIST = '手腕。'

export interface Play {
  t: number
  secs: number
  passed: boolean
  /** The name of the map, when the log had it. It stays in the file. */
  map?: string
  [other: string]: unknown
}

export interface OsuDay {
  secs: number
  plays: Play[]
  /** Fields that the extension does not know stay as they are. */
  [other: string]: unknown
}

export interface OsuHistory {
  days: Record<string, OsuDay>
}

/** Without a file, or with a broken one, the history is empty. Hammerspoon writes an empty table as `[]`. */
export function parseHistory(text: string | undefined): OsuHistory {
  const value = json(text)
  const days: Record<string, OsuDay> = {}
  if (isRecord(value) && isRecord(value.days)) {
    for (const [day, entry] of Object.entries(value.days)) {
      if (isRecord(entry))
        days[day] = { ...entry, secs: finite(entry.secs), plays: Array.isArray(entry.plays) ? entry.plays.filter(isRecord) as Play[] : [] }
    }
  }
  return { days }
}

export function dayOf(history: OsuHistory, day: string): OsuDay {
  history.days[day] ??= { secs: 0, plays: [] }
  return history.days[day]
}

export function prune(history: OsuHistory, now: number, keep = KEEP_DAYS): void {
  const cut = dayKey(now - (keep - 1) * 86_400, DAY_TURNS)
  for (const day of Object.keys(history.days)) {
    if (day < cut)
      delete history.days[day]
  }
}

/** Adds a play to the day, unless it is too short, or it is there already. It says whether it was added. */
export function recordPlay(history: OsuHistory, day: string, play: { t: number, secs: number, passed: boolean, map?: string }): boolean {
  if (!play.passed && play.secs < MIN_PLAY)
    return false
  // Both sides read the same log: a play that the other side recorded is not recorded twice.
  if (Object.values(history.days).some(entry => entry.plays.some(item => item.t === play.t && item.map === play.map)))
    return false
  dayOf(history, day).plays.push({ t: play.t, secs: play.secs, passed: play.passed, ...(play.map === undefined ? {} : { map: play.map }) })
  return true
}

/** `Artist - Title (mapper) [difficulty]` to `Title`, or `undefined`. */
export function mapTitle(name: string | undefined): string | undefined {
  return name === undefined ? undefined : /^.*? - (.+) \([^()]*\) \[.*\]$/.exec(name)?.[1]
}

export interface SummaryExtra {
  missed?: readonly string[]
  wrist?: boolean
  /** The words that send you to bed. */
  bed?: string
}

/** The one sentence when you are done with osu!. `O.summary`. */
export function summaryLine(day: OsuDay, extra: SummaryExtra = {}): string {
  const count = day.plays.length
  const passed = day.plays.filter(play => play.passed).length
  let out = count > 0 ? `今天 ${count} 首，过了 ${passed} 首，${duration(day.secs)}。` : `今天打了 ${duration(day.secs)}。`
  const fails = new Map<string, number>()
  for (const play of day.plays) {
    if (!play.passed && play.map !== undefined)
      fails.set(play.map, (fails.get(play.map) ?? 0) + 1)
  }
  const worst = [...fails]
    .filter(([map, n]) => n >= SUMMARY_FAILS && mapTitle(map) !== undefined)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]
  if (worst)
    out += `${mapTitle(worst[0])} 那张，明天再说。`
  if (extra.missed && extra.missed.length > 0)
    out += `错过了：${extra.missed.join('、')}。`
  if (extra.wrist)
    out += WRIST
  return out + (extra.bed ?? '')
}

/** `……1 点了。睡。`, `……1:20 了。睡。` */
export function bedWords(now: number): string {
  const clock = clockWord(now)
  return `……${clock}${clock.endsWith('点') ? '' : ' '}了。睡。`
}

// The focus study, the file `focus.json` ---------------------------------------------------------------

export const FOCUS_FILE = 'focus.json'
export const FOCUS_DAYS = 120

export interface FocusRecord {
  date: string
  min: number
  /** When the round was due the first time. It names the record of one round. */
  at?: number
}

export function parseFocus(text: string | undefined): FocusRecord[] {
  const value = json(text)
  return Array.isArray(value) ? value.filter(isRecord) as unknown as FocusRecord[] : []
}

/** Notes a round of `minutes`. A round that went on changes its own record and makes no second one. */
export function addFocus(list: FocusRecord[], now: number, minutes: number, rec: number): FocusRecord[] {
  let hit = false
  for (const record of list) {
    if (record.at === rec) {
      record.min = minutes
      hit = true
    }
  }
  if (!hit)
    list.push({ date: dayKey(now, DAY_TURNS), min: minutes, at: rec })
  const cut = dayKey(now - FOCUS_DAYS * 86_400)
  return list.filter(record => String(record.date) >= cut)
}

// The numbers of the day -------------------------------------------------------------------------------

export interface DayNumbers {
  /** Minutes. */
  focus: number
  claude: number
  cmds: number
  osu: number
  /** Minutes. */
  use: number
}

/** 4 o'clock of the day of `now`. */
export function dayStart(now: number): number {
  const [year, month, day] = dayKey(now, DAY_TURNS).split('-').map(Number)
  return new Date(year!, month! - 1, day!, DAY_TURNS).getTime() / 1000
}

/** How many lines of a log with one JSON value on each line are of today and pass `keep`. */
export function countSince(text: string | undefined, since: number, keep?: (line: string) => boolean): number {
  let count = 0
  for (const line of (text ?? '').split('\n')) {
    const time = /"t":(\d+)/.exec(line)?.[1]
    if (time !== undefined && Number(time) >= since && (!keep || keep(line)))
      count += 1
  }
  return count
}

function numberParts(numbers: DayNumbers): string[] {
  const out: string[] = []
  if (numbers.focus > 0)
    out.push(`专注了 ${Math.floor(numbers.focus)} 分钟`)
  if (numbers.claude > 0)
    out.push(`Claude 做完 ${numbers.claude} 回`)
  if (numbers.cmds > 0)
    out.push(`命令跑完 ${numbers.cmds} 次`)
  if (numbers.osu > 0)
    out.push(`打了 ${numbers.osu} 首`)
  if (numbers.use > 0)
    out.push(`用电脑 ${duration(numbers.use * 60)}`)
  return out
}

/** The two first numbers for the end of the bedtime line, or `undefined`. `L.tallyBed`. */
export function tallyBed(numbers: DayNumbers): string | undefined {
  const parts = numberParts(numbers)
  return parts.length === 0 ? undefined : `今天${parts.slice(0, 2).join('，')}。`
}

// Commands that fail again and again ------------------------------------------------------------------
