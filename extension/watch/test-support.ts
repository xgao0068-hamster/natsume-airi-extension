/** A time and a host that the tests of the watchers move by hand. */
import type { DeskItem } from '../shared/desk'
import type { AgendaLink, AgendaSnapshot, HelperResult } from './agenda'
import type { Fact } from './context'
import type { FileFacts, FileReader } from './folders'
import type { WatchInbound, WatchOutbound } from './messages'
import type { OsuNamedLine } from './osu-log'
import type { Scheduler } from './say'
import type { DeskConfigPatch } from './settings'
import type { Stored } from './state'
import type { NowPlaying } from './system'
import type { HelperKind } from './helpers'
import type { OrcaReply } from '../shared/orca'

import { Japanese } from '../voice/ja'
import { parseSnapshot } from './agenda'
import { Host } from './host'

/** A local time on a day of November 2026, in seconds. The lines read the local time, so no zone is fixed. */
export function at(hour: number, minute = 0, day = 2, second = 0): number {
  return new Date(2026, 10, day, hour, minute, second).getTime() / 1000
}

interface Timer {
  at: number
  order: number
  callback: () => void
}

export class FakeTime implements Scheduler {
  private timers: Timer[] = []
  private order = 0

  constructor(public time = at(10)) {}

  now = (): number => this.time

  after = (seconds: number, callback: () => void): (() => void) => {
    const timer = { at: this.time + Math.max(0, seconds), order: this.order++, callback }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter(item => item !== timer)
    }
  }

  get pending(): number {
    return this.timers.length
  }

  /** Moves forward, and runs what falls due in order. */
  advance(seconds: number): void {
    const target = this.time + seconds
    for (;;) {
      const due = this.timers
        .filter(timer => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.order - b.order)[0]
      if (!due)
        break
      this.timers = this.timers.filter(timer => timer !== due)
      this.time = Math.max(this.time, due.at)
      due.callback()
    }
    this.time = target
  }
}

/** The files of the followed folders, kept in memory. `body` stands for the content. */
export function fakeFiles() {
  const map = new Map<string, FileFacts & { body: string }>()
  let ids = 100
  const reader: FileReader = {
    stat: (path) => {
      const found = map.get(path)
      if (!found)
        return undefined
      const { body: _body, ...facts } = found
      return facts
    },
    digest: path => map.get(path)?.body,
  }
  return {
    map,
    reader,
    /** Writes a file. `fresh`: another file takes its place. Without it the same file is written over. */
    put(path: string, size: number, time: number, fresh = false, fill = 'a') {
      const old = fresh ? undefined : map.get(path)
      map.set(path, { file: true, id: old?.id ?? `1:${++ids}`, born: old?.born ?? time, size, mtime: time, body: `${size}${fill}` })
    },
  }
}

export interface RigOptions {
  now?: number
  items?: DeskItem[]
  state?: Stored['state']
  config?: DeskConfigPatch
  /** What was kept over from a run before. */
  keep?: Stored['keep']
  /** The data files that are there already. */
  cache?: Map<string, string>
  ledger?: Stored['ledger']
  /** What the helper of reminders and calendar answers. */
  agenda?: Partial<FakeAgenda>
  /** What `orca` answers. */
  orca?: (args: string[]) => Promise<OrcaReply>
  /** What was read of the bots in a run before. */
  bots?: Stored['bots']
}

export interface FakeAgenda {
  /** The answer of `auth` for both kinds of data. */
  access: string
  /** The one of the calendar, where it is not the same. */
  eventAccess?: string
  reminders: Array<Record<string, unknown>>
  events: Array<Record<string, unknown>>
  /** A raw reply, including a malformed list. */
  eventData?: Record<string, unknown>
  /** A command that fails, with its error. */
  fails: Record<string, string>
  calls: string[][]
  links: string[]
  /** As the helper does after a change: it sends the lists again, when they are not what it sent. */
  changed: () => void
  /** It sends the lists, changed or not: after a wake, or at the change of the day. */
  push: () => void
  /** The connection ends. Nothing is sent until `push`, as by the helper that is started next. */
  gone: () => void
}

function answer(agenda: FakeAgenda, args: string[]): HelperResult {
  const [command] = args as [string]
  agenda.calls.push(args)
  const error = agenda.fails[command]
  if (error !== undefined)
    return { ok: false, error }
  if (command === 'auth')
    return { ok: true, data: { reminders: agenda.access, events: agenda.access } }
  return { ok: true, data: {} }
}

