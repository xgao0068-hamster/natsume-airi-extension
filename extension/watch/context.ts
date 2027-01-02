/** What a watcher gets, and what it is asked. Each watcher has its own context, so that one failure stops only it. */
import type { AgendaEntity, DeskKeep, DeskQuietReason, DeskRequest, DeskState, MusicEvent, Notice, OsuCue, OsuCursor, OsuScreen, deskEventNames } from '../shared/desk'
import type { HelperResult } from './agenda'
import type { OrcaReply } from '../shared/orca'
import type { BotsKept } from './bots-state'
import type { FileReader, Folders } from './folders'
import type { DrawnMenu } from '../shared/desk-menu'
import type { Helper, HelperKind } from './helpers'
import type { Flags } from './gate'
import type { Ledger } from './ledger'
import type { Morning } from './state'
import type { CalendarEvent, ClaudeEntry, CommandEntry, Lines } from './lines'
import type { MissedEvent, SayOptions, Scheduler } from './say'
import type { DeskConfig } from './settings'
import type { FailEntry } from './observers/notice'
import type { OsuLine, OsuRead } from './osu-log'
import type { StateKey } from './state'
import type { NowPlaying, SenseFact } from './system'

export type AskWhat = 'greet' | 'bed' | 'back' | 'osu'

/** The files of `~/Library/Caches/zhimo-natsume` that the watchers read or write. */
export type CacheName = 'osu-history.json' | 'focus.json' | 'cmd.log' | 'claude.log'

/** What only Hammerspoon knows. */
export interface Facts {
  events?: CalendarEvent[]
  /** Only a sender that bypassed its cache for this bedtime request sets this. */
  freshBed?: boolean
  /** Internal only: the list can change while the greeting or bedtime reminder waits to speak. */
  eventsCurrent?: () => boolean
  /** The words about today that a bedtime line may take. */
  tally?: string
  /** WeChat is in front late at night. */
  wechatChat?: boolean
  /** Events of the calendar that ended while you were in osu!. */
  missed?: string[]
  /** A bedtime line was held back for the summary of osu!. */
  bed?: boolean
}

/** What the watchers of reminders and events get. */
export interface Agenda {
  /** Runs the helper. The callback is not called after the watcher stopped. */
  run: (args: string[], timeoutMs: number, done: (result: HelperResult) => void) => void
  /** The reminders and events that are done with. */
  ledger: Ledger
  /** The sender heard that this watcher is taken over. Until then nothing is said. */
  owned: () => boolean
  /** The permission is there, or is gone. The item is reported as taken only while it is there. */
  ready: (on: boolean) => void
  notify: (notice: Notice) => void
  openLink: (link: string) => void
  log: (event: string, fields: { kind?: string, why?: string }) => void
}

