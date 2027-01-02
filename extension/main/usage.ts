/**
 * How often each feature is used, on this Mac only (PRO-1639). The file has dates, names of a fixed list, and
 * numbers: no text of yours, no application, no address, and no time of day. Nothing is sent anywhere.
 *
 * Counts are kept in memory and added to the file at most once a minute. What is written is the sum of the file
 * and what is new, under a lock, so two processes that run lose nothing of each other. A file that cannot be
 * understood is started anew. No failure here reaches another feature.
 */
import type { Clock, TimerHandle } from './ports'
import type { UsageView } from '../shared/usage'

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

import { RAYCAST_COMMANDS } from '../shared/usage'
import { errorCode } from './ports'

/** The features, by the name in the file, and what the window of the settings calls each. */
const FEATURES = {
  'ask': '问夏目',
  'chat': '打开聊天窗',
  'menu.chat': '右键菜单：和她聊天',
  'menu.size': '右键菜单：大小',
  'menu.home': '右键菜单：回家',
  'menu.quiet': '右键菜单：安静',
  'menu.stay': '右键菜单：待在这里别动',
  'menu.forget': '右键菜单：忘掉记住的位子',
  'menu.greet': '右键菜单：呼出 Raycast 时行礼问好',
  'menu.settings': '右键菜单：设置',
  'menu.hide': '右键菜单：藏起来',
  'raycast.show': 'Raycast：显示夏目',
  'raycast.hide': 'Raycast：藏起夏目',
  'raycast.bigger': 'Raycast：夏目变大',
  'raycast.smaller': 'Raycast：夏目变小',
  'raycast.home': 'Raycast：夏目回家',
  'raycast.say': 'Raycast：夏目说一句',
  'raycast.quiet': 'Raycast：让夏目安静',
  'raycast.unquiet': 'Raycast：让夏目恢复',
  'raycast.shortcut': 'Raycast：运行快捷指令',
  'raycast.settings': 'Raycast：夏目设置',
  'raycast.progress': 'Raycast：后台进度',
  'raycast.leaving': 'Raycast：我要走了',
  'talk': '按住说话',
  'dictation': '听写',
  'wake': '唤醒',
  'pet': '摸头',
  'lift': '拎起',
  'sit': '坐窗口',
  'resize': '改大小',
  'settings': '设置打开',
  'preview': '动作预览',
  'ocr': '识字',
  'focus': '专注',
  'music': '跟着音乐动（分钟）',
} as const

/** The kinds of the lines that she says by herself. Each is counted as said, held for later, and not said. */
const LINES = {
  greet: '早上打招呼',
  back: '回来时说一句',
  outBack: '出门回来',
  todo: '提醒事项',
  event: '日程',
  overdue: '过期的事',
  days: '纪念日子',
  meeting: '开会进出',
  battery: '电量',
  battery10: '电量告急',
  net: '网络断了或好了',
  devices: '耳机和屏幕',
  download: '下载完成',
  osz: '谱面下载',
  shot: '截图',
  shell: '命令跑完',
  claudeDone: 'Claude 做完了',
  claudeWait: 'Claude 等你',
  sit: '久坐',
  tea: '喝茶',
  meal: '饭点',
  bedtime: '催睡',
  late: '熬夜',
  lateStuck: '熬夜又卡住',
  stuck: '卡住了',
  studyDone: '专注结束',
  osuDone: '打完 osu!',
  wrist: '活动手腕',
  hail: '呼出 Raycast 时问好',
  appOpen: '打开应用时说一句',
  botAsk: '后台的事等你定',
  botDone: '后台的事做完了',
} as const

export type Feature = keyof typeof FEATURES
export type LineKind = keyof typeof LINES
export type LineState = 'said' | 'held' | 'skipped'
export type UsageName = Feature | `line.${LineKind}.${LineState}`

export const FEATURE_NAMES = Object.keys(FEATURES) as Feature[]
export const LINE_KINDS = Object.keys(LINES) as LineKind[]
const LINE_STATES: readonly LineState[] = ['said', 'held', 'skipped']
const NAMES: ReadonlySet<string> = new Set<string>([
  ...FEATURE_NAMES,
  ...LINE_KINDS.flatMap(kind => LINE_STATES.map(state => `line.${kind}.${state}`)),
])