/** The helper that stays open, in memory. */
function connect(agenda: FakeAgenda, heard: (snapshot: AgendaSnapshot | undefined) => void): AgendaLink {
  const lists = (): string => JSON.stringify({
    access: { reminders: agenda.access, events: agenda.eventAccess ?? agenda.access },
    reminders: agenda.reminders,
    events: agenda.eventData ? agenda.eventData.items : agenda.events,
  })
  let sent: string | undefined
  let down = false
  agenda.push = () => {
    down = false
    sent = lists()
    heard(parseSnapshot(JSON.parse(sent)))
  }
  agenda.changed = () => {
    if (!down && lists() !== sent)
      agenda.push()
  }
  agenda.gone = () => {
    down = true
    heard(undefined)
  }
  agenda.push()
  return {
    // A command that hangs never answers.
    run: async (args) => {
      if (agenda.fails[args[0]!] === 'hang')
        return new Promise<HelperResult>(() => {})
      const result = answer(agenda, args)
      // As the helper: the lists go out again after the reply.
      if (args[0] === 'complete' || args[0] === 'refresh' || args.includes('--request'))
        queueMicrotask(agenda.push)
      return result
    },
    close: () => {},
  }
}

export function rig(options: RigOptions = {}) {
  const time = new FakeTime(options.now ?? at(10))
  const stored: Stored = { state: { ...options.state }, config: { ...options.config }, ...(options.keep ? { keep: structuredClone(options.keep) } : {}), ...(options.ledger ? { ledger: options.ledger } : {}), ...(options.bots ? { bots: structuredClone(options.bots) } : {}) }
  const agenda: FakeAgenda = { access: 'full', reminders: [], events: [], fails: {}, calls: [], links: [], changed: () => {}, push: () => {}, gone: () => {}, ...options.agenda }
  const sent: Array<WatchOutbound & { time: number }> = []
  const net = { online: true, up: true, probes: 0 }
  let saves = 0
  /** The script of "now playing": what it says, who hears it, and how often it was started. */
  const player = {
    now: undefined as NowPlaying | undefined,
    listener: undefined as ((now: NowPlaying | undefined) => void) | undefined,
    starts: 0,
    says(now: NowPlaying | undefined) {
      player.now = now
      player.listener?.(now)
    },
  }
  const files = fakeFiles()
  /** What was given to `open`, and what reading a screenshot answers. */
  const mac = { opened: [] as string[][], read: [] as string[], characters: 12 as number | undefined, copied: [] as string[], copies: true }
  /** The small data files of the watchers, by name. */
  const cache = new Map<string, string>(options.cache)
  /** The lines of the log of osu!, and whether the game runs. */
  const osu = { lines: [] as OsuNamedLine[], running: false }
  /** The helpers that were started, with what was written to them. */
  const helpers: Array<{ kind: HelperKind, sent: string[], stopped: boolean, line: (line: string) => void, gaveUp: () => void }> = []
  /** Who hears whether the beat of a picked application holds, and how often it was asked for or ended. */
  const trial = { listener: undefined as ((steady: boolean) => void) | undefined, asks: 0, ends: 0 }
  /** What `natsume-out-probe` answers next, and how often it was asked. */
  const output = { answer: undefined as string | undefined, asks: 0 }
  const chance = { value: 0.99 }
  const host = new Host({
    time,
    stored,
    save: () => saves += 1,
    japanese: new Japanese(),
    send: message => sent.push({ ...message, time: time.now() }),
    online: () => net.online,
    probe: async () => {
      net.probes += 1
      return net.up
    },
    audition: (listener) => {
      if (listener)
        trial.asks += 1
      else
        trial.ends += 1
      trial.listener = listener
    },
    nowPlaying: (listener) => {
      if (listener && !player.listener) {
        player.starts += 1
        // The first line of a script comes a moment after its start.
        time.after(0.5, () => player.listener?.(player.now))
      }
      player.listener = listener
    },
    files: files.reader,
    open: args => void mac.opened.push(args),
    ocr: async (path) => {
      mac.read.push(path)
      return mac.characters
    },
    cache: { read: name => cache.get(name), write: (name, text) => void cache.set(name, text) },
    readOsu: cursor => ({
      lines: cursor ? osu.lines.slice(cursor.offset) : [],
      cursor: { file: '1.runtime.log', offset: osu.lines.length },
      anew: false,
    }),
    osuRunning: async () => osu.running,
    helper: (kind, line, gaveUp) => {
      const helper = { kind, sent: [] as string[], stopped: false, line, gaveUp }
      helpers.push(helper)
      return {
        send: text => void helper.sent.push(text),
        stop: () => void (helper.stopped = true),
      }
    },
    probeOutput: async () => {
      output.asks += 1
      return output.answer
    },
    random: () => chance.value,
    connectHelper: heard => connect(agenda, heard),
    openLink: link => void agenda.links.push(link),
    ...(options.orca ? { orca: options.orca } : {}),
    copy: async (text) => {
      if (mac.copies)
        mac.copied.push(text)
      return mac.copies
    },
  })
  const handle = (message: WatchInbound): void => {
    // The helper tells a change at once, so a tick never sees what is older.
    if (message.type === 'desk.tick')
      agenda.changed()
    host.handle(message)
  }
  const of = <T extends WatchOutbound['type']>(type: T) => sent.filter((message): message is Extract<WatchOutbound, { type: T }> & { time: number } => message.type === type)
  let idle = 0
  let locked = false
  const self = {
    time,
    host,
    stored,
    sent,
    net,
    player,
    trial,
    files,
    mac,
    cache,
    osu,
    /** You click on her after the newest line that asks for it. */
    click: () => handle({ v: 1, type: 'desk.click', claim: of('desk.say').findLast(line => line.claim !== undefined)!.claim! }),
    helpers,
    output,
    chance,
    /** The newest helper of a kind that still runs. */
    helper: (kind: HelperKind) => helpers.findLast(helper => helper.kind === kind && !helper.stopped),
    /** The items that count as taken, as last told. */
    running: () => of('desk.running').at(-1)?.items,
    menu: (menu: Extract<WatchInbound, { type: 'desk.menu' }>['menu']) => handle({ v: 1, type: 'desk.menu', ...(menu ? { menu } : {}) }),
    screens: (...ids: number[]) => handle({ v: 1, type: 'desk.screens', ids }),
    picks: () => of('desk.pick').map(message => message.id),
    agenda,
    get saves() {
      return saves
    },
    of,
    said: () => of('desk.say'),
    /** A sensor reports. */
    sense: (fact: Fact) => host.sense(fact),
    /** The reasons to be quiet that the watchers asked for, in order: `meeting:true`. */
    quiets: () => of('desk.quiet').map(message => `${message.reason}:${message.on}`),
    acts: () => of('desk.act').map(message => message.pose),
    /** The last states that were told. */
    state: () => {
      const { v: _v, type: _type, time: _time, ...state } = of('desk.state').at(-1)!
      return state
    },
    texts: () => of('desk.say').map(line => line.text),
    /** What the main side says about her own recording: dictation runs, or the microphone is taken. */
    recording: (busy: boolean, mic = false) => handle({ v: 1, type: 'desk.recording', busy, mic }),
    /** WeChat comes to the front, or leaves it. With the `wechat` watcher, she keeps her lines meanwhile. */
    wechat: (front: boolean) => host.sense({ kind: 'front', bundle: front ? 'com.tencent.xinWeChat' : 'com.example.editor' }),
    main: (flags: Partial<Record<'hidden' | 'userHidden' | 'meeting' | 'dnd' | 'game' | 'fullscreen' | 'unseen', boolean>> = {}) =>
      handle({ v: 1, type: 'desk.main', hidden: false, meeting: false, dnd: false, game: false, fullscreen: false, ...flags }),
    system: (event: 'lock' | 'unlock' | 'suspend' | 'resume' | 'power') => handle({ v: 1, type: 'desk.system', event }),
    handle,
    idle(seconds: number, screenLocked = locked) {
      idle = seconds
      locked = screenLocked
      handle({ v: 1, type: 'desk.tick', idle, locked })
    },
    /** Time passes with the idle time growing when you are away, and staying when you work. */
    pass(seconds: number, keep = idle) {
      for (let left = seconds; left > 0; left -= 1) {
        handle({ v: 1, type: 'desk.tick', idle: keep, locked })
        time.advance(Math.min(1, left))
      }
      idle = keep
    },
    /** Locks, is away, and opens the screen again. */
    away(seconds: number) {
      self.system('lock')
      time.advance(seconds)
      self.system('unlock')
    },
  }
  host.handle({ v: 1, type: 'desk.start', items: options.items ?? ['unlock', 'sitting', 'meal', 'battery', 'net'] })
  self.idle(5)
  return self
}
