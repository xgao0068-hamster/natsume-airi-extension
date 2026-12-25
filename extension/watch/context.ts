/** What a watcher gets, and what it is asked. Each watcher has its own context, so that one failure stops only it. */
import type { DeskQuietReason, DeskState, MusicEvent, OsuCue, OsuScreen, deskEventNames } from '../shared/desk'
import type { FileReader, Folders } from './folders'
import type { DeskMenu } from '../shared/desk-menu'
import type { Helper, HelperKind } from './helpers'
import type { Flags } from './gate'
import type { CalendarEvent, ClaudeEntry, CommandEntry, Lines } from './lines'
import type { SayOptions, Scheduler } from './say'
import type { DeskConfig } from './settings'
import type { OsuLine } from './osu-log'
import type { StateKey } from './state'
import type { NowPlaying, SenseFact } from './system'

export type AskWhat = 'greet' | 'bed' | 'back'

/** What only Hammerspoon knows. */
export interface Facts {
  events?: CalendarEvent[]
  /** The words about today that a bedtime line may take. */
  tally?: string
  /** WeChat is in front late at night. */
  wechatChat?: boolean
}

export interface WatchContext {
  time: Scheduler
  config: () => Readonly<DeskConfig>
  lines: Lines
  state: { get: (key: StateKey) => string | undefined, set: (key: StateKey, value: string) => void }
  flags: () => Flags
  locked: () => boolean
  say: (kind: string, pose: string | undefined, text: string | undefined, options?: SayOptions) => void
  /** `undefined` when nobody answers in time, or Hammerspoon does not run. */
  ask: (what: AskWhat, timeoutSeconds: number, callback: (facts: Facts | undefined) => void) => void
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
  /** The system "now playing". `netease`: also ask whether NetEase plays. `undefined` when it cannot be read. */
  nowPlaying: (netease: boolean, callback: (now: NowPlaying | undefined) => void) => void
  /** The facts of the files in the followed folders. */
  files: FileReader
  /** `/usr/bin/open` with these arguments: show a file in Finder, or bring an application to the front. */
  open: (args: string[]) => void
  /** Reads the words of a picture on this Mac, puts them on the clipboard, and answers with their number. */
  ocr: (path: string, callback: (count: number | undefined) => void) => void
  /** A word after your click: it is said without the gate, and does not count for the hour. */
  reply: (kind: string, pose: string, text: string) => void
  /** Short words only, never a name or a text. */
  log: (event: string, why: string) => void
  /** What the song does. */
  music: (event: MusicEvent) => void
  /** The screen of osu!, and what happened. */
  osu: (state: { screen: OsuScreen, move: boolean, cue?: OsuCue, long?: boolean }) => void
  /** Hammerspoon may not know yet what was taken over, so nothing is to be shown that it may show too. */
  held: () => boolean
  /** Hammerspoon is there. */
  connected: () => boolean
  /** Starts a helper of this watcher. The watcher is lost when it cannot be kept running. */
  helper: (kind: HelperKind, line: (line: string) => void) => Helper
  /** Asks `natsume-out-probe` once. */
  probeOutput: (answer: (text: string | undefined) => void) => void
  /** `ready()` of this watcher answers otherwise now: tells what runs again. */
  readyChanged: () => void
  /** You picked this item of the menu bar menu. */
  pick: (id: string) => void
  /** Her answer to your hand: no gate, not counted for the hour, and spoken in Japanese. */
  answer: (kind: string, text: string) => void
  /** What she just told you to do, as last known. */
  nagged: () => { sit: boolean, meal: boolean }
  /** 0 to 1. */
  random: () => number
}

export type DeskEventName = typeof deskEventNames[number]

/** What the sensors report. */
export type Fact
  = | SenseFact
    | { kind: 'focus', on: boolean }
    | { kind: 'osu', line: OsuLine }
    | { kind: 'command', entry: CommandEntry }
    | { kind: 'claude', entry: ClaudeEntry }
    /** The followed folders, once, with what is in them. */
    | { kind: 'folders', folders: Folders }
    /** A file of a followed folder was made, changed, or removed. */
    | { kind: 'file', dir: string, name: string }

export interface Watcher {
  /** `false` while it cannot see yet. It is then not said to run, so Hammerspoon keeps its observer. */
  ready?: () => boolean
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
  event?: (name: DeskEventName) => void
  gameEnded?: () => void
  /** She just told you something and you have not left since. */
  nagged?: () => boolean
  /** The main layer said how her window is. */
  main?: () => void
  /** Hammerspoon came or went. */
  sender?: () => void
  menu?: (menu: DeskMenu | undefined) => void
  /** The displays that there are now. */
  screens?: (ids: readonly number[]) => void
  stop?: () => void
}
