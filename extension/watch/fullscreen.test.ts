/**
 * Full screen does not swallow a line: each kind is said, kept, or sent as a notification. The table is the
 * one of `fullscreen.ts`.
 */
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { Notice } from '../shared/desk'
import type { Flags } from './gate'
import type { SayOptions, Spoken } from './say'

import { agendaRig, todo } from './agenda-test-support'
import { FULLSCREEN_KEEP, URGENT } from './fullscreen'
import { Gate, KEEP } from './gate'
import { Lines } from './lines'
import { Speaker } from './say'
import { at, FakeTime, rig } from './test-support'

const BUBBLE_OR_NOTIFY = ['event', 'todo']
const BUBBLE = ['battery10', 'claudeWait', 'studyDone', 'bedtime']
const KEPT = [
  'greet', 'meal', 'sit', 'care', 'days', 'overdue', 'late', 'lateStuck', 'stuck', 'back', 'outBack', 'battery',
  'net', 'devices', 'claudeDone', 'shell', 'download', 'osz', 'shot', 'osuDone', 'wrist', 'wechatBacklog',
  'wechatReport', 'meeting',
]
/** Their watcher keeps them and tries again: the speaker never does. */
const OWN = ['botAsk', 'botDone']
/** Of those, the ones that may be a bubble in full screen. */
const OWN_BUBBLE = ['botAsk']
/** You asked for these: they do not go by the gate. */
const ASKED = ['studyStart', 'studyMore', 'studyStop', 'tea', 'touch', 'ocr']

const NOTICE: Notice = { title: '日程提醒', body: '组会' }

function speaker(start: Flags = { fullscreen: true, fullscreenBubble: true }) {
  const time = new FakeTime(at(10))
  const flags: Flags = { ...start }
  const said: Spoken[] = []
  const notices: Notice[] = []
  const log: string[] = []
  const way = new Speaker({
    time,
    gate: new Gate(3),
    lines: new Lines(),
    flags: () => flags,
    speak: () => true,
    emit: line => void said.push(line),
    notify: notice => void notices.push(notice),
    log: (event, fields) => void log.push([event, fields.kind, fields.why].filter(Boolean).join(' ')),
  })
  const say = (kind: string, options: SayOptions = {}): void => way.say(kind, undefined, `${kind}.`, options)
  /** As the host does it at the end of full screen. */
  const leave = (seconds = 5): void => {
    flags.fullscreen = false
    way.flush()
    time.advance(seconds)
  }
  const kinds = (): string[] => said.map(line => line.kind)
  return { time, way, flags, said, notices, log, say, leave, kinds }
}

const card = () => ({ items: [{ id: 'skip', label: '略过' }], ttlMs: 1000, pick: () => {} })