export const isLineKind = (kind: string): kind is LineKind => Object.hasOwn(LINES, kind)

const MENU: ReadonlySet<string> = new Set(['chat', 'size', 'home', 'quiet', 'stay', 'forget', 'greet', 'settings', 'hide'])

/** A pick of the menu of her body, by the type of its action. */
export function menuUse(action: string): Feature | undefined {
  return MENU.has(action) ? `menu.${action}` as Feature : undefined
}

export function raycastUse(command: string): Feature | undefined {
  return (RAYCAST_COMMANDS as readonly string[]).includes(command) ? `raycast.${command}` as Feature : undefined
}

/** What a line of the log of the watch process stands for. Only the event and a fixed word are looked at. */
export function watchUse(event: string, kind: string | undefined, why: string | undefined): UsageName | undefined {
  if (event === 'ocr')
    return 'ocr'
  // A start while a round runs only moves its end.
  if (event === 'study-on')
    return why?.startsWith('min=') ? 'focus' : undefined
  if ((event === 'hold' || event === 'skip') && kind !== undefined && isLineKind(kind))
    return `line.${kind}.${event === 'hold' ? 'held' : 'skipped'}`
  return undefined
}

/** What an event of the log of the listen process stands for. */
export function listenUse(event: string, fields: Readonly<Record<string, unknown>> | undefined): Feature | undefined {
  // Dictation too is counted when the words are known, wherever they go then: the field, or the box to paste from.
  if (event === 'recognized')
    return fields?.dictation === true ? 'dictation' : 'talk'
  return event === 'wake.hit' ? 'wake' : undefined
}

export const USAGE_FILE = 'usage.json'
export const SWITCH_FILE = 'usage-switch.json'
const LOCK_FILE = 'usage.lock'
const TEMPORARY = /^\.usage-.*\.tmp$/

export const WRITE_MS = 60_000
export const KEPT_DAYS = 90
export const SHOWN_DAYS = 30
const MAX_COUNT = 999_999
const MAX_BYTES = 1_000_000
const LOCK_STALE_MS = 30_000
const LOCK_TRIES = 40
const LOCK_WAIT_MS = 25

type Days = Map<string, Map<string, number>>
/** `era` goes up with each clear: counts of before it, in another process, are dropped. */
interface Stored { era: number, days: Days }

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The date on this Mac, as `YYYY-MM-DD`. */
export function localDay(ms: number): string {
  const date = new Date(ms)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000)

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT

/** `undefined`: anything in it is not of the file, so none of it is believed. */
export function parseUsage(text: string): Stored | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (!isObject(value) || Object.keys(value).sort().join() !== 'days,era,v' || value.v !== 1 || !isCount(value.era) || !isObject(value.days))
    return undefined
  const days: Days = new Map()
  for (const [day, counts] of Object.entries(value.days)) {
    if (!DAY.test(day) || !Number.isFinite(dayNumber(day)) || !isObject(counts))
      return undefined
    const names = new Map<string, number>()
    for (const [name, count] of Object.entries(counts)) {
      if (!NAMES.has(name) || !isCount(count))
        return undefined
      names.set(name, count)
    }
    days.set(day, names)
  }
  return { era: value.era, days }
}

export function formatUsage({ era, days }: Stored): string {
  const sorted = [...days].sort(([a], [b]) => a.localeCompare(b))
  return `${JSON.stringify({ v: 1, era, days: Object.fromEntries(sorted.map(([day, counts]) => [day, Object.fromEntries(counts)])) })}\n`
}

function add(into: Days, from: Days): void {
  for (const [day, counts] of from) {
    const names = into.get(day) ?? new Map<string, number>()
    for (const [name, count] of counts)
      names.set(name, Math.min(MAX_COUNT, (names.get(name) ?? 0) + count))
    into.set(day, names)
  }
}

/**
 * Drops the days older than `KEPT_DAYS`. A day after today is one of a clock that was wrong or set back: it
 * stays, and when there are too many days the one farthest from today goes first.
 */
