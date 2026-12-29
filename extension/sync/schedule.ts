/**
 * When the shared settings are synced, and what the settings window says about it: a minute after the start,
 * a minute after the last change of a synced file, every half hour, and when you ask. One run at a time; what
 * comes while it runs is done by one more run after it.
 *
 * With the environment variable `NATSUME_NO_SETTINGS_SYNC` set, nothing is synced and git is not run.
 *
 * A log line has the kind of the result and file names only.
 */
import type { Clock, Logger, TimerHandle } from '../main/ports'
import type { SettingItem } from '../settings/schema'
import type { Choice, OfflineWhy, OffWhy, ShownConflict, StopWhy, SyncResult } from './checkout'

import { errorName, logLine } from '../main/ports'
import { settingItem } from '../settings/schema'
import { PrefsCheckout } from './checkout'
import { LEGACY_NAMES } from './merge'

export const FIRST_MS = 60_000
export const QUIET_MS = 60_000
export const EVERY_MS = 30 * 60_000

const OFF_VARIABLE = 'NATSUME_NO_SETTINGS_SYNC'

/** Any value switches the sync off, so that a wrong value errs on the side of sending nothing. */
export const switchedOff = (env: Readonly<Record<string, string | undefined>>): boolean => (env[OFF_VARIABLE] ?? '') !== ''

type Difference = [before: string, first: string, after: string]

interface ConflictRow {
  id: string
  file: string
  item: string
  mine: string
  theirs: string
  comparison?: { position: number, mine: Difference, theirs: Difference }
}

export interface SyncPanel {
  /** The folder is a checkout that is synced. */
  on: boolean
  busy: boolean
  /** Why it is off, or what was wrong the last time. Empty when all is well. */
  note: string
  /** When it last worked. */
  last: string
  conflicts: ConflictRow[]
}

const OFF: Readonly<Record<OffWhy, string>> = {
  'no-checkout': '没开：设置文件所在的文件夹不是设置检出（怎么建见扩展仓库 docs/settings-sync.md）。',
  'branch': '没开：设置检出不在 prefs 分支上。',
  'upstream': '没开：设置检出的 prefs 分支没有上游。',
  'switch': `没开：环境变量 ${OFF_VARIABLE} 把同步关掉了。`,
}

const STOPPED: Readonly<Record<StopWhy, string>> = {
  'merging': '停下了：设置检出在合并中，先手动处理完。',
  'rebasing': '停下了：设置检出在变基中，先手动处理完。',
  'busy': '停下了：另一个 git 正在用设置检出，或留下了 index.lock。',
  'unknown-state': '停下了：设置检出有没做完的 git 操作。',
  'broken-file': '停下了：{file} 不是合法的 JSON，改好再同步。',
  'broken-remote': '停下了：另一台推上来的 {file} 读不了。',
  'not-a-file': '停下了：{file} 不是普通文件。',
  'outside-settings': '停下了：本机未推送的提交改过同步名单外的文件，请手动处理这些提交后再同步。',
  'remote-removal': '停下了：远端删除或改名了 {file}，请手动确认并处理后再同步。',
  'staged': '停下了：有已暂存的设置改动，请手动处理暂存区后再同步。',
  'local-changes': '停下了：设置检出里别的文件有没提交的改动，会和拉下来的撞上。',
  'unrelated': '停下了：本机和远端的 prefs 没有共同历史。',
  'state-file': '停下了：同步记录（git 目录里的 natsume-sync.json）读不了。',
  'identity': '停下了：这台的 git 还没设名字和邮箱。',
  'git': '停下了：git 出错了。',
}

const OFFLINE: Readonly<Record<OfflineWhy, string>> = {
  'network': '这次没连上，下次再试。',
  'login': '这次没登录上远端，下次再试。',
  'timeout': '这次超时了，下次再试。',
  'rejected': '这次推送被拒，下次再试。',
  'no-remote-branch': '远端还没有 prefs 分支。',
}

