/**
 * What moved with the menu of her head: the tea of the menu, the second line of the morning, the events that
 * were missed in the summary of osu!, and a menu that stays without Hammerspoon. The cases of the Lua specs
 * that they replace are listed in `docs/hammerspoon-move-own-menu.md` of the tag `hammerspoon-last`.
 */
import type { DrawnMenu } from '../shared/desk-menu'
import type { RigOptions } from './test-support'

import { describe, expect, it } from 'vitest'

import { Gate } from './gate'
import { Lines } from './lines'
import { AFTER_GREETING_SECONDS } from './observers/morning'
import { OSU_APPS } from './observers/osu'
import { TEA_TTL } from './observers/sitting'
import { Speaker } from './say'
import { LEGACY_PREFIX, mergeLegacy, parseStored } from './state'
import { at, FakeTime, rig } from './test-support'

const WORK = 5
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

const MENU: DrawnMenu = { shown: true, items: [{ id: 'tea', name: '喝茶', checked: false }], tip: '夏目 · 专注中', icon: true, own: true, dot: '#9fb8a4' }

describe('the menu that the extension owns', () => {
  it('is drawn without Hammerspoon, with its dot, and stays when Hammerspoon goes', () => {
    const r = rig({ items: ['menu'] })
    r.main()
    r.menu(MENU)
    const { shown: _shown, ...drawn } = MENU
    expect(r.helper('menu')!.sent.map(line => JSON.parse(line) as unknown)).toEqual([drawn])
    r.hs()
    r.gone()
    r.helper('menu')!.line('{"pick":"tea"}')
    expect(r.picks()).toEqual(['tea'])
  })
})

describe('the tea of the menu', () => {
  it('has her word and a card to clink cups, and she smiles at it', () => {
    const r = rig({ items: ['sitting'] })
    r.handle({ v: 1, type: 'desk.event', name: 'tea-menu' })
    expect(r.said()).toMatchObject([{ kind: 'tea', text: '给，红茶。尝尝？', voiced: true }])
    // As `natsume-desktop_spec.lua:541`: no pour.
    expect(r.said()[0]!.pose).toBeUndefined()
    const card = r.said()[0]!.card!
    expect(card.items).toEqual([{ id: 'clink', label: '碰杯' }])
    expect(card.ttlMs).toBe(TEA_TTL * 1000)
    r.handle({ v: 1, type: 'desk.choose', ticket: card.ticket, id: 'clink' })
    expect(r.acts()).toEqual(['giggle'])
  })

  it('is not served for the tea that Hammerspoon served', () => {
    const r = rig({ items: ['sitting'] })
    r.handle({ v: 1, type: 'desk.event', name: 'tea' })
    expect(r.said()).toEqual([])
  })
})

/** A Monday morning with an unlock: the greeting, and what follows it. */
async function morning(options: RigOptions = {}, prepare: (r: ReturnType<typeof rig>) => void = () => {}, told = true) {
  const r = rig({ now: at(8, 30), items: ['unlock', 'meal', 'reminders', 'morning'], ...options })
  prepare(r)
  // The sender heard that the second line is no longer its to say.
  if (told)
    r.handle({ v: 1, type: 'desk.told', items: ['morning'] })
  r.away(120)
  for (let i = 0; i < 4; i++) {
    r.pass(AFTER_GREETING_SECONDS + 2, WORK)
    await settle()
  }
  return r
}

const second = (r: ReturnType<typeof rig>) => r.said().filter(line => line.kind !== 'greet').map(line => [line.kind, line.text])

const REPORT = { id: 'a', title: '交报告', due: at(10, 0, -2) }
const FEE = { id: 'b', title: '缴费', due: at(18, 0, 1) }
/** Due today: it is not late from before today. */
const TODAY = { id: 'c', title: '买牛奶', due: at(7, 0) }

describe('the second line of the morning: a reminder that is late', () => {
  it('names the one that is late the longest, with how many more there are, and opens the reminders', async () => {
    const r = await morning({ agenda: { reminders: [FEE, TODAY, REPORT] } })
    expect(second(r)).toEqual([['overdue', '『交报告』拖了 4 天了。还有 1 件。']])
    expect(r.said()[0]!.kind).toBe('greet')
    r.click()
    expect(r.mac.opened).toEqual([['-b', 'com.apple.reminders']])
    expect(r.stored.morning?.overdueSaid?.a).toHaveLength(1)
    expect(r.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'overdue', why: 'n=2' }))
    expect(JSON.stringify(r.of('desk.log'))).not.toContain('交报告')
  })

  it('brings one up at most twice in a week, then the next one', async () => {
    const r = await morning({ agenda: { reminders: [FEE, REPORT] } }, (r) => {
      r.stored.morning = { overdueSaid: { a: [at(8, 0, 0), at(8, 0, 1)] } }
    })
    expect(second(r)).toEqual([['overdue', '『缴费』拖了 1 天了。还有 1 件。']])
  })

  it('brings it up again when one of the two times is more than a week ago', async () => {
    const r = await morning({ agenda: { reminders: [REPORT] } }, (r) => {
      r.stored.morning = { overdueSaid: { a: [at(8, 0, -10), at(8, 0, 1)] } }
    })
    expect(second(r)).toEqual([['overdue', '『交报告』拖了 4 天了。']])
  })

  it('says nothing before the sender heard that it is taken over', async () => {
    const r = await morning({ agenda: { reminders: [REPORT] } }, () => {}, false)
    expect(second(r)).toEqual([])
  })

  it('counts as taken only with the greeting and the reminders here', () => {
    expect(rig({ items: ['unlock', 'meal', 'morning'] }).running()).not.toContain('morning')
    expect(rig({ items: ['reminders', 'morning'] }).running()).not.toContain('morning')
  })
})

