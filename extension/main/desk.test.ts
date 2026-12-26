import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { DeskEvent } from '../shared'
import type { MovedItem } from './moved'
import type { DeskOptions } from './desk'
import type { WatchInbound } from '../watch/messages'

import { pickVolume } from '../watch/observers/volume'
import { ARM_MS, CLAIM_MS, Desk, POSE_TRIGGERS, TAP_DELAY_MS, wantedItems } from './desk'
import { FakeClock, MemoryLogger } from './test-support'

const dir = dirname(fileURLToPath(import.meta.url))
const moved = (...items: MovedItem[]) => new Set(items)

describe('which watchers `moved` asks for', () => {
  it('moves the meal and the return only together', () => {
    expect(wantedItems(moved('unlock', 'battery'))).toEqual(['battery'])
    expect(wantedItems(moved('meal', 'net'))).toEqual(['net'])
    expect(wantedItems(moved('net', 'meal', 'unlock'))).toEqual(['unlock', 'meal', 'net'])
    expect(wantedItems(moved('voice', 'app-open'))).toEqual([])
  })
})

describe('the actions of her lines', () => {
  it('has a trigger for every pose of the watchers', async () => {
    const watchers = join(dir, '..', 'watch', 'observers')
    const names = ['unlock', 'sitting', 'meal', 'battery', 'net', 'meeting', 'volume', 'screen', 'shell', 'claude', 'files', 'osu-day', 'study', 'keys', 'reminders', 'calendar']
    const sources = await Promise.all(names.map(name => readFile(join(watchers, `${name}.ts`), 'utf8')))
    const poses = new Set(sources.join('\n').match(/'(?:wave|watch|stretch|tray|pourTea|akimbo|plugRed|plugGreen|netDown|netUp|bow|unmute|mute|screenDim|screenBright|agenda|giggle|download|screenshot|readPaper|copied|success|failure|hourglass|saved|pasted|undoLeft)'/g)!.map(word => word.slice(1, -1)))
    // The names of a volume gesture are put together.
    for (const to of [10, 50, 90]) {
      poses.add(pickVolume({ volume: to - 5 }, { volume: to })!)
      poses.add(pickVolume({ volume: to + 5 }, { volume: to })!)
    }
    expect([...poses].sort()).toEqual(Object.keys(POSE_TRIGGERS).sort())
  })

  it('are those that the thin shell of Hammerspoon plays for the same pose', async () => {
    const shell = await readFile(join(dir, '..', '..', 'hammerspoon', 'plugins', 'natsume', 'thin-shell.lua'), 'utf8')
    const table = (name: string) => Object.fromEntries([...new RegExp(`S\\.${name} = \\{([^}]*)\\}`).exec(shell)![1]!.matchAll(/(\w+) = "(\w+)"/g)].map(match => [match[1], match[2]]))
    // `say.lua` sends her to bed with the kind "idle", which has a table of its own.
    // Hammerspoon has no gesture for a mute of the volume.
    const feedbacks = table('FEEDBACKS')
    // A reaction with no feedback of its own, as after a click, goes by `ACTS`.
    // `agenda` is the `watch` of a reminder or an event, which the extension must tell apart from bed.
    const played = { mute: 'hushed', agenda: feedbacks.watch, ...table('ACTS'), ...feedbacks, ...table('IDLE_FEEDBACKS') }
    for (const [pose, trigger] of Object.entries(POSE_TRIGGERS))
      expect(played[pose], pose).toBe(trigger)
  })
})