export interface WatchContext {
  agenda: Agenda
  /** Seconds without input. */
  idle: () => number
  /** When a line of this kind was said, here or by the sender. */
  saidAt: (kind: string) => number | undefined
  /** The sender counts the keys, and the typing looks stuck. */
  stuck: () => boolean
  time: Scheduler
  config: () => Readonly<DeskConfig>
  lines: Lines
  state: { get: (key: StateKey) => string | undefined, set: (key: StateKey, value: string) => void }
  flags: () => Flags
  locked: () => boolean
  say: (kind: string, pose: string | undefined, text: string | undefined, options?: SayOptions) => void
  /** `undefined` when nobody answers in time, or Hammerspoon does not run. */
  ask: (what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void, after?: { quit: boolean, wrist: boolean }) => void
  /** Whether this kind of small action was done in the last minute. It notes this one. */
  actRecent: (kind: string) => boolean
  /** A gesture without a line, when nothing forbids it and this kind had none in the last minute. */
  act: (kind: string, pose: string) => boolean
  /** Sets the states that this watcher owns. */
  own: (state: DeskState) => void
  /** Puts a reason to be quiet on her window, or takes it off. */
  quiet: (reason: DeskQuietReason, on: boolean) => void
  /** You hid her. */
  userHidden: () => boolean
  /** An unlock after which she says nothing. */
  unlockedQuiet: () => void
  /** Whether the network has a link, and whether a page on the Internet answers. */
  online: () => boolean
  probe: () => Promise<boolean>
  /** Listens for a beat that holds, and tells `listener` whether it does. Without one: no more. */
  audition: (listener: ((steady: boolean) => void) | undefined) => void
  /** Runs the script of "now playing", and tells `listener` what it says (`undefined`: nothing). Without one: no more. */
  nowPlaying: (listener: ((now: NowPlaying | undefined) => void) | undefined) => void
  /** The facts of the files in the followed folders. */
  files: FileReader
  /** `/usr/bin/open` with these arguments: show a file in Finder, or bring an application to the front. */
  open: (args: string[]) => void
  /** Reads the words of a picture on this Mac, puts them on the clipboard, and answers with their number. */
  ocr: (path: string, callback: (count: number | undefined) => void) => void
  /** A word after your click: it is said without the gate, and does not count for the hour. */
  reply: (kind: string, pose: string, text: string) => void
  cache: { read: (name: CacheName) => string | undefined, write: (name: CacheName, text: string) => void }
  /** The stores of Hammerspoon that are not files. A change is kept here and told to it. */
  kept: { get: () => Readonly<DeskKeep>, set: (patch: DeskKeep) => void }
  /** Whether Hammerspoon runs. */
  connected: () => boolean
  /** Asks Hammerspoon for something that only it has. */
  request: (what: DeskRequest) => void
  /** Puts a question into the chat of AIRI, after your click. It is not sent, and it is not logged. */
  question: (text: string) => void
  /** Tells the other watchers. */
  emit: (name: DeskEventName) => void
  /** The words about today for the end of a bedtime line: from the watcher of the numbers, or what was answered. */
  tally: (answered: string | undefined) => string | undefined
  /** The lines that were held, around the end of a time in osu!. */
  catchUp: {
    pause: (seconds: number) => void
    release: () => void
    sortAfterOsu: (options: { wrist: boolean, summary: boolean }) => { bed?: (said: boolean) => void, missed?: Array<string | MissedEvent> }
  }
  /** The lines of the log of osu! since a place. */
  readOsu: (cursor: OsuCursor | undefined) => OsuRead
  osuRunning: (callback: (running: boolean) => void) => void
  /** Short words only, never a name or a text. */
  log: (event: string, why: string) => void
  /** What the song does. */
  music: (event: MusicEvent) => void
  /** The screen of osu!, and what happened. */
  osu: (state: { screen: OsuScreen, move: boolean, cue?: OsuCue, long?: boolean }) => void
  /** Hammerspoon may not know yet what was taken over, so nothing is to be shown that it may show too. */
  held: () => boolean
  /** Starts a helper of this watcher. The watcher is lost when it cannot be kept running. */
  helper: (kind: HelperKind, line: (line: string) => void) => Helper
  /** Asks `natsume-out-probe` once. */
  probeOutput: (answer: (text: string | undefined) => void) => void
  /** `ready()` of this watcher answers otherwise now: tells what runs again. */
  readyChanged: () => void
  /** You picked this item of the menu bar menu. */
  pick: (id: string) => void
  /** What the line of the morning keeps between two runs. */
  morning: { get: () => Readonly<Morning>, set: (patch: Morning) => void }
  /** Her answer to your hand: no gate, not counted for the hour, and spoken in Japanese. */
  answer: (kind: string, text: string) => void
  /** What she just told you to do, as last known. */
  nagged: () => { sit: boolean, meal: boolean }
  /** 0 to 1. */
  random: () => number
  /** Runs `orca` with these arguments and reads its answer. The callback is not called after the watcher stopped. */
  orca: (args: string[], done: (reply: OrcaReply) => void) => void
  /** What the watcher of the bots keeps between two runs. No title is in it. */
  bots: { get: () => Readonly<BotsKept>, set: (kept: BotsKept) => void }
}

export type DeskEventName = typeof deskEventNames[number]

/** What the sensors report. */
export type Fact
  = | SenseFact
    | { kind: 'focus', on: boolean }
    | { kind: 'osu', line: OsuLine }
    | { kind: 'command', entry: CommandEntry }
    | { kind: 'claude', entry: ClaudeEntry }
    | { kind: 'fail', entry: FailEntry }
    /** The followed folders, once, with what is in them. */
    | { kind: 'folders', folders: Folders }
    /** A file of a followed folder was made, changed, or removed. */
    | { kind: 'file', dir: string, name: string }

export interface Watcher {
  /** It is in place now. What it was built with can set a state from here on: before, `own` does nothing. */
  started?: () => void
  /** `false` while it cannot see yet. It is then not said to run, so Hammerspoon keeps its observer. */
  ready?: () => boolean
  /** Called at each tick of the main layer, which comes each second. */
  pulse?: () => void
  /** The screen was unlocked, or the Mac woke. */
  woke?: () => void
  /** A reason to keep quiet is over: full screen, a quiet application, a study round, a game, or WeChat. */
  freed?: () => void
  /** You asked for access to this data. */
  auth?: (entity: AgendaEntity) => void
  /** A command by voice added to the calendar, or was refused. */
  calendarChanged?: () => void
  /** The sender told what it is done with. */
  ledgerChanged?: () => void
  /** Every 10 seconds, not during a game. `idle` is how long the keyboard and the pointer rest, in seconds. */
  tick?: (idle: number) => void
  /** Another application came to the front. */
  activated?: () => void
  /** A sensor reports. */
  sense?: (fact: Fact) => void
  /** Whether Hammerspoon records you itself now. */
  mic?: (self: boolean) => void
  /** The settings changed. */
  configured?: () => void
  unlockedQuiet?: () => void
  event?: (name: DeskEventName, data?: { minutes?: number }) => void
  gameEnded?: () => void
  /** She just told you something and you have not left since. */
  nagged?: () => boolean
  /** The main layer said how her window is. */
  main?: () => void
  /** The screen was locked, or a reason to keep quiet may have come or gone. */
  flagged?: () => void
  /** Hammerspoon came or went. */
  sender?: () => void
  menu?: (menu: DrawnMenu | undefined) => void
  /** The events of the calendar, for what Hammerspoon is asked while it runs. */
  events?: (done: (events: CalendarEvent[] | undefined, current?: () => boolean) => void, what: Exclude<AskWhat, 'osu'>) => void
  /** WeChat is in front, and the line at bedtime may say so. */
  chatting?: () => boolean
  /** The displays that there are now. */
  screens?: (ids: readonly number[]) => void
  stop?: () => void
}