function prune(days: Days, today: string): void {
  const now = dayNumber(today)
  for (const day of days.keys()) {
    if (dayNumber(day) <= now - KEPT_DAYS)
      days.delete(day)
  }
  const far = [...days.keys()].sort((a, b) => Math.abs(dayNumber(b) - now) - Math.abs(dayNumber(a) - now))
  for (const day of far.slice(0, Math.max(0, days.size - KEPT_DAYS)))
    days.delete(day)
}

/** The text of a small file of ours. `undefined`: there is none, or it is no file that could be ours. */
async function readOwn(path: string): Promise<string | undefined> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  }
  catch (error) {
    // A link is not followed: the next write puts a file in its place.
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ELOOP')
      return undefined
    throw error
  }
  try {
    const info = await file.stat()
    return info.isFile() && info.size <= MAX_BYTES ? await file.readFile('utf8') : undefined
  }
  finally {
    await file.close()
  }
}

/** Puts a whole file in the place of the old one, or leaves the old one as it is. */
async function replaceOwn(dir: string, name: string, text: string): Promise<void> {
  const temporary = join(dir, `.usage-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      await file.writeFile(text)
    }
    finally {
      await file.close()
    }
    await rename(temporary, join(dir, name))
  }
  catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

export interface UsageOptions {
  /** The folder of the data of the extension. It is not one that is synced. */
  dir: string
  clock: Pick<Clock, 'setTimeout' | 'clearTimeout'>
  /** The time of day in milliseconds. */
  now: () => number
  /** For the tests: a disk that is full. */
  write?: typeof replaceOwn
}

export class Usage {
  private pending: Days = new Map()
  private timer: TimerHandle | undefined
  private on = true
  private era: number | undefined
  /** The switch that could not be written yet. */
  private unsaved = false
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false

  constructor(private readonly options: UsageOptions) {}

  /** Adds to a name of the list, and any other name is not taken. It touches no file and never throws. */
  count(name: string, times = 1): void {
    if (this.disposed || !NAMES.has(name) || !isCount(times) || times === 0)
      return
    // Switched off, nothing is kept. The switch is looked at again later: another process may turn it on.
    if (this.on)
      add(this.pending, new Map([[localDay(this.options.now()), new Map([[name, times]])]]))
    this.arm()
  }

  /** Reads the switch, and which clear the file is of. */
  load(): Promise<void> {
    return this.run(async () => {
      await this.readSwitch()
      this.era = (await this.readStored()).era
    })
  }

  /** Writes what is new now. */
  flush(): Promise<void> {
    return this.run(() => this.write())
  }

  setOn(on: boolean): Promise<void> {
    return this.run(async () => {
      // What was counted while it was on is kept, and what came while it was off is not.
      if (on)
        this.pending = new Map()
      else
        await this.write().catch(() => {})
      this.on = on
      if (!on)
        this.pending = new Map()
      this.unsaved = true
      await this.saveSwitch()
    })
  }

  /** Nothing of the old numbers is left in the folder. */
  clear(): Promise<void> {
    return this.run(() => this.locked(async () => {
      this.pending = new Map()
      const era = Math.min(MAX_COUNT, (await this.readStored()).era + 1)
      this.era = era
      const { dir } = this.options
      for (const name of await readdir(dir)) {
        if (TEMPORARY.test(name))
          await unlink(join(dir, name)).catch(() => {})
      }
      try {
        await (this.options.write ?? replaceOwn)(dir, USAGE_FILE, formatUsage({ era, days: new Map() }))
      }
      catch {
        // A full disk has no room for the new file. Taking the old one away needs none.
        await unlink(join(dir, USAGE_FILE))
        this.era = 0
      }
    }))
  }

  /** The numbers of the last `SHOWN_DAYS`, for the window of the settings. */
  async view(): Promise<UsageView> {
    await this.run(() => this.readSwitch())
    const days: Days = new Map()
    add(days, (await this.readStored().catch(() => ({ era: 0, days: new Map() as Days }))).days)
    add(days, this.pending)
    const today = dayNumber(localDay(this.options.now()))
    const sums = new Map<string, number>()
    for (const [day, counts] of days) {
      const age = today - dayNumber(day)
      if (age < 0 || age >= SHOWN_DAYS)
        continue
      for (const [name, count] of counts)
        sums.set(name, (sums.get(name) ?? 0) + count)
    }
    const used: Array<UsageView['used'][number] & { all: number }> = []
    const unused: string[] = []
    for (const name of FEATURE_NAMES) {
      const n = sums.get(name) ?? 0
      if (n > 0)
        used.push({ label: FEATURES[name], n, all: n })
      else
        unused.push(FEATURES[name])
    }
    for (const kind of LINE_KINDS) {
      const [said, held, skipped] = LINE_STATES.map(state => sums.get(`line.${kind}.${state}`) ?? 0) as [number, number, number]
      const label = `主动说：${LINES[kind]}`
      if (said + held + skipped > 0)
        used.push({ label, n: said, detail: `说了 ${said} · 攒了 ${held} · 没说 ${skipped}`, all: said + held + skipped })
      else
        unused.push(label)
    }
    used.sort((a, b) => b.n - a.n || b.all - a.all)
    return { on: this.on, used: used.map(({ all: _all, ...row }) => row), unused }
  }

  /** Stops counting and writes what is left. */
  dispose(): Promise<void> {
    if (this.disposed)
      return Promise.resolve()
    this.disposed = true
    this.disarm()
    return this.flush().catch(() => {})
  }

  private arm(): void {
    if (this.timer !== undefined || this.disposed)
      return
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => {}).then(() => {
        // What could not be written waits for the next minute.
        if (this.pending.size || this.unsaved)
          this.arm()
      })
    }, WRITE_MS)
  }

  private disarm(): void {
    if (this.timer !== undefined)
      this.options.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job)
    this.queue = done.then(() => undefined, () => undefined)
    return done
  }

  private async readStored(): Promise<Stored> {
    const text = await readOwn(join(this.options.dir, USAGE_FILE))
    return (text === undefined ? undefined : parseUsage(text)) ?? { era: 0, days: new Map() }
  }

  private async readSwitch(): Promise<void> {
    if (this.unsaved)
      return
    const text = await readOwn(join(this.options.dir, SWITCH_FILE)).catch(() => undefined)
    let on = true
    try {
      on = (JSON.parse(text ?? '{}') as { on?: unknown } | null)?.on !== false
    }
    catch {
      // A broken switch is the one of the start: on.
    }
    this.on = on
  }

  private async saveSwitch(): Promise<void> {
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
    await (this.options.write ?? replaceOwn)(this.options.dir, SWITCH_FILE, `${JSON.stringify({ v: 1, on: this.on })}\n`)
    this.unsaved = false
  }

  private async write(): Promise<void> {
    if (this.unsaved)
      await this.saveSwitch()
    await this.readSwitch()
    if (!this.on) {
      this.pending = new Map()
      return
    }
    if (!this.pending.size)
      return
    await this.locked(async () => {
      const stored = await this.readStored()
      if (this.era !== undefined && stored.era > this.era)
        this.pending = new Map()
      this.era = stored.era
      if (!this.pending.size)
        return
      const batch = this.pending
      this.pending = new Map()
      try {
        add(stored.days, batch)
        prune(stored.days, localDay(this.options.now()))
        await (this.options.write ?? replaceOwn)(this.options.dir, USAGE_FILE, formatUsage(stored))
      }
      catch (error) {
        // Counted while this was written, too.
        add(batch, this.pending)
        this.pending = batch
        throw error
      }
    })
  }

  /** One writer at a time, also of another process. A lock that a dead one left is taken away. */
  private async locked<T>(job: () => Promise<T>): Promise<T> {
    const { dir } = this.options
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, LOCK_FILE)
    for (let tries = 0; ; tries++) {
      try {
        await (await open(path, 'wx', 0o600)).close()
        break
      }
      catch (error) {
        if (errorCode(error) !== 'EEXIST' || tries >= LOCK_TRIES)
          throw error
        const info = await stat(path).catch(() => undefined)
        // The time of the file is of the real clock, and so is this.
        if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS)
          await unlink(path).catch(() => {})
        else
          await new Promise(resolve => setTimeout(resolve, LOCK_WAIT_MS))
      }
    }
    try {
      return await job()
    }
    finally {
      await unlink(path).catch(() => {})
    }
  }
}
