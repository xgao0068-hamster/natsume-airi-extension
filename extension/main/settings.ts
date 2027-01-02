/**
 * The settings, as the main layer sees them (the item `settings` of `moved`).
 *
 * Hammerspoon says where `settings.json` is, and the extension keeps that place in a file of its own, so
 * the window works later without Hammerspoon. From then on this is the only writer of the file, and it
 * gives each change to the parts that read it. Hammerspoon sees the same change with its own file watch.
 *
 * One watch on the folder of the file. When that folder is a checkout of the shared preferences, the changes
 * are synced with the other Macs (`sync/schedule.ts`). No value of a setting is logged, and the place of the
 * file is not logged.
 */
import type { ListenFiles } from '../listen/messages'
import type { SettingsEvent } from '../shared'
import type { KeyName, KeyState, PanelFacts, PanelState } from '../settings/panel'
import type { Get, Run } from '../settings/keys'
import type { SettingsPath, SettingsSource, Values } from '../settings/store'
import type { PreviewSpeed } from '../shared/performances'
import type { UsageView } from '../shared/usage'
import type { Choice } from '../sync/checkout'
import type { Git } from '../sync/git'
import type { DeskConfigPatch } from '../watch/settings'
import type { PreviewChoice, PreviewStatus } from './action-preview'
import type { Clock, Logger } from './ports'

import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { deskConfig, TIERS, tierChange, voiceChoice } from '../settings/apply'
import type { Tier, VoiceChoice } from '../settings/apply'
import { checkSetting } from '../settings/check'
import { keyStored, promptKey, testKey } from '../settings/keys'
import { KEY_SERVICES, lineList, panelState } from '../settings/panel'
import { settingItem, SETTINGS } from '../settings/schema'
import { changeSettings, effective, readSettings } from '../settings/store'
import { PREVIEW_SPEEDS } from '../shared/performances'
import { PrefsCheckout } from '../sync/checkout'
import { LEGACY_NAMES } from '../sync/merge'
import { SyncSchedule } from '../sync/schedule'
import { MENU_FILES } from './menu-items'
import { errorName, logLine } from './ports'
import { SettingsWatch } from './settings-watch'

/** The window of the settings, as `electron-adapter.ts` makes it. */
export interface SettingsWindow {
  push: (state: PanelState) => void
  beatStatus: (status: string) => void
  focus: () => void
  close: () => void
}

export interface SettingsDeps {
  /** The private file of the extension: where `settings.json` is, and what the window remembers. */
  statePath: string
  /** Whether the page of the window was built. */
  checkAssets: () => Promise<boolean>
  createWindow: (handlers: { message: (message: unknown) => void, closed: () => void }) => SettingsWindow
  run: Run
  get: Get
  /** The folder of the spoken lines that are kept, and the folder of the logs. */
  cacheDir: string
  logsDir: string
  /** Asks for an application and gives its bundle id. `undefined`: you cancelled. */
  pickApp: () => Promise<string | undefined>
  /** The folder of the shared preferences. Its `settings.json` is taken while nobody said another place. */
  prefsDir?: string
  /** The sync of the shared preferences. Without it nothing is synced. `off`: it is switched off on this Mac. */
  sync?: { git: (folder: string) => Git, clock: Clock, off?: boolean }
}

/** What the main layer does with a change. */
export interface SettingsActions {
  desk: (config: DeskConfigPatch) => void
  /** All settings, and the words of `context-menu.json` beside them, for the menu of her head. */
  values?: (all: Values) => void
  menuFile?: (text: string | undefined) => void
  voice: (choice: VoiceChoice) => void
  readAnswers?: (on: boolean) => void
  /** Whether the replies of the chat are asked to be Chinese. */
  chineseReplies?: (on: boolean) => void
  size: (scale: number) => void
  hidden: (hidden: boolean) => void
  muted: (muted: boolean) => void
  /** `muted` is absent when nothing here knows the switch: without her voice, until it is chosen here. */
  local: () => { scale: number, muted?: boolean, hidden: boolean }
  /** To Hammerspoon. `false`: it does not listen. */
  publish: (event: SettingsEvent) => boolean
  listening: () => boolean
  /** The settings that listening reads, at each read of the file. */
  listen?: (values: Record<string, boolean | number | string>) => void
  /** What does not match the official app that runs (see `airi-check.ts`). */
  airiProblems?: () => NonNullable<PanelFacts['airiCheck']>
  /** The window was opened. */
  opened?: () => void
  /** The count of use (PRO-1639). */
  usage?: {
    view: () => Promise<UsageView>
    setOn: (on: boolean) => Promise<void>
    clear: () => Promise<void>
  }
  beatStatus?: () => string
  checkBeats?: () => void
  /** The preview of the window. Without it the page says that she cannot be previewed. */
  preview?: {
    play: (id: string, choice: PreviewChoice) => void
    stop: () => void
    loop: (on: boolean) => void
    status: () => PreviewStatus
  }
  /** The rows of the voice page that the listen process gives. */
  listenRows?: () => Record<string, unknown> | undefined
  /** A message of the voice page for the listen process. */
  listenPage?: (message: Record<string, unknown>) => void
}