describe('the table of what goes where', () => {
  it('has each kind that a watcher says', async () => {
    const folder = join(dirname(fileURLToPath(import.meta.url)), 'observers')
    const found = new Set<string>()
    const computed: string[] = []
    for (const name of await readdir(folder)) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts'))
        continue
      const code = await readFile(join(folder, name), 'utf8')
      for (const [, first] of code.matchAll(/ctx\.(?:say|answer|reply)\(\s*([^,]+),/g)) {
        const literals = [...first!.matchAll(/'(\w+)'/g)].map(match => match[1]!)
        if (literals.length === 0)
          computed.push(`${name}:${first}`)
        for (const literal of literals)
          found.add(literal)
      }
    }
    // The one kind that is computed: `late` or `lateStuck`.
    expect(computed).toEqual(['notice.ts:which'])
    const table = new Set([...BUBBLE_OR_NOTIFY, ...BUBBLE, ...KEPT, ...OWN, ...ASKED])
    expect([...found].filter(kind => !table.has(kind))).toEqual([])
  })

  it('is the one of the code', () => {
    expect([...URGENT].sort()).toEqual([...BUBBLE_OR_NOTIFY, ...BUBBLE, ...OWN_BUBBLE].sort())
    // Else one item would be said twice.
    expect(OWN.filter(kind => KEEP[kind] !== undefined || FULLSCREEN_KEEP[kind] !== undefined)).toEqual([])
    expect(KEPT.filter(kind => KEEP[kind] === undefined && FULLSCREEN_KEEP[kind] === undefined)).toEqual([])
  })

  it.each([...BUBBLE_OR_NOTIFY, ...BUBBLE])('%s: a bubble without sound or card, that clicks go through', (kind) => {
    const t = speaker()
    t.say(kind, { voiced: true, japanese: 'はい。', card })
    expect(t.said).toMatchObject([{ kind, voiced: false, through: true }])
    expect(t.said[0]!.japanese).toBeUndefined()
    expect(t.said[0]!.card).toBeUndefined()
    expect(t.way.held).toBe(0)
  })

  it.each(KEPT)('%s: kept, and said after full screen', (kind) => {
    const t = speaker()
    t.say(kind)
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    expect(t.log).toEqual([`hold ${kind} fullscreen`])
    t.leave()
    expect(t.kinds()).toEqual([kind])
    expect(t.said[0]!.through).toBeUndefined()
  })

  it.each([...BUBBLE_OR_NOTIFY, ...BUBBLE])('%s: kept too with the switch off', (kind) => {
    const t = speaker({ fullscreen: true })
    // An event is kept until it is over, so it says when.
    t.say(kind, { expire: at(11) })
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    t.leave()
    expect(t.kinds()).toEqual([kind])
  })

  it('botAsk: a bubble without sound, and never held by the speaker', () => {
    const t = speaker()
    t.say('botAsk', { voiced: true, japanese: 'はい。' })
    expect(t.said).toMatchObject([{ kind: 'botAsk', voiced: false, through: true }])
    expect(t.said[0]!.japanese).toBeUndefined()
    expect(t.way.held).toBe(0)
  })

  it.each([['botDone', {}], ['botAsk', { unseen: true }], ['botAsk', { fullscreenBubble: false }]] as const)('%s %o: refused and left to its watcher, which is told so', (kind, flags) => {
    const t = speaker({ fullscreen: true, fullscreenBubble: true, ...flags })
    const done: boolean[] = []
    t.say(kind, { done: said => void done.push(said) })
    t.leave(60)
    expect(done).toEqual([false])
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(0)
    expect(t.log).toEqual([`skip ${kind} ${'unseen' in flags ? 'unseen' : 'fullscreen'}`])
  })

  it.each([['botDone', {}], ['botAsk', { unseen: true }]] as const)('%s %o: logs nothing when its watcher tries it again', (kind, flags) => {
    const t = speaker({ fullscreen: true, fullscreenBubble: true, ...flags })
    t.say(kind, { again: true })
    t.time.advance(10)
    expect(t.log).toEqual([])
  })

  it('leaves what you asked for as it is', () => {
    const t = speaker()
    t.say('studyStart', { force: true, voiced: true })
    expect(t.said).toMatchObject([{ kind: 'studyStart', voiced: true }])
    expect(t.said[0]!.through).toBeUndefined()
  })

  it('does not keep a line that is only for its moment, and logs it', () => {
    const t = speaker()
    t.say('meeting', { momentary: true })
    expect(t.way.held).toBe(0)
    expect(t.log).toEqual(['skip meeting fullscreen'])
  })
})

describe('when she cannot be seen over the full-screen window', () => {
  const unseen: Flags = { fullscreen: true, fullscreenBubble: true, unseen: true }

  it('sends the notification of a line that has one, and no bubble later', () => {
    const t = speaker(unseen)
    const done: boolean[] = []
    t.say('event', { fallback: () => NOTICE, done: said => void done.push(said) })
    expect(t.said).toEqual([])
    expect(t.notices).toEqual([NOTICE])
    expect(done).toEqual([true])
    t.leave(60)
    expect(t.said).toEqual([])
    expect(t.notices).toHaveLength(1)
  })

  it('keeps a line without one until she can be seen, and does not count it as said', () => {
    const t = speaker(unseen)
    const done: boolean[] = []
    t.say('battery10', { done: said => void done.push(said) })
    expect(done).toEqual([false])
    expect(t.way.held).toBe(1)
    t.way.flush()
    t.time.advance(10)
    expect(t.said).toEqual([])
    t.flags.unseen = false
    t.way.flush()
    t.time.advance(5)
    expect(t.said).toMatchObject([{ kind: 'battery10', voiced: false, through: true }])
  })
})