describe('the second line of the morning: the days together', () => {
  const first = { firstDay: '2026-10-27' }

  it('is said on a day with its own words, once, when no reminder is late', async () => {
    const r = await morning({ state: first, agenda: { reminders: [TODAY] } })
    expect(second(r)).toEqual([['days', '……第 7 天了。还挺能坚持。']])
    expect(r.stored.morning?.daysSaid).toBe(7)
    const again = await morning({ state: first }, (r) => {
      r.stored.morning = { daysSaid: 7 }
    })
    expect(second(again)).toEqual([])
  })

  it('has no line on another day, and starts to count from a first morning', async () => {
    expect(second(await morning({ state: { firstDay: '2026-10-28' } }))).toEqual([])
    const r = await morning()
    expect(second(r)).toEqual([])
    expect(r.stored.state.firstDay).toBe('2026-11-02')
  })

  it('goes by the two switches', async () => {
    expect(second(await morning({ state: first, config: { overdue: false }, agenda: { reminders: [REPORT] } }))).toEqual([['days', '……第 7 天了。还挺能坚持。']])
    expect(second(await morning({ state: first, config: { overdue: false, days: false }, agenda: { reminders: [REPORT] } }))).toEqual([])
  })

  it('takes over how often Hammerspoon brought each one up', async () => {
    const theirs: Record<string, string> = {
      overdueSaid: '{\n    a =     (\n        1764000000,\n        "1764000100"\n    );\n    "x-apple-reminder://B" =     (\n        "1.7640002e+09"\n    );\n}\n',
      daysSaid: '30\n',
    }
    const stored = parseStored(JSON.stringify({ morning: { overdueSaid: { a: [1764000100, 1764000200] }, daysSaid: 7 } }))
    await mergeLegacy(stored, async (_domain, key) => theirs[key.slice(LEGACY_PREFIX.length)])
    expect(stored.morning).toEqual({ overdueSaid: { 'a': [1764000000, 1764000100, 1764000200], 'x-apple-reminder://B': [1764000200] }, daysSaid: 30 })
    expect(parseStored(JSON.stringify(stored)).morning).toEqual(stored.morning)
  })
})

describe('an event that was missed during a game', () => {
  it('is taken out of the held lines, and only its name goes on', () => {
    const time = new FakeTime(at(10))
    const speaker = new Speaker({ time, gate: new Gate(), lines: new Lines(), flags: () => ({ game: true }), speak: () => false, emit: () => {}, notify: () => {}, log: () => {} })
    speaker.say('event', 'agenda', '十分钟后：组会。', { key: 'a', expire: at(10, 30), title: '组会' })
    speaker.say('event', 'agenda', '十分钟后：答辩。', { key: 'b', expire: at(12), title: '答辩' })
    time.advance(3600)
    expect(speaker.sortAfterOsu({ wrist: false, summary: true })).toEqual({ missed: ['组会'] })
    // The one that is not over stays to be said.
    expect(speaker.held).toBe(1)
  })

  it('is named in the summary of osu!, and not said after it', async () => {
    const w = rig({ items: ['osuday', 'calendar'], agenda: { events: [{ id: 'e', title: '组会', start: at(10, 20), end: at(10, 30) }] } })
    w.hs()
    w.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    for (let i = 0; i < 10; i++) {
      w.pass(1, WORK)
      await settle()
    }
    w.sense({ kind: 'front', bundle: [...OSU_APPS][0]! })
    w.main({ game: true })
    const from = w.time.now()
    w.osu.lines.push({ ev: 'enter', at: from, screen: 'SoloPlayer', id: 'p' }, { ev: 'enter', at: from + 260, screen: 'SoloResultsScreen', id: 'r' })
    // Ten minutes before the event: its line is held for the game.
    w.time.advance(11 * 60)
    w.pass(2, WORK)
    await settle()
    w.time.advance(40 * 60)
    w.main({})
    w.sense({ kind: 'front', bundle: 'com.apple.finder' })
    w.time.advance(3)
    await settle()
    w.facts({})
    await settle()
    w.time.advance(30)
    expect(w.said().map(line => line.kind)).toEqual(['osuDone'])
    expect(w.texts()[0]).toContain('错过了：组会。')
    expect(JSON.stringify(w.of('desk.log'))).not.toContain('组会')
  })
})