describe('a sender that never asks what was taken over', () => {
  it('holds her for a while, and then lets her speak', () => {
    const clock = new FakeClock()
    const sent: WatchInbound[] = []
    let child: { onMessage: (raw: unknown) => void } | undefined
    const desk = new Desk({
      clock,
      logger: new MemoryLogger(),
      moved: moved('voice', 'battery'),
      spawn: (events) => {
        child = events
        return { send: message => sent.push(message), kill: () => {} }
      },
      voiceTaken: () => true,
      readIdle: () => ({ seconds: -1, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: () => {},
      show: () => true,
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
    beat: () => {},
    beatState: () => {},
    })
    desk.start()
    const held = () => sent.filter(message => message.type === 'desk.main').at(-1)
    child!.onMessage({ v: 1, type: 'desk.running', items: ['battery'] })
    expect(desk.taken()).toEqual(['battery'])
    for (let ms = 0; ms < ARM_MS + 2000; ms += 1000) {
      clock.advance(1000)
      child!.onMessage({ v: 1, type: 'desk.heartbeat' })
      if (ms === 0)
        expect(held()).toMatchObject({ held: true })
    }
    expect(held()).toMatchObject({ held: false })
    // The idle time never goes below zero.
    expect(sent.filter(message => message.type === 'desk.tick').at(-1)).toMatchObject({ idle: 0 })
    desk.stop()
    expect(desk.taken()).toEqual([])
  })
})

describe('a line that waits for a click', () => {
  function start() {
    const clock = new FakeClock()
    const sent: WatchInbound[] = []
    const shown: unknown[] = []
    const published: unknown[] = []
    const window = { open: true }
    let child: { onMessage: (raw: unknown) => void, onExit: (reason: string) => void } | undefined
    const desk = new Desk({
      clock,
      logger: new MemoryLogger(),
      moved: moved('voice', 'files', 'shell'),
      spawn: (events) => {
        child = events
        return { send: message => sent.push(message), kill: () => {} }
      },
      voiceTaken: () => true,
      readIdle: () => ({ seconds: 0, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: event => published.push(event),
      show: (line) => {
        if (window.open)
          shown.push(line)
        return window.open
      },
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
      beat: () => {},
      beatState: () => {},
    })
    desk.start()
    const say = (kind: string, extra: { pose?: string, claim?: number, chatRecord?: boolean } = {}) =>
      child!.onMessage({ v: 1, type: 'desk.say', kind, text: '一句', voiced: false, ...extra })
    const clicks = () => sent.filter(message => message.type === 'desk.click')
    /** Time passes while the process lives. */
    const pass = (ms: number) => {
      for (let left = ms; left > 0; left -= 1000) {
        clock.advance(Math.min(1000, left))
        child!.onMessage({ v: 1, type: 'desk.heartbeat' })
      }
    }
    return { pass, desk, say, clicks, shown, published, window, exit: () => child!.onExit('crashed') }
  }

  it('gives Hammerspoon the words for the record of the chat, also of a line that has no pose', () => {
    const t = start()
    // Held during a game and said after it: no pose.
    t.say('studyDone', { chatRecord: true })
    // "You rested" is of the same kind and is not written.
    t.say('studyDone')
    expect(t.published.filter(event => (event as { event: string }).event === 'said')).toEqual([
      { event: 'said', kind: 'studyDone', text: '一句' },
      { event: 'said', kind: 'studyDone' },
    ])
    t.desk.stop()
  })

  it('cheers a focus block that is done, and only looks at the time for another look at the clock (PRO-1351)', () => {
    const t = start()
    t.say('studyDone', { pose: 'watch' })
    t.say('bedtime', { pose: 'watch' })
    expect((t.shown as Array<{ trigger?: string }>).map(line => line.trigger)).toEqual(['focusDone', 'bedtime'])
    t.desk.stop()
  })

  it('takes one click within 8 seconds, and the next one is petting again', () => {
    const t = start()
    expect(t.desk.click()).toBe(false)
    t.say('download', { claim: 3 })
    t.pass(CLAIM_MS)
    expect(t.desk.click()).toBe(true)
    expect(t.clicks()).toEqual([{ v: 1, type: 'desk.click', claim: 3 }])
    expect(t.desk.click()).toBe(false)
    t.desk.stop()
  })

  it('ends with its time, and a newer line takes its place', () => {
    const t = start()
    t.say('download', { claim: 1 })
    t.pass(CLAIM_MS + TAP_DELAY_MS + 1)
    expect(t.desk.click()).toBe(false)
    t.say('download', { claim: 2 })
    t.say('shot', { claim: 3 })
    expect(t.desk.click()).toBe(true)
    expect(t.clicks()).toEqual([{ v: 1, type: 'desk.click', claim: 3 }])
    t.desk.stop()
  })

  it('does not wait for a click on a line that was not shown, or after the process is gone', () => {
    const t = start()
    t.window.open = false
    t.say('download', { claim: 1 })
    expect(t.desk.click()).toBe(false)
    t.window.open = true
    t.say('download', { claim: 2 })
    t.exit()
    expect(t.desk.click()).toBe(false)
    t.desk.stop()
  })

  it('does not count the answer to a click as a line of hers, and laughs at a command that went well', () => {
    const t = start()
    t.say('ocr', { pose: 'copied' })
    expect(t.published).toEqual([])
    t.say('shell', { pose: 'giggle' })
    expect(t.published).toEqual([{ event: 'said', kind: 'shell' }])
    expect(t.shown.at(-1)).toMatchObject({ trigger: 'commandSucceeded', face: 'smile' })
    t.desk.stop()
  })
})

describe('reminders, events, and what she notices (PRO-1329)', () => {
  function watching(options: Partial<DeskOptions> = {}) {
    const clock = new FakeClock()
    const sent: WatchInbound[] = []
    const published: DeskEvent[] = []
    let child: { onMessage: (raw: unknown) => void } | undefined
    const desk = new Desk({
      clock,
      logger: new MemoryLogger(),
      moved: moved('voice', 'choice', 'reminders', 'calendar', 'notice'),
      spawn: (events) => {
        child = events
        return { send: message => sent.push(message), kill: () => {} }
      },
      voiceTaken: () => true,
      readIdle: () => ({ seconds: 5, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: event => published.push(event),
      show: () => true,
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
      beat: () => {},
      beatState: () => {},
      ...options,
    })
    desk.start()
    const from = (message: object): void => child!.onMessage({ v: 1, ...message })
    const pass = (ms: number): void => {
      for (let left = ms; left > 0; left -= 1000) {
        clock.advance(1000)
        from({ type: 'desk.heartbeat' })
      }
    }
    const told = () => sent.flatMap(message => message.type === 'desk.told' ? [message.items] : [])
    return { desk, sent, published, from, pass, told }
  }

  const card = { ticket: 4, items: [{ id: 'done', label: '完成' }], ttlMs: 60_000 }
  const line = { type: 'desk.say', kind: 'todo', pose: 'agenda', text: '到点了：交报告', voiced: true, card, fallback: { title: '到点了', body: '交报告', reminders: true } }

  it('takes reminders and events only with the card', () => {
    expect(wantedItems(moved('reminders', 'calendar', 'notice'))).toEqual(['notice'])
    expect(wantedItems(moved('choice', 'reminders', 'calendar', 'notice'))).toEqual(['reminders', 'calendar', 'notice'])
  })

  it('counts the keys only together with what reads them (PRO-1340)', () => {
    expect(wantedItems(moved('typing'))).toEqual([])
    expect(wantedItems(moved('typing', 'notice'))).toEqual(['typing', 'notice'])
  })

  it('passes the question of a click to the chat, and not to the sender', () => {
    const questions: string[] = []
    const t = watching({ question: text => questions.push(text) })
    t.from({ type: 'desk.question', text: '一个问题' })
    expect(questions).toEqual(['一个问题'])
    expect(t.published).toEqual([])
    t.desk.stop()
  })

  it('tells the watch process once that the sender heard of an item', () => {
    const t = watching()
    t.from({ type: 'desk.running', items: ['reminders'] })
    expect(t.told()).toEqual([])
    t.desk.told(['voice', 'reminders'])
    t.desk.told(['voice', 'reminders'])
    expect(t.told()).toEqual([['reminders']])
    // It is told anew when it comes back.
    t.from({ type: 'desk.running', items: [] })
    t.from({ type: 'desk.running', items: ['reminders'] })
    t.desk.told(['reminders'])
    expect(t.told()).toEqual([['reminders'], ['reminders']])
    t.desk.stop()
  })

  it('tells it after a while when no sender asks', () => {
    const t = watching()
    t.from({ type: 'desk.running', items: ['notice'] })
    t.pass(ARM_MS - 1000)
    expect(t.told()).toEqual([])
    t.pass(2000)
    expect(t.told()).toEqual([['notice']])
    t.desk.stop()
  })

  it('puts the card under a line that was shown', () => {
    const cards: unknown[] = []
    const notices: unknown[] = []
    const t = watching({ card: (ticket, offer) => cards.push([ticket, offer]), notify: notice => notices.push(notice) })
    t.from(line)
    expect(cards).toEqual([[4, { items: card.items, ttlMs: 60_000 }]])
    expect(notices).toEqual([])
    t.desk.pick(4, 'done')
    expect(t.sent.at(-1)).toEqual({ v: 1, type: 'desk.choose', ticket: 4, id: 'done' })
    t.desk.stop()
  })

  it('sends a notification for a line that her window cannot show', () => {
    const cards: unknown[] = []
    const notices: unknown[] = []
    const t = watching({ show: () => false, card: ticket => cards.push(ticket), notify: notice => notices.push(notice) })
    t.from(line)
    t.from({ type: 'desk.notify', title: '提醒事项', body: '没标上' })
    expect(cards).toEqual([])
    expect(notices).toEqual([line.fallback, { title: '提醒事项', body: '没标上' }])
    expect(t.published).toEqual([])
    t.desk.stop()
  })

  it('passes the done list and the request for access both ways', () => {
    const t = watching()
    const entries = [{ h: '2b0dee9d', t: 100 }]
    t.from({ type: 'desk.reminded', entries })
    expect(t.published).toEqual([{ event: 'reminded', h: '2b0dee9d', t: 100 }])
    t.desk.command({ v: 1, type: 'desk-reminded', entries })
    expect(t.sent.at(-1)).toEqual({ v: 1, type: 'desk.reminded', entries })
    t.desk.command({ v: 1, type: 'events-auth', entity: 'events' })
    expect(t.sent.at(-1)).toEqual({ v: 1, type: 'desk.auth', entity: 'events' })
    t.desk.stop()
  })
})

describe('the displays', () => {
  it('are told to the watch process at the start and after each change', () => {
    const sent: WatchInbound[] = []
    let change: ((ids: number[]) => void) | undefined
    let watching = false
    const desk = new Desk({
      clock: new FakeClock(),
      logger: new MemoryLogger(),
      moved: moved('voice', 'output'),
      spawn: () => ({ send: message => sent.push(message), kill: () => {} }),
      voiceTaken: () => true,
      readIdle: () => ({ seconds: 0, locked: false }),
      window: () => ({ hidden: false, userHidden: false, meeting: false, dnd: false, game: false, fullscreen: false }),
      publish: () => {},
      show: () => true,
      quiet: () => {},
      meeting: () => {},
      act: () => {},
      music: () => {},
      osu: () => {},
      beat: () => {},
      beatState: () => {},
      watchScreens: (callback) => {
        watching = true
        change = callback
        callback([1])
        return () => watching = false
      },
    })
    desk.start()
    change!([1, 2])
    expect(sent.filter(message => message.type === 'desk.screens')).toEqual([
      { v: 1, type: 'desk.screens', ids: [1] },
      { v: 1, type: 'desk.screens', ids: [1, 2] },
    ])
    desk.stop()
    expect(watching).toBe(false)
  })
})