describe('after full screen', () => {
  it('says two, rests, then says the next, one after the other', () => {
    const t = speaker()
    for (const kind of ['back', 'shell', 'download'])
      t.say(kind)
    t.leave(10)
    expect(t.kinds()).toEqual(['back', 'shell'])
    t.time.advance(35)
    expect(t.kinds()).toEqual(['back', 'shell', 'download'])
  })

  it('waits again when you go back at once', () => {
    const t = speaker()
    t.say('sit')
    t.leave(1)
    t.flags.fullscreen = true
    t.time.advance(30)
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    t.leave()
    expect(t.kinds()).toEqual(['sit'])
  })

  it('does not say what is over after hours in full screen, and logs it', () => {
    const t = speaker()
    t.say('shot')
    t.time.advance(3 * 3600)
    t.leave(30)
    expect(t.said).toEqual([])
    expect(t.log).toContain('skip shot expired')
  })

  it('keeps it while you are away or in a meeting, and does not drop it there', () => {
    for (const flag of ['away', 'meeting'] as const) {
      const t = speaker()
      t.say('sit')
      t.flags[flag] = true
      t.leave(30)
      expect(t.way.held, flag).toBe(1)
      t.flags[flag] = false
      t.leave()
      expect(t.kinds(), flag).toEqual(['sit'])
    }
  })

  it('keeps a greeting that typing holds up then', () => {
    const t = speaker()
    t.say('greet')
    t.flags.typing = true
    // It waits a minute for your hands, and is kept again.
    t.leave(70)
    expect(t.way.held).toBe(1)
    t.flags.typing = false
    t.leave(60)
    expect(t.kinds()).toEqual(['greet'])
  })
})

describe('full screen together with another reason', () => {
  it('says not a word in a game, a meeting, or do-not-disturb', () => {
    for (const flag of ['game', 'meeting', 'focus'] as const) {
      const t = speaker({ fullscreen: true, fullscreenBubble: true, [flag]: true })
      t.say('battery10')
      t.time.advance(10)
      expect(t.said, flag).toEqual([])
    }
  })

  it('says not a word over a slide show that you give', () => {
    const t = speaker({ fullscreen: true, fullscreenBubble: true, presenting: true })
    t.say('battery10')
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
  })

  it('takes a video without a key for minutes as you being there, and says no more for it', () => {
    const video: Flags = { fullscreen: true, fullscreenBubble: true, away: true, appMore: true }
    expect(new Gate(3).check('bedtime', 0, video)).toEqual({ ok: true })
    expect(new Gate(3).check('bedtime', 0, { ...video, appMore: false })).toEqual({ ok: false, why: 'away' })
    const gate = new Gate(3)
    for (let i = 0; i < 3; i++)
      gate.spent('download', 0)
    expect(gate.check('bedtime', 0, video)).toEqual({ ok: false, why: 'cap' })
  })
})