interface Kept {
  file?: SettingsPath
  hidden?: boolean
  page?: string
  /** The switches of the preview. They are of this Mac, and are not synced. */
  preview?: PreviewChoice
}

/** The messages of the voice page that the listen process answers. */
const LISTEN_MESSAGES: ReadonlySet<string> = new Set(['listenPermission', 'listenDownload', 'listenPage', 'downloadWhisper', 'vpEnroll', 'vpDownload', 'vpCancel', 'vpForget'])
/** The settings that the listen process reads. */
const LISTEN_KEYS: readonly string[] = [...Object.keys(SETTINGS).filter(key => key.startsWith('listen.')), 'reminders.voiceAdd', 'reminders.eventMinutes', 'reminders.eventAlert']

function listenValues(all: Values): Record<string, boolean | number | string> {
  const out: Record<string, boolean | number | string> = {}
  for (const key of LISTEN_KEYS) {
    const value = effective(all, key)
    if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string')
      out[key] = value
  }
  return out
}
const MAX_PATH = 1024

/** Only a file with this name is taken as the settings, so a wrong line cannot make her write another file. */
export function validSettingsPath(path: string, read?: string): boolean {
  const fine = (value: string): boolean => value.length <= MAX_PATH && isAbsolute(value) && !value.includes('\0') && value.endsWith('.json')
  return fine(path) && basename(path) === 'settings.json' && (read === undefined || (fine(read) && dirname(read) === dirname(path)))
}

function parseKept(text: string): Kept {
  try {
    const value = JSON.parse(text) as Kept
    const out: Kept = {}
    if (typeof value.file?.path === 'string' && validSettingsPath(value.file.path, value.file.read))
      out.file = { path: value.file.path, ...(value.file.read === undefined ? {} : { read: value.file.read }) }
    if (typeof value.hidden === 'boolean')
      out.hidden = value.hidden
    if (typeof value.page === 'string' && value.page.length <= 64)
      out.page = value.page
    if (isSpeed(value.preview?.speed) && typeof value.preview.loop === 'boolean')
      out.preview = { speed: value.preview.speed, loop: value.preview.loop }
    return out
  }
  catch {
    return {}
  }
}

/** The names of the words of the voice commands: the one of now, and the one before the rename. */
const VOCABULARY = ['voice-vocabulary.json', LEGACY_NAMES['voice-vocabulary.json']!]
const PRIVATE_VOCABULARY = 'private-vocab.json'

async function menuTextOf(settings: string): Promise<string | undefined> {
  for (const name of MENU_FILES) {
    const text = await readFile(join(dirname(settings), name), 'utf8').catch(() => undefined)
    if (text !== undefined)
      return text
  }
  return undefined
}

/** They are beside the settings, as `core/paths.lua` keeps them. `undefined`: there is no file. */
async function vocabularyOf(settings: string, names = VOCABULARY, inspect = stat): Promise<string | undefined> {
  for (const name of names) {
    const path = join(dirname(settings), name)
    if (path.length <= MAX_PATH && await inspect(path).then(info => info.isFile(), () => false))
      return path
  }
  return undefined
}