export function noteOf(result: SyncResult | undefined): string {
  if (!result || result.state === 'ok')
    return ''
  if (result.state === 'off')
    return OFF[result.why]
  if (result.state === 'offline')
    return OFFLINE[result.why]
  return STOPPED[result.why].replace('{file}', result.file ?? '')
}

/** What the settings window calls the synced files. */
const FILE_NAMES: Readonly<Record<string, string>> = {
  'settings.json': '设置',
  'voice-vocabulary.json': '语音词表',
  'context-menu.json': '快捷轮盘',
  'private-vocab.json': '个人词表',
}

function fileName(file: string): string {
  const now = Object.keys(LEGACY_NAMES).find(name => LEGACY_NAMES[name] === file) ?? file
  return FILE_NAMES[now] ?? file
}

const characters = new Intl.Segmenter('zh', { granularity: 'grapheme' })

function compare(mine: string, theirs: string): Pick<ConflictRow, 'mine' | 'theirs' | 'comparison'> {
  if (mine.length <= 60 && theirs.length <= 60)
    return { mine, theirs }

  const split = (text: string) => Array.from(characters.segment(text), part => part.segment)
  const left = split(mine)
  const right = split(theirs)
  if (left.length <= 60 && right.length <= 60)
    return { mine, theirs }

  let at = 0
  while (at < left.length && left[at] === right[at])
    at++

  const parts = (value: string[]): Difference => [
    value.slice(0, at).join(''), value[at] ?? '', value.slice(at + 1).join(''),
  ]
  // Keep the first difference in view, including when one side ends here.
  const preview = (value: string[]) => {
    if (value.length <= 60)
      return value.join('')
    const start = Math.max(0, at - 20)
    const end = start + (start ? 58 : 59)
    return (start ? '…' : '') + value.slice(start, end).join('') + (end < value.length ? '…' : '')
  }
  return {
    mine: preview(left),
    theirs: preview(right),
    comparison: { position: at + 1, mine: parts(left), theirs: parts(right) },
  }
}

/** A value as the row of its setting has it. `undefined`: it is not of the kind of the setting. */
function worded(setting: SettingItem, value: unknown): string | undefined {
  if (setting.kind === 'bool')
    return typeof value === 'boolean' ? (value ? '开' : '关') : undefined
  if (setting.kind === 'int' || setting.kind === 'num') {
    if (typeof value !== 'number')
      return undefined
    return setting.unit ? `${value} ${setting.unit}` : String(value)
  }
  if (setting.kind === 'map' || typeof value !== 'string')
    return undefined
  if (value === '')
    return '（空）'
  return setting.labels && Object.hasOwn(setting.labels, value) ? setting.labels[value]! : value
}

function shown(file: string, setting: SettingItem | undefined, value: unknown): string {
  if (value === undefined)
    return file === 'settings.json' || file === LEGACY_NAMES['settings.json'] ? '（回到默认）' : '（删掉了）'
  return (setting && worded(setting, value)) ?? JSON.stringify(value)
}

export function conflictRows(conflicts: readonly ShownConflict[]): SyncPanel['conflicts'] {
  return conflicts.map((item) => {
    const inSettings = item.file === 'settings.json' || item.file === LEGACY_NAMES['settings.json']
    // A longer path is an entry inside a table setting: its value is not of the kind of the setting.
    const setting = inSettings && item.path.length === 1 ? settingItem(item.path[0]!) : undefined
    return {
      id: item.id,
      file: fileName(item.file),
      item: setting?.label ?? item.path.join(' › '),
      ...compare(shown(item.file, setting, item.mine), shown(item.file, setting, item.theirs)),
    }
  })
}