describe('full screen of a quiet application', () => {
  const terminal: Flags = { fullscreen: true, fullscreenBubble: true, appQuiet: true }

  it.each(['event', 'claudeWait', 'studyDone', 'meeting', 'stuck', 'botAsk'])('%s: may be said there, so a bubble without sound', (kind) => {
    const t = speaker(terminal)
    t.say(kind, { voiced: true })
    expect(t.said).toMatchObject([{ kind, voiced: false, through: true }])
  })

  it.each(['todo', 'battery10', 'bedtime', 'back', 'osuDone'])('%s: kept until you are out of the application too', (kind) => {
    const t = speaker(terminal)
    t.say(kind)
    expect(t.said).toEqual([])
    expect(t.log).toEqual([`hold ${kind} fullscreen`])
    // The window is small again, and the terminal is still in front.
    t.leave(30)
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    t.flags.appQuiet = false
    t.leave()
    expect(t.kinds()).toEqual([kind])
  })

  it('keeps what may be said there with the switch off, and says it when full screen ends', () => {
    const t = speaker({ fullscreen: true, appQuiet: true })
    t.say('claudeWait')
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    t.leave()
    expect(t.kinds()).toEqual(['claudeWait'])
  })

  const inTerminal = (options: Parameters<typeof rig>[0]) => {
    const t = rig(options)
    t.sense({ kind: 'front', bundle: 'com.apple.Terminal' })
    t.main({ fullscreen: true })
    const out = (): void => {
      t.main()
      t.sense({ kind: 'front', bundle: 'com.apple.finder' })
      t.pass(10, 5)
    }
    return { ...t, out }
  }

  it('greets after it, and only then counts the greeting', () => {
    const t = inTerminal({ now: at(8, 30), items: ['unlock', 'apps'] })
    t.away(120)
    t.pass(5, 5)
    expect(t.said()).toEqual([])
    expect(t.stored.state.greetDay).not.toBe('2026-11-02')
    t.out()
    expect(t.said()).toMatchObject([{ kind: 'greet' }])
    expect(t.stored.state.greetDay).toBe('2026-11-02')
  })

  it('says that you are back after it', () => {
    const t = inTerminal({ items: ['unlock', 'apps'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.away(31 * 60)
    expect(t.said()).toEqual([])
    t.out()
    expect(t.said()).toMatchObject([{ kind: 'back' }])
  })

  it('asks about the meal after it, and only then counts the question', () => {
    const t = inTerminal({ now: at(12, 30), items: ['unlock', 'meal', 'apps'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.away(31 * 60)
    expect(t.said()).toEqual([])
    expect(t.stored.state['meal.lunch']).toBeUndefined()
    t.out()
    expect(t.said()).toMatchObject([{ kind: 'meal' }])
    expect(t.stored.state['meal.lunch']).toBe('2026-11-02')
  })
})

describe('the catch-up while the window is still full screen', () => {
  it.each(['meeting', 'focus', 'locked', 'away', 'hidden'] as const)('leaves the line where it is: %s', (flag) => {
    const t = speaker({ fullscreen: true, fullscreenBubble: true, unseen: true })
    t.say('battery10')
    t.flags.unseen = false
    t.flags[flag] = true
    t.way.flush()
    t.time.advance(10)
    expect(t.said).toEqual([])
    expect(t.way.held).toBe(1)
    t.flags[flag] = false
    t.way.flush()
    t.time.advance(5)
    expect(t.said).toMatchObject([{ kind: 'battery10', through: true }])
  })
})

const WORK = 5

describe('a line of once a day that full screen holds', () => {
  const morning = () => {
    const t = rig({ now: at(8, 30), items: ['unlock', 'meal'] })
    t.main({ fullscreen: true })
    t.away(120)
    t.pass(5, WORK)
    return t
  }

  it('greets after full screen, and only then counts the greeting', () => {
    const t = morning()
    expect(t.said()).toEqual([])
    expect(t.stored.state.greetDay).not.toBe('2026-11-02')
    t.main()
    t.pass(5, WORK)
    expect(t.said()).toMatchObject([{ kind: 'greet' }])
    expect(t.stored.state.greetDay).toBe('2026-11-02')
    // Marked, taken back while it was held, and marked again when it was said.
    expect(t.of('desk.mark').filter(m => m.key === 'greetDay').map(m => m.value)).toEqual(['2026-11-02', '', '2026-11-02'])
  })

  it('keeps the day of the unlock for a greeting that is said after 4 in the morning', () => {
    // The day of the greeting changes at 4.
    const t = rig({ now: at(3, 50), items: ['unlock', 'meal'] })
    t.main({ fullscreen: true })
    t.away(120)
    t.pass(5, WORK)
    t.pass(15 * 60, WORK)
    t.main()
    t.pass(10, WORK)
    expect(t.said()).toMatchObject([{ kind: 'greet' }])
    expect(t.of('desk.mark').filter(m => m.key === 'greetDay').map(m => m.value)).toEqual(['2026-11-01', '', '2026-11-01'])
  })

  it('greets at the next return when the held one is over', () => {
    const t = morning()
    t.pass(3700, WORK)
    t.main()
    t.pass(10, WORK)
    expect(t.said()).toEqual([])
    t.away(120)
    t.pass(5, WORK)
    expect(t.said()).toMatchObject([{ kind: 'greet' }])
    // The held one marked and took back. The next one marks one time.
    expect(t.of('desk.mark').filter(m => m.key === 'greetDay').map(m => m.value)).toEqual(['2026-11-02', '', '2026-11-02'])
  })

  it('counts the question about the meal only when it was said', () => {
    for (const [inFullScreen, asked] of [[60, '2026-11-02'], [2000, undefined]] as const) {
      const t = rig({ now: at(12, 30), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
      t.main({ fullscreen: true })
      t.away(31 * 60)
      expect(t.stored.state['meal.lunch']).toBeUndefined()
      t.pass(inFullScreen, WORK)
      t.main()
      t.pass(10, WORK)
      expect(t.stored.state['meal.lunch'], String(inFullScreen)).toBe(asked)
      expect(t.said()).toHaveLength(asked === undefined ? 0 : 1)
    }
  })
})

describe('the sources of the notifications in full screen', () => {
  const meeting = { id: 'ev1', title: '组会', start: at(10, 20), end: at(11, 20) }
  const calendar = (config: { fullscreenBubble?: boolean } = {}) =>
    agendaRig({ items: ['calendar'], config, agenda: { events: [meeting] } })

  it('keeps the line of an event with the switch off, and says it after full screen', async () => {
    const r = await calendar({ fullscreenBubble: false })
    r.main({ fullscreen: true })
    await r.step(11 * 60)
    expect(r.texts()).toEqual([])
    r.main()
    await r.step(10)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('组会')
  })

  it('sends the notification of an event when she cannot be seen, and says nothing after', async () => {
    const r = await calendar()
    r.main({ fullscreen: true, unseen: true })
    await r.step(11 * 60)
    r.main()
    await r.step(60)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toMatchObject([{ title: '日程提醒' }])
  })

  it('sends the notification of a reminder when she cannot be seen, and says nothing after', async () => {
    const r = await agendaRig({ agenda: { reminders: [todo()] } })
    r.main({ fullscreen: true, unseen: true })
    await r.step(60)
    r.main()
    await r.step(60)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toMatchObject([{ title: '到点了', reminders: true }])
  })

  it('turns a reminder that full screen held for half an hour into one notification', async () => {
    const r = await agendaRig({ config: { fullscreenBubble: false }, agenda: { reminders: [todo()] } })
    r.main({ fullscreen: true })
    await r.step(32 * 60)
    r.main()
    await r.step(60)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toMatchObject([{ title: '到点了', reminders: true }])
  })
})

describe('a slide show in front', () => {
  it('keeps even the 10 percent of the battery', () => {
    const t = rig({ items: ['battery', 'apps'] })
    t.sense({ kind: 'front', bundle: 'com.apple.iWork.Keynote' })
    t.main({ fullscreen: true })
    t.host.battery(11, false)
    t.host.battery(10, false)
    expect(t.said()).toEqual([])
    t.sense({ kind: 'front', bundle: 'com.apple.finder' })
    t.main()
    t.pass(5, WORK)
    expect(t.said()).toMatchObject([{ kind: 'battery10' }])
  })
})