async function folderSize(dir: string): Promise<string> {
  let count = 0
  let bytes = 0
  try {
    for (const name of await readdir(dir)) {
      const info = name.startsWith('.') ? undefined : await stat(join(dir, name)).catch(() => undefined)
      if (info?.isFile()) {
        count++
        bytes += info.size
      }
    }
  }
  catch {
    // No folder yet: nothing is kept.
  }
  const size = bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.floor(bytes / 1024)} KB`
  return `${size} · ${count} 句`
}

export class Settings {
  private kept: Kept = {}
  private window: SettingsWindow | undefined
  private watch?: SettingsWatch
  private applied?: Values
  private source: SettingsSource = {}
  private readonly pendingLines = new Map<string, { id: number, value: string | undefined }>()
  /** The reads and writes of the files run one after another, in the order they were asked for. */
  private queue: Promise<unknown> = Promise.resolve()
  private keys: Partial<Record<KeyName, KeyState>> = {}
  private cache = ''
  private lineWrites = { ack: 0, saved: new Map<string, number>() }
  private errors: Record<string, string> = {}
  private disposed = false
  private sync: SyncSchedule | undefined
  private syncFolder: string | undefined

  constructor(
    private readonly deps: SettingsDeps,
    private readonly actions: SettingsActions,
    private readonly logger: Logger,
  ) {}

  /** Only a known absence permits the main layer to use the beat default. */
  async start(): Promise<'absent' | void> {
    try {
      this.kept = parseKept(await readFile(this.deps.statePath, 'utf8'))
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
      this.kept = {}
    }
    if (this.disposed)
      return
    if (!this.kept.file)
      return this.takePrefs()
    this.kept.file.read ??= this.legacyPath(this.kept.file.path)
    if (this.kept.hidden)
      this.actions.hidden(true)
    this.follow()
    await this.idle()
  }

  /** A Mac without Hammerspoon: nobody says where the file is, so the one of the shared preferences is used. */
  private async takePrefs(): Promise<'absent' | void> {
    const folder = this.deps.prefsDir
    if (folder === undefined)
      return // The sender has not supplied a path yet.
    try {
      if (!(await stat(folder)).isDirectory())
        throw new Error('Invalid preferences folder')
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
      this.logger.info(logLine('settings-no-file', { see: 'docs/settings-sync.md' }))
      return 'absent'
    }
    if (this.disposed || this.kept.file)
      return
    this.setFile(join(folder, 'settings.json'))
    await this.idle()
  }

  /** Sync can deliver the old name after startup. Infer it only in the shared folder. */
  private legacyPath(path: string): string | undefined {
    const folder = this.deps.prefsDir
    return folder !== undefined && path === join(folder, 'settings.json') ? join(folder, LEGACY_NAMES['settings.json']!) : undefined
  }

  stop(): void {
    this.disposed = true
    this.watch?.stop()
    this.watch = undefined
    this.sync?.stop()
    this.sync = undefined
    this.syncFolder = undefined
    this.actions.preview?.stop()
    this.window?.close()
    this.window = undefined
  }

  /** The place of the file is known: the window works. */
  get available(): boolean {
    return this.kept.file !== undefined && !this.disposed
  }

  taken(): string[] {
    return this.available ? ['settings'] : []
  }

  /** Without a handoff, only regular files beside the current settings count. Do not follow links out. */
  async listenFiles(): Promise<ListenFiles | undefined> {
    const file = this.kept.file
    if (!file || this.disposed)
      return undefined
    const [vocabulary, own] = await Promise.all([
      vocabularyOf(file.path, VOCABULARY, lstat),
      vocabularyOf(file.path, [PRIVATE_VOCABULARY], lstat),
    ])
    if (this.disposed || file !== this.kept.file)
      return undefined
    const missing = [...(vocabulary ? [] : VOCABULARY), ...(own ? [] : [PRIVATE_VOCABULARY])]
    if (missing.length)
      this.logger.info(logLine('listen-files-missing', { names: missing.join(',') }))
    return vocabulary ? { vocabulary, ...(own ? { private: own } : {}) } : undefined
  }

  /** Hammerspoon says where the file is. */
  setFile(path: string, read?: string): boolean {
    read ??= this.legacyPath(path)
    if (this.disposed || !validSettingsPath(path, read))
      return false
    if (this.kept.file?.path === path && this.kept.file.read === read) {
      this.watch?.resume()
      this.reread()
      return true
    }
    if (path !== this.kept.file?.path) {
      this.applied = undefined
      this.source = {}
      this.pendingLines.clear()
      this.lineWrites.saved.clear()
      this.errors = {}
    }
    this.kept.file = { path, ...(read === undefined ? {} : { read }) }
    this.kept.hidden ??= this.actions.local().hidden
    this.save()
    this.follow()
    return true
  }

  /**
   * Hammerspoon changed a setting, and sends it here to be written. `true`: the line is taken. `false`: it
   * writes the change itself, so a value that does not fit the schema here is not lost.
   */
  change(set: Values, remove: readonly string[] = []): boolean {
    const file = this.kept.file
    const fits = Object.entries(set).every(([key, value]) => {
      const item = settingItem(key)
      return !item || checkSetting(item, value).ok
    })
    if (!file || this.disposed || !fits)
      return false
    this.enqueue(async () => {
      if (file !== this.kept.file || this.disposed)
        return
      const done = await changeSettings(file, set, remove, true, this.source)
      if (!done.ok) {
        this.logger.warn(logLine('settings-refused'))
        return
      }
      if (file === this.kept.file && !this.disposed) {
        this.apply(done.values)
        await this.draw()
      }
    })
    return true
  }

  /**
   * Tells a new subscriber her size, her voice switch, and whether she is shown. These are kept here: a sender
   * that had the settings before does not tell its own again, and takes these.
   */
  tellLocal(): void {
    if (this.available)
      this.actions.publish({ event: 'local', ...this.actions.local() })
  }

  /** Her size, her voice switch, or whether she is shown changed. */
  localChanged(): void {
    if (!this.available)
      return
    const local = this.actions.local()
    if (this.kept.hidden !== local.hidden) {
      this.kept.hidden = local.hidden
      this.save()
    }
    this.actions.publish({ event: 'local', ...local })
    this.push()
  }

  open(): boolean {
    if (!this.available)
      return false
    if (!this.window) {
      this.errors = {}
      this.pendingLines.clear()
      this.lineWrites = { ack: 0, saved: new Map() }
      this.window = this.deps.createWindow({
        message: message => void this.onPage(message).catch(error => this.logger.warn(logLine('settings-page-failed', { error: errorName(error) }))),
        closed: () => {
          this.window = undefined
          // Closed, or gone with its page: nothing is left that could stop a loop.
          this.actions.preview?.stop()
          this.pendingLines.clear()
          this.keys = {}
        },
      })
      this.actions.opened?.()
    }
    this.window.focus()
    return true
  }

  async onPage(message: unknown): Promise<void> {
    if (typeof message !== 'object' || message === null || this.disposed)
      return
    const { type, key, value, name, id, what, line, previous, lineEdit, afterLineEdit } = message as Record<string, unknown>
    switch (type) {
      case 'ready':
        this.watch?.resume()
        this.reread()
        void this.sync?.refresh()
        // The listen process looks at its permissions and models only while a window shows them.
        this.actions.listenPage?.({ type: 'listenPage' })
        await this.lookAround()
        return
      case 'checkBeats':
        if (this.applied && effective(this.applied, 'motion.followBeat'))
          this.actions.checkBeats?.()
        return
      case 'close':
        this.window?.close()
        return
      case 'page':
        if (typeof id === 'string' && id.length <= 64) {
          this.kept.page = id
          this.save()
        }
        return
      case 'set':
        if (key === 'desktop.lineOverrides' && typeof line === 'string' && typeof previous === 'string')
          this.set(key, value, {
            line, previous,
            id: typeof lineEdit === 'number' ? lineEdit : undefined,
            after: typeof afterLineEdit === 'number' ? afterLineEdit : undefined,
          })
        else if (typeof key === 'string')
          this.set(key, value)
        return
      case 'bad': {
        const item = typeof key === 'string' ? settingItem(key) : undefined
        const checked = item && checkSetting(item, value)
        if (typeof key === 'string' && checked && !checked.ok) {
          this.errors[key] = checked.why
          this.push()
        }
        return
      }
      case 'natsume':
        if (key === 'natsume.scale' && typeof value === 'number' && value >= 0.1 && value <= 4)
          this.actions.size(value)
        else if (key === 'natsume.muted' && typeof value === 'boolean')
          this.actions.muted(value)
        else if (key === 'natsume.hidden' && typeof value === 'boolean')
          this.actions.hidden(value)
        else
          return
        this.localChanged()
        return
      case 'testKey':
        if (isKeyName(name)) {
          this.keys[name] = { ...this.keys[name], test: 'testing', note: undefined }
          this.push()
          const test = await testKey(this.deps.run, this.deps.get, name)
          this.keys[name] = { ...this.keys[name], test }
          this.push()
        }
        return
      case 'promptKey':
        if (isKeyName(name)) {
          const done = await promptKey(this.deps.run, name)
          if (!done)
            return
          this.keys[name] = { stored: done.ok || this.keys[name]?.stored, note: done.note, bad: !done.ok }
          if (done.ok)
            this.actions.publish({ event: 'keys' })
          this.push()
        }
        return
      case 'open':
        if (what === 'settings' && this.kept.file)
          await this.deps.run('/usr/bin/open', ['-t', this.kept.file.path])
        else if (what === 'vocab' && this.kept.file) {
          const vocab = await vocabularyOf(this.kept.file.path)
          if (vocab !== undefined)
            await this.deps.run('/usr/bin/open', ['-t', vocab])
        }
        else if (what === 'logs')
          await this.deps.run('/usr/bin/open', [this.deps.logsDir])
        return
      case 'clearCache':
        await rm(this.deps.cacheDir, { recursive: true, force: true })
        await mkdir(this.deps.cacheDir, { recursive: true })
        this.cache = await folderSize(this.deps.cacheDir)
        this.push()
        return
      case 'pickApp': {
        const bundle = await this.deps.pickApp()
        const file = this.kept.file
        const all = bundle && file ? await readSettings(file, this.source) : undefined
        if (bundle && all && file === this.kept.file) {
          const modes = effective(all, 'desktop.appModes') as Record<string, string>
          this.set('desktop.appModes', { [bundle]: 'quiet', ...modes })
        }
        return
      }
      case 'hsPanel':
        this.actions.publish({ event: 'panel' })
        return
      case 'usage': {
        const { act, v } = message as Record<string, unknown>
        const usage = this.actions.usage
        if (act === 'clear')
          await usage?.clear()
        else if (act === 'on' && typeof v === 'boolean')
          await usage?.setOn(v)
        else
          return
        this.push()
        return
      }
      case 'preview':
        this.onPreview(message as Record<string, unknown>)
        return
      // Not waited for: the other messages of the window must not stand behind the network.
      case 'syncNow':
        void this.sync?.run()
        return
      case 'syncChoose': {
        const choice = (message as { choice?: unknown }).choice
        if (typeof id === 'string' && (choice === 'mine' || choice === 'theirs'))
          void this.sync?.choose(id, choice as Choice)
        return
      }
      default:
        if (typeof type === 'string' && LISTEN_MESSAGES.has(type))
          this.actions.listenPage?.(message as Record<string, unknown>)
    }
  }

  private previewChoice(): PreviewChoice {
    return this.kept.preview ?? { speed: 1, loop: false }
  }

  /** The buttons of the preview. */
  private onPreview({ act, name, v }: Record<string, unknown>): void {
    const preview = this.actions.preview
    if (!preview)
      return
    if (act === 'play' && typeof name === 'string') {
      // A page that went may still have a message on its way.
      if (this.window)
        preview.play(name, this.previewChoice())
    }
    else if (act === 'stop') {
      preview.stop()
    }
    else if ((act === 'speed' && isSpeed(v)) || (act === 'loop' && typeof v === 'boolean')) {
      this.kept.preview = { ...this.previewChoice(), [act]: v }
      this.save()
      if (act === 'loop')
        preview.loop(v as boolean)
      this.push()
    }
  }

  /** A choice of the menu of her head, written as a change on the window. */
  choose(key: string, value: unknown): void {
    this.set(key, value)
  }

  /** A change on the window. The step of "how much she says" changes its switches with it. */
  private set(key: string, value: unknown, edit?: { line: string, previous: string, id?: number, after?: number }): void {
    const file = this.kept.file
    if (!file || !settingItem(key))
      return
    // The queue outlives the window. Its submitted edits must still see
    // their own predecessors, even after a new window reuses the numbers.
    const writes = this.lineWrites
    const errors = this.errors
    const set = key === 'desktop.mode' && typeof value === 'string' && Object.hasOwn(TIERS, value)
      ? tierChange(value as Tier)
      : { [key]: value }
    this.enqueue(async () => {
      if (file !== this.kept.file || this.disposed)
        return
      const done = await changeSettings(file, edit ? (current) => {
        // A matching value alone cannot prove that our preceding write succeeded.
        if (edit.after !== undefined && writes.saved.get(edit.line) !== edit.after)
          return undefined
        const map = { ...effective(current, key) as Record<string, string> }
        const row = lineList(map).find(l => l.key === edit.line)
        if (!row || (row.off ? '-' : row.text) !== edit.previous || !value || typeof value !== 'object')
          return undefined
        const text = (value as Record<string, unknown>)[edit.line]
        if (typeof text === 'string')
          map[edit.line] = text
        else if (text === undefined)
          delete map[edit.line]
        else
          return undefined
        return { [key]: map }
      } : set, [], false, this.source)
      if (file !== this.kept.file || this.disposed)
        return
      // Failed comparisons also retire the optimistic value in this window.
      if (edit?.id !== undefined) {
        writes.ack = edit.id
        if (done.ok)
          writes.saved.set(edit.line, edit.id)
        else
          writes.saved.delete(edit.line)
      }
      delete errors[key]
      if (done.ok)
        this.apply(done.values)
      else
        errors[key] = done.why
      if (writes === this.lineWrites && this.window) {
        if (edit) {
          if (done.ok && edit.id !== undefined)
            this.pendingLines.set(edit.line, { id: edit.id, value: lineValue(done.values, edit.line) })
          else
            this.pendingLines.delete(edit.line)
        }
        await this.draw()
      }
    })
  }

  /** Runs a job of another part that writes the files, after what is asked for and before what comes. */
  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job)
    this.queue = done.then(() => undefined, () => undefined)
    return done
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(job).catch(error => this.logger.warn(logLine('settings-failed', { error: errorName(error) })))
  }

  /** For the tests: what was asked for is done. */
  async idle(): Promise<void> {
    let last: unknown
    while (last !== this.queue) {
      last = this.queue
      await last
    }
  }

  /** Never reload the settings or replace an editor for a change in the music. */
  updateBeatStatus(): void {
    if (this.window && this.actions.beatStatus)
      this.window.beatStatus(this.actions.beatStatus())
  }

  /** The rows of another part changed. */
  redraw(): void {
    if (this.window)
      this.push()
  }

  private apply(all: Values): void {
    this.actions.listen?.(listenValues(all))
    this.actions.values?.(all)
    this.actions.desk(deskConfig(all))
    this.actions.voice(voiceChoice(all))
    this.actions.readAnswers?.(effective(all, 'voice.readChat') === true)
    this.actions.chineseReplies?.(effective(all, 'reply.chinese') === true)
    this.applied = all
  }

  /** The sync of the folder of the file. It says by itself when that folder is not a checkout to sync. */
  private syncWith(folder: string): void {
    const deps = this.deps.sync
    if (!deps || folder === this.syncFolder)
      return
    this.sync?.stop()
    this.syncFolder = folder
    this.sync = new SyncSchedule({
      checkout: new PrefsCheckout(folder, deps.git(folder), job => this.exclusive(job)),
      clock: deps.clock,
      logger: this.logger,
      off: deps.off,
      redraw: () => this.redraw(),
      // Choosing a side may also change a word list without naming it.
      applied: files => this.reread({
        refreshListen: !files.length || files.some(name => VOCABULARY.includes(name) || name === PRIVATE_VOCABULARY),
      }),
    })
    this.sync.start()
  }

  /** Gives the file to the parts that read it, and watches its folder for changes of other writers. */
  private follow(): void {
    const file = this.kept.file
    if (!file || this.disposed)
      return
    this.watch?.stop()
    this.watch = new SettingsWatch(file, () => this.reread(), () => this.sync?.touched(), this.logger)
    this.syncWith(dirname(file.path))
    this.reread()
  }

  /** The sender went: the watchers had its config, and take the one of the file again. */
  senderGone(): void {
    if (this.available)
      this.reread({ force: true })
  }

  private reread(options: { force?: boolean, refreshListen?: boolean } = {}): void {
    const file = this.kept.file
    this.enqueue(async () => {
      if (!file || !this.available || file !== this.kept.file)
        return
      const menu = await menuTextOf(file.path)
      if (file !== this.kept.file)
        return
      const all = await this.watch?.read(this.source)
      if (!this.available || file !== this.kept.file)
        return
      this.actions.menuFile?.(menu)
      if (all && (options.force || !isDeepStrictEqual(all, this.applied)))
        this.apply(all)
      else if (options.refreshListen && this.applied)
        this.actions.listen?.(listenValues(this.applied))
      await this.draw({ values: all })
    })
  }

  /** Draws the window again, after what is already asked for. */
  private push(): void {
    this.enqueue(() => this.draw())
  }

  private async draw(snapshot?: { values: Values | undefined }): Promise<void> {
    const owner = this.window
    const file = this.kept.file
    if (!owner || !file)
      return
    const fresh = snapshot ? snapshot.values : await this.watch?.read(this.source)
    if (!fresh && this.pendingLines.size && !Object.keys(this.errors).length)
      return
    const all = fresh ?? this.applied
    if (!all || owner !== this.window || file !== this.kept.file)
      return
    // A page refresh may be the first observation of a missed external edit.
    if (!isDeepStrictEqual(all, this.applied))
      this.apply(all)
    const home = dirname(dirname(this.deps.statePath)).replace(/\/Library\/Application Support$/, '')
    const short = (path: string): string => path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
    const local = this.actions.local()
    const vocab = await vocabularyOf(file.path)
    // A count that cannot be read must not keep the window from being drawn.
    const usage = await this.actions.usage?.view().catch(() => undefined)
    if (owner !== this.window || file !== this.kept.file)
      return
    // Several writes can share one trustworthy read. A stale snapshot can
    // deliver errors, but must not advance the page's lines or edit numbers.
    const lineReceipts: Record<string, number> = {}
    if (fresh) {
      for (const [line, edit] of this.pendingLines) {
        if (lineValue(fresh, line) === edit.value)
          lineReceipts[line] = edit.id
      }
      this.pendingLines.clear()
    }
    owner.push(panelState(all, {
      ...local,
      muted: local.muted ?? false,
      cache: this.cache,
      keys: this.keys,
      files: { settings: short(file.path), logs: short(this.deps.logsDir), ...(vocab === undefined ? {} : { vocab: short(vocab) }) },
      errors: this.errors,
      page: this.kept.page,
      oldPanel: this.actions.listening(),
      beatStatus: this.actions.beatStatus?.(),
      airiCheck: this.actions.airiProblems?.(),
      lineAck: this.pendingLines.size ? null : this.lineWrites.ack,
      lineReceipts,
      listen: this.actions.listenRows?.(),
      sync: this.sync?.panel(),
      usage,
      preview: this.actions.preview && { ...this.previewChoice(), status: this.actions.preview.status() },
    }))
  }

  /** What takes a moment: the keychain entries and the size of the kept lines. */
  private async lookAround(): Promise<void> {
    this.cache = await folderSize(this.deps.cacheDir)
    for (const name of Object.keys(KEY_SERVICES) as KeyName[])
      this.keys[name] = { ...this.keys[name], stored: await keyStored(this.deps.run, name) }
    this.push()
  }

  /** Keeps what the private file holds. */
  private save(): void {
    const text = JSON.stringify(this.kept)
    this.enqueue(async () => {
      await mkdir(dirname(this.deps.statePath), { recursive: true, mode: 0o700 })
      await writeFile(this.deps.statePath, text, { mode: 0o600 })
    })
  }
}

function lineValue(values: Values, line: string): string | undefined {
  return (effective(values, 'desktop.lineOverrides') as Record<string, string>)[line]
}

function isSpeed(value: unknown): value is PreviewSpeed {
  return (PREVIEW_SPEEDS as readonly unknown[]).includes(value)
}

function isKeyName(name: unknown): name is KeyName {
  return typeof name === 'string' && Object.hasOwn(KEY_SERVICES, name)
}