export function timeText(at: number | undefined): string {
  if (at === undefined)
    return '还没有'
  const date = new Date(at)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${two(date.getHours())}:${two(date.getMinutes())}`
}

export interface SyncOptions {
  checkout: PrefsCheckout
  clock: Clock
  logger: Logger
  /** What the window shows changed. */
  redraw: () => void
  /** A run wrote these files here. */
  applied: (files: readonly string[]) => void
  /** Switched off on this Mac: no timer, no run, and no look at the checkout. */
  off?: boolean
}

export class SyncSchedule {
  private first: TimerHandle | undefined
  private quiet: TimerHandle | undefined
  private every: TimerHandle | undefined
  private running: Promise<void> | undefined
  private again = false
  private stopped = false
  private result: SyncResult | undefined
  private lastOk: number | undefined
  private conflicts: ShownConflict[] = []
  private told = ''

  constructor(private readonly options: SyncOptions) {
    if (options.off)
      this.result = { state: 'off', why: 'switch' }
  }

  start(): void {
    if (this.options.off) {
      this.log(this.result!)
      this.options.redraw()
      return
    }
    this.first = this.options.clock.setTimeout(() => void this.run(), FIRST_MS)
    this.tick()
    void this.refresh()
  }

  stop(): void {
    this.stopped = true
    for (const timer of [this.first, this.quiet, this.every])
      this.options.clock.clearTimeout(timer)
  }

  /** A synced file changed. The run waits until the changes have stopped for a while. */
  touched(): void {
    if (this.stopped || this.options.off)
      return
    this.options.clock.clearTimeout(this.quiet)
    this.quiet = this.options.clock.setTimeout(() => void this.run(), QUIET_MS)
  }

  run(): Promise<void> {
    if (this.stopped || this.options.off)
      return Promise.resolve()
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.loop().finally(() => {
      this.running = undefined
      this.options.redraw()
    })
    this.options.redraw()
    return this.running
  }

  async choose(id: string, choice: Choice): Promise<void> {
    if (this.options.off)
      return
    try {
      const done = await this.options.checkout.choose(id, choice)
      await this.refresh()
      if (!done)
        return
      if (choice === 'theirs')
        this.options.applied([])
      await this.run()
    }
    catch (error) {
      this.options.logger.warn(logLine('settings-sync-failed', { error: errorName(error) }))
    }
  }

  /** Reads what is held and whether the folder is synced, without a run. */
  async refresh(): Promise<void> {
    if (this.options.off)
      return
    try {
      const view = await this.options.checkout.view()
      this.conflicts = view.conflicts
      this.lastOk = view.lastOk ?? this.lastOk
      if (view.problem)
        this.result = view.problem
      else if (this.result?.state === 'off')
        this.result = undefined
    }
    catch (error) {
      this.options.logger.warn(logLine('settings-sync-failed', { error: errorName(error) }))
    }
    if (!this.stopped)
      this.options.redraw()
  }

  panel(): SyncPanel {
    return {
      on: this.result?.state !== 'off',
      busy: this.running !== undefined,
      note: noteOf(this.result),
      last: timeText(this.lastOk),
      conflicts: conflictRows(this.conflicts),
    }
  }

  private tick(): void {
    this.every = this.options.clock.setTimeout(() => {
      this.tick()
      void this.run()
    }, EVERY_MS)
  }

  private async loop(): Promise<void> {
    do {
      this.again = false
      let result: SyncResult
      try {
        result = await this.options.checkout.sync()
      }
      catch (error) {
        this.options.logger.warn(logLine('settings-sync-failed', { error: errorName(error) }))
        result = { state: 'stopped', why: 'git' }
      }
      this.result = result
      this.log(result)
      await this.refresh()
      if (result.state === 'ok' && result.changed.length > 0 && !this.stopped)
        this.options.applied(result.changed)
    } while (this.again && !this.stopped)
  }

  /** A line when the result is another one than the last time, or files were written. */
  private log(result: SyncResult): void {
    const files = result.state === 'ok' ? result.changed.join(',') : result.state === 'stopped' ? result.file ?? '' : ''
    const line = logLine('settings-sync', {
      state: result.state,
      ...(result.state === 'ok' ? {} : { why: result.why }),
      ...(files === '' ? {} : { files }),
    })
    const written = result.state === 'ok' && result.changed.length > 0
    if (line === this.told && !written)
      return
    this.told = line
    this.options.logger.info(line)
  }
}
