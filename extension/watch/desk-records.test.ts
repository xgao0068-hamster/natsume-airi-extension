/**
 * The summary of osu!, the focus study, the numbers of the day, and repeated errors. The cases are those of the
 * Lua specs of `natsume-desktop` (see `docs/hammerspoon-move-batch5.md` for the table). All names are made up.
 */
import { describe, expect, it } from 'vitest'

import type { OsuNamedLine } from './osu-log'

import { dayKey } from './lines'
import { OSU_APPS } from './observers/osu'
import { addFocus, bedWords, dayOf, failAsked, failStep, mapTitle, newFails, parseHistory, prune, recordPlay, summaryLine, tallyBed } from './records'
import { GAP } from './say'
import { at, rig } from './test-support'

const OSU = [...OSU_APPS][0]!
const MAP = 'Some Band - A Long Song (mapper) [Hard]'
const PLAYER = 'SoloPlayer'
const RESULTS = 'SoloResultsScreen'

/** `osuRunning` answers in a promise. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

type Rig = ReturnType<typeof rig>

const desk = (w: Rig, name: 'study-begin' | 'study-stop' | 'study-more' | 'study-rest' | 'study-done' | 'study-gone', minutes?: number) =>
  w.handle({ v: 1, type: 'desk.event', name, ...(minutes === undefined ? {} : { minutes }) })
const requests = (w: Rig) => w.of('desk.request').map(message => message.what)
const focus = (w: Rig) => JSON.parse(w.cache.get('focus.json') ?? '[]') as Array<{ date: string, min: number, at?: number }>
const count = (w: Rig, text: string) => w.texts().filter(item => item === text).length
const kinds = (w: Rig) => w.said().map(line => line.kind)

/** The watcher of the focus round, with Hammerspoon there for the card. */
function study(options: Parameters<typeof rig>[0] = {}) {
  const w = rig({ items: ['study'], ...options })
  w.hs()
  return w
}

/** A round of `minutes` that runs until it is due. */
function toDue(w: Rig, minutes: number) {
  desk(w, 'study-begin', minutes)
  w.time.advance(minutes * 60 + 1)
}

/** A shell that ran long enough for its line. */
const command = (w: Rig) => w.sense({ kind: 'command', entry: { cmd: 'make', seconds: 120, code: 0, hasArgs: false, app: 'dev.warp.Warp-Stable' } })
const shellSaid = (w: Rig) => kinds(w).filter(kind => kind === 'shell').length

describe('a focus round is due', () => {
  it('asks with a line, records the round once, and asks Hammerspoon for the card with the three buttons', () => {
    const w = study()
    toDue(w, 25)
    expect(w.texts().at(-1)).toBe('25 分钟到了。推进了多少？')
    expect(w.said().at(-1)!.claim).toBeDefined()
    expect(requests(w)).toEqual(['studyCard'])
    expect(focus(w)).toMatchObject([{ min: 25 }])
  })

  it('keeps the round open while it asks: she still studies, and what was held waits', () => {
    const w = study({ items: ['study', 'shell'] })
    desk(w, 'study-begin', 25)
    w.time.advance(25 * 60 - 30)
    command(w)
    w.time.advance(31)
    expect(w.state().studying).toBe(true)
    expect(shellSaid(w)).toBe(0)
  })
})

describe('ten more minutes', () => {
  it('only moves the end: no start again, no second record', () => {
    const w = study()
    toDue(w, 25)
    const lines = w.said().length
    desk(w, 'study-more')
    expect(w.state().studying).toBe(true)
    expect(w.stored.keep?.study?.at).toBe(w.time.now() + 600)
    expect(focus(w)).toHaveLength(1)
    expect(w.said()).toHaveLength(lines)
  })

  it('asks again when they are over, and the one record has 35 minutes', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-more')
    w.time.advance(601)
    expect(w.texts().at(-1)).toBe('10 分钟到了。推进了多少？')
    expect(focus(w)).toMatchObject([{ min: 35 }])
    expect(focus(w)).toHaveLength(1)
    desk(w, 'study-done')
    expect(w.state().studying).toBe(false)
  })
})

describe('five minutes of rest', () => {
  it('ends the round, and says once after five minutes that you rested', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    expect(w.state().studying).toBe(false)
    const lines = w.said().length
    w.time.advance(299)
    expect(w.said()).toHaveLength(lines)
    w.time.advance(2)
    expect(w.texts().at(-1)).toBe('休息好了。')
    w.time.advance(3600)
    expect(count(w, '休息好了。')).toBe(1)
  })

  it('a new round during the rest drops the word of the rest', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    w.time.advance(60)
    desk(w, 'study-begin', 25)
    w.time.advance(300)
    expect(count(w, '休息好了。')).toBe(0)
  })
})

describe('done, and a card that goes away', () => {
  it('done ends the round as when it was due, with one record', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-done')
    expect(w.state().studying).toBe(false)
    expect(w.stored.keep?.study).toEqual({})
    expect(focus(w)).toHaveLength(1)
  })

  it('a card that went away counts as done, and the record stays', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-gone')
    expect(w.state().studying).toBe(false)
    expect(focus(w)).toHaveLength(1)
  })

  it('without an answer the round ends when the time of the question is over', () => {
    const w = study()
    toDue(w, 25)
    w.time.advance(30 + 60 + 30)
    expect(w.state().studying).toBe(false)
  })

  it('a line that was not said ends the round, and asks for no card', () => {
    const w = study()
    desk(w, 'study-begin', 25)
    w.system('lock')
    w.time.advance(25 * 60 + 1)
    expect(w.state().studying).toBe(false)
    expect(requests(w)).toEqual([])
    expect(focus(w)).toHaveLength(1)
  })
})

describe('an old card', () => {
  it('does nothing after a new round started', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-begin', 25)
    const until = w.stored.keep?.study?.at
    expect(requests(w)).toEqual(['studyCard', 'studyCardClose'])
    for (const answer of ['study-gone', 'study-more', 'study-rest', 'study-done'] as const)
      desk(w, answer)
    expect(w.state().studying).toBe(true)
    expect(w.stored.keep?.study?.at).toBe(until)
    expect(focus(w)).toHaveLength(1)
    w.time.advance(300)
    expect(count(w, '休息好了。')).toBe(0)
  })

  it('a new round makes a record of its own', () => {
    const w = study()
    for (let i = 0; i < 2; i++) {
      toDue(w, 25)
      desk(w, 'study-done')
    }
    expect(focus(w)).toHaveLength(2)
  })

  it('"no more" while it asks ends the round with one record, and a later pick does nothing', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-stop')
    expect(w.state().studying).toBe(false)
    expect(w.texts().at(-1)).toBe('嗯。')
    desk(w, 'study-more')
    expect(w.state().studying).toBe(false)
    expect(focus(w)).toHaveLength(1)
  })
})

describe('a start of the process during a round', () => {
  const again = (w: Rig) => study({ now: w.time.now(), keep: w.stored.keep, cache: w.cache })

  it('while it asks: the round is over, with no second record and no second line', () => {
    const w = study()
    toDue(w, 25)
    const next = again(w)
    next.time.advance(30)
    expect(next.said()).toHaveLength(0)
    expect(focus(next)).toHaveLength(1)
    expect(next.stored.keep?.study).toEqual({})
  })

  it('during ten more minutes it goes on, and changes the same record', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-more')
    const next = again(w)
    // She still studies, so other lines are held and Hammerspoon is told so.
    expect(next.state().studying).toBe(true)
    next.time.advance(601)
    expect(next.texts().at(-1)).toBe('10 分钟到了。推进了多少？')
    expect(focus(next)).toMatchObject([{ min: 35 }])
    expect(focus(next)).toHaveLength(1)
  })
})

describe('once more during a round', () => {
  it('after ten more, fifteen more change the same record to 25 + 15, also after a new start', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-more')
    w.time.advance(300)
    desk(w, 'study-begin', 15)
    expect(w.stored.keep?.study).toMatchObject({ min: 15, total: 25 })
    w.time.advance(15 * 60 + 1)
    expect(w.texts().at(-1)).toBe('15 分钟到了。推进了多少？')
    expect(focus(w)).toMatchObject([{ min: 40 }])
    desk(w, 'study-more')
    desk(w, 'study-begin', 20)
    const next = study({ now: w.time.now(), keep: w.stored.keep, cache: w.cache })
    next.time.advance(20 * 60 + 1)
    expect(focus(next)).toHaveLength(1)
    expect(focus(next)).toMatchObject([{ min: 60 }])
  })

  it('while it asks, a command for twenty more changes the same record to 25 + 20', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-begin', 20)
    w.time.advance(20 * 60 + 1)
    expect(focus(w)).toMatchObject([{ min: 45 }])
    expect(focus(w)).toHaveLength(1)
  })

  it('in the first part only the new minutes count, and the next round is a record of its own', () => {
    const w = study()
    desk(w, 'study-begin', 25)
    w.time.advance(600)
    desk(w, 'study-begin', 30)
    expect(w.texts().at(-1)).toBe('嗯。再陪你 30 分钟。')
    w.time.advance(30 * 60 + 1)
    expect(focus(w)).toMatchObject([{ min: 30 }])
    desk(w, 'study-done')
    toDue(w, 25)
    expect(focus(w)).toMatchObject([{ min: 30 }, { min: 25 }])
  })
})

describe('the card, the busy times, and the rest', () => {
  it('ten more from the card: still studying, one record, and she is not told to start again', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-more')
    expect(w.state().studying).toBe(true)
    expect(focus(w)).toHaveLength(1)
    expect(kinds(w).filter(kind => kind === 'studyStart')).toHaveLength(1)
  })

  it('an answer of the card of the round before does not touch the new round', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-begin', 50)
    const until = w.stored.keep?.study?.at
    desk(w, 'study-done')
    desk(w, 'study-rest')
    expect(w.state().studying).toBe(true)
    expect(w.stored.keep?.study?.at).toBe(until)
  })

  it('while you talk with her the line waits, and comes with the card when you are done', () => {
    const w = study()
    desk(w, 'study-begin', 25)
    w.hs({ busy: true })
    w.time.advance(25 * 60 + 1)
    expect(requests(w)).toEqual([])
    expect(w.state().studying).toBe(true)
    w.hs()
    w.time.advance(2 + GAP)
    expect(requests(w)).toEqual(['studyCard'])
    desk(w, 'study-done')
    expect(focus(w)).toHaveLength(1)
  })

  it('a talk that lasts more than 60 seconds ends the round without a card', () => {
    const w = study()
    desk(w, 'study-begin', 25)
    w.hs({ busy: true })
    w.time.advance(25 * 60 + 1)
    w.time.advance(62)
    expect(w.state().studying).toBe(false)
    expect(requests(w)).toEqual([])
    expect(focus(w)).toHaveLength(1)
  })

  it('a card that another line takes away counts as done', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-gone')
    desk(w, 'study-gone')
    expect(w.state().studying).toBe(false)
    expect(focus(w)).toHaveLength(1)
  })

  it('"no more", or a new round, while the line waits: it is not said', () => {
    for (const how of ['study-stop', 'study-begin'] as const) {
      const w = study()
      desk(w, 'study-begin', 25)
      w.hs({ busy: true })
      w.time.advance(25 * 60 + 1)
      desk(w, how, 25)
      w.hs()
      w.time.advance(10)
      expect(w.texts().some(text => text.includes('分钟到了')), how).toBe(false)
      expect(requests(w), how).toEqual([])
    }
  })

  it('you are away or the screen is locked when the rest is over: it is said once when you are back', () => {
    for (const how of ['away', 'locked'] as const) {
      const w = study()
      toDue(w, 25)
      desk(w, 'study-rest')
      if (how === 'locked')
        w.system('lock')
      w.idle(400)
      w.time.advance(301)
      w.pass(10, 400)
      expect(count(w, '休息好了。'), how).toBe(0)
      if (how === 'locked')
        w.system('unlock')
      w.idle(0)
      w.pass(20, 0)
      expect(count(w, '休息好了。'), how).toBe(1)
      w.pass(60, 0)
      expect(count(w, '休息好了。'), how).toBe(1)
    }
  })

  it('after more than 10 minutes away it is not said any more', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    w.idle(400)
    w.time.advance(301 + 700)
    w.idle(0)
    w.pass(20, 0)
    expect(count(w, '休息好了。')).toBe(0)
  })

  it('the rest is five minutes: not one second less, and said once', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    const start = w.time.now()
    w.time.advance(299)
    expect(count(w, '休息好了。')).toBe(0)
    w.time.advance(start + 300 - w.time.now())
    expect(count(w, '休息好了。')).toBe(1)
  })
})

describe('"you rested" only while you rest', () => {
  /** The rest ends while a game is in front. */
  function restInGame() {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    w.main({ game: true })
    w.time.advance(301)
    expect(count(w, '休息好了。')).toBe(0)
    return w
  }

  it('a game during the rest: said once after it', () => {
    const w = restInGame()
    w.main({})
    w.time.advance(10)
    expect(count(w, '休息好了。')).toBe(1)
  })

  it('a new round before you leave the game: not said after it', () => {
    const w = restInGame()
    desk(w, 'study-begin', 1)
    w.main({})
    w.time.advance(61)
    desk(w, 'study-done')
    w.time.advance(30)
    expect(count(w, '休息好了。')).toBe(0)
  })

  it('a new round while the word waits for you: not said in the round', () => {
    const w = study()
    toDue(w, 25)
    desk(w, 'study-rest')
    w.hs({ busy: true })
    w.time.advance(301)
    desk(w, 'study-begin', 25)
    w.hs()
    w.time.advance(30)
    expect(count(w, '休息好了。')).toBe(0)
  })
})

describe('what was held is said after "done"', () => {
  /** A command ended during the round; the card is open. */
  function held() {
    const w = study({ items: ['study', 'shell'] })
    desk(w, 'study-begin', 25)
    w.time.advance(25 * 60 - 20)
    command(w)
    w.time.advance(21)
    expect(requests(w)).toEqual(['studyCard'])
    expect(shellSaid(w)).toBe(0)
    return w
  }

  it('2 seconds after "done", once, when nothing is in the way', () => {
    const w = held()
    desk(w, 'study-done')
    w.time.advance(1.9)
    expect(shellSaid(w)).toBe(0)
    w.time.advance(GAP)
    expect(shellSaid(w)).toBe(1)
    w.time.advance(120)
    expect(shellSaid(w)).toBe(1)
  })

  it('waits while you still type, and is not lost', () => {
    const w = held()
    desk(w, 'study-done')
    w.idle(0)
    w.pass(12, 0)
    expect(shellSaid(w)).toBe(0)
    w.idle(5)
    w.time.advance(GAP)
    expect(shellSaid(w)).toBe(1)
  })

  it('a quiet application within the 2 seconds stops it, and it is said after', () => {
    const w = held()
    desk(w, 'study-done')
    w.hs({ appQuiet: true })
    w.time.advance(3)
    expect(shellSaid(w)).toBe(0)
    w.hs()
    w.time.advance(2 + GAP)
    expect(shellSaid(w)).toBe(1)
  })

  it('a quiet application at the moment of "done" holds it until the application is left', () => {
    const w = held()
    w.hs({ appQuiet: true })
    desk(w, 'study-done')
    w.time.advance(15)
    expect(shellSaid(w)).toBe(0)
    w.hs()
    w.time.advance(2 + GAP)
    expect(shellSaid(w)).toBe(1)
  })
})

describe('the round of the other side', () => {
  it('says a round that was over once, records it, and lets a new one end early (calendar_study_spec)', () => {
    // A new round within the 15 seconds before the old one is said.
    const w = study({ keep: { study: { at: at(9, 59), min: 10 } } })
    desk(w, 'study-begin', 25)
    w.time.advance(30)
    expect(kinds(w)).toEqual(['studyStart', 'studyDone'])
    expect(w.texts().at(-1)).toBe('10 分钟到了。推进了多少？')
    expect(focus(w)).toMatchObject([{ min: 10 }])
    expect(focus(w)).toHaveLength(1)
    expect(w.state().studying).toBe(true)
    expect(w.stored.keep?.study).toMatchObject({ at: at(10, 25), min: 25 })
    desk(w, 'study-stop')
    expect(w.state().studying).toBe(false)
    expect(w.stored.keep?.study).toEqual({})

    // A round that was kept and is not over goes on, and ends with "done".
    const going = study({ keep: { study: { at: at(10, 1), min: 7 } } })
    expect(going.state().studying).toBe(true)
    going.time.advance(61)
    expect(going.texts().at(-1)).toBe('7 分钟到了。推进了多少？')
    desk(going, 'study-done')
    expect(going.state().studying).toBe(false)
  })

  it('a line that was held during a game keeps its words for the record of the chat, and "you rested" has none', () => {
    const w = study()
    desk(w, 'study-begin', 25)
    w.main({ game: true })
    w.time.advance(25 * 60 + 1)
    expect(kinds(w)).toEqual(['studyStart'])
    w.main({})
    w.time.advance(30)
    expect(w.said().at(-1)).toMatchObject({ kind: 'studyDone', text: '25 分钟到了。推进了多少？', chatRecord: true })
    expect(w.said().at(-1)!.pose).toBeUndefined()

    const rest = study()
    toDue(rest, 25)
    expect(rest.said().at(-1)).toMatchObject({ kind: 'studyDone', chatRecord: true })
    desk(rest, 'study-rest')
    rest.time.advance(301)
    expect(rest.texts().at(-1)).toBe('休息好了。')
    expect(rest.said().at(-1)!.chatRecord).toBeUndefined()
  })

  it('goes on with the round that is handed over, and drops its own old one', () => {
    const w = study({ keep: { study: { at: at(9, 59), min: 10 } } })
    w.handle({ v: 1, type: 'desk.keep', study: { at: at(10, 25), min: 25 } })
    w.time.advance(30)
    expect(w.said()).toHaveLength(0)
    expect(w.state().studying).toBe(true)
    w.handle({ v: 1, type: 'desk.keep', study: {} })
    expect(w.state().studying).toBe(false)
  })

  it('does nothing when the focus study is switched off', () => {
    const w = study({ config: { focusMode: false } })
    desk(w, 'study-begin', 25)
    expect(w.said()).toHaveLength(0)
  })

  it('keeps 120 days of records', () => {
    const now = at(10)
    const list = addFocus([{ date: '2026-06-01', min: 25 }, { date: '2026-09-01', min: 25 }], now, 30, now)
    expect(list.map(item => item.date)).toEqual(['2026-09-01', '2026-11-02'])
  })
})

// osu! --------------------------------------------------------------------------------------------------

let ids = 0
const line = (w: Rig, ev: 'enter' | 'exit', screen: string, id = `p${++ids}`): OsuNamedLine => ({ ev, at: w.time.now(), screen, id })
/** One play of `seconds` in the log, with results when `passed`. */
function play(w: Rig, seconds: number, passed: boolean, name = MAP) {
  const id = `p${++ids}`
  const from = w.time.now()
  w.osu.lines.push({ ev: 'map', at: from, name }, { ev: 'enter', at: from, screen: PLAYER, id })
  w.osu.lines.push(passed ? { ev: 'enter', at: from + seconds, screen: RESULTS, id: `r${id}` } : { ev: 'exit', at: from + seconds, screen: PLAYER, id })
}
const front = (w: Rig, bundle: string) => w.sense({ kind: 'front', bundle })
const plays = (w: Rig) => Object.values(parseHistory(w.cache.get('osu-history.json')).days).flatMap(day => day.plays)

function osuDay(options: Parameters<typeof rig>[0] = {}) {
  const w = rig({ items: ['osuday'], ...options })
  w.hs()
  return w
}

/** In osu! for `seconds`, with what `during` writes to the log, then out, up to the question to Hammerspoon. */
async function session(w: Rig, seconds: number, during: () => void = () => {}) {
  front(w, OSU)
  during()
  w.time.advance(seconds)
  front(w, 'com.apple.finder')
  w.time.advance(3)
  await settle()
}

describe('the plays in the log', () => {
  it('a play ends with the results (passed), or with an exit or a new start (not passed)', async () => {
    const w = osuDay()
    await session(w, 600, () => {
      const from = w.time.now()
      play(w, 36, false)
      // Entered again with no exit and no results: the first of the two was given up.
      w.osu.lines.push({ ev: 'enter', at: from + 40, screen: PLAYER, id: 'a' })
      w.osu.lines.push({ ev: 'enter', at: from + 73, screen: PLAYER, id: 'b' })
      w.osu.lines.push({ ev: 'enter', at: from + 333, screen: RESULTS, id: 'r' })
      w.osu.lines.push({ ev: 'exit', at: from + 340, screen: PLAYER, id: 'b' })
    })
    expect(plays(w).map(item => [item.secs, item.passed])).toEqual([[36, false], [33, false], [260, true]])
  })

  it('a play that is not over when you leave is read the next time', async () => {
    const w = osuDay()
    await session(w, 20, () => w.osu.lines.push(line(w, 'enter', PLAYER, 'a')))
    w.facts({})
    expect(plays(w)).toHaveLength(0)
    await session(w, 200, () => w.osu.lines.push(line(w, 'enter', RESULTS)))
    expect(plays(w)).toMatchObject([{ passed: true }])
  })

  it('leaves a play under 10 seconds that did not pass, and counts a short pass', () => {
    const history = parseHistory(undefined)
    expect(recordPlay(history, '2026-11-02', { t: 1, secs: 3, passed: false })).toBe(false)
    expect(recordPlay(history, '2026-11-02', { t: 2, secs: 36, passed: false })).toBe(true)
    expect(recordPlay(history, '2026-11-02', { t: 3, secs: 5, passed: true })).toBe(true)
    expect(recordPlay(history, '2026-11-02', { t: 3, secs: 5, passed: true })).toBe(false)
  })

  it('takes the title of a map, or nothing', () => {
    expect(mapTitle(MAP)).toBe('A Long Song')
    expect(mapTitle('A - Song (TV Size) (mapper) [Hard]')).toBe('Song (TV Size)')
    expect(mapTitle('please select or load a beatmap! - no beatmap selected!')).toBeUndefined()
    expect(mapTitle(undefined)).toBeUndefined()
  })

  it('knows osu! by its application', () => {
    expect(OSU_APPS.has('sh.ppy.osu.lazer')).toBe(true)
    expect(OSU_APPS.has('com.apple.finder')).toBe(false)
  })

  it('records each play under the day, with the seconds of the day, and keeps the fields it does not know', async () => {
    const w = osuDay({ cache: new Map([['osu-history.json', '{"days":{"2026-11-02":{"secs":30,"plays":[],"fake":1}}}']]) })
    await session(w, 600, () => play(w, 260, true))
    const day = parseHistory(w.cache.get('osu-history.json')).days['2026-11-02']!
    expect(day).toMatchObject({ secs: 630, fake: 1, plays: [{ secs: 260, passed: true, map: MAP }] })
  })

  it('keeps the last 60 days, today being one of them', () => {
    const history = parseHistory(undefined)
    for (const day of ['2026-09-03', '2026-09-04', '2026-11-02'])
      dayOf(history, day).secs = 60
    prune(history, at(12))
    expect(Object.keys(history.days).sort()).toEqual(['2026-09-04', '2026-11-02'])
  })

  it('reads an empty table as Hammerspoon writes it', () => {
    expect(parseHistory('{"days":[]}')).toEqual({ days: {} })
    expect(parseHistory('{"days":{"2026-11-02":{"secs":5,"plays":{}}}}').days['2026-11-02']!.plays).toEqual([])
  })
})

describe('the summary of osu!', () => {
  const day = (count: number, passed: number, secs: number, fails: Array<[string, number]> = []) => {
    const list = Array.from({ length: count }, (_, i) => ({ t: i, secs: 60, passed: i < passed }))
    let next = passed
    for (const [map, n] of fails) {
      for (let i = 0; i < n; i++, next++)
        Object.assign(list[next]!, { map })
    }
    return { secs, plays: list }
  }

  it('has the plays, the passes, and the time, and names a map that failed 5 times or more', () => {
    expect(summaryLine(day(23, 17, 4200))).toBe('今天 23 首，过了 17 首，1 小时 10 分。')
    expect(summaryLine(day(23, 6, 4200, [[MAP, 5], ['A - B (c) [d]', 4]]))).toBe('今天 23 首，过了 6 首，1 小时 10 分。A Long Song 那张，明天再说。')
    expect(summaryLine(day(23, 6, 4200, [[MAP, 5], ['A - B (c) [d]', 7]]))).toBe('今天 23 首，过了 6 首，1 小时 10 分。B 那张，明天再说。')
  })

  it('takes in the events that were missed, the wrist, and bed; without a play only the time', () => {
    expect(summaryLine(day(0, 0, 2700))).toBe('今天打了 45 分。')
    expect(summaryLine(day(4, 2, 2700), { missed: ['组会', '交作业'], wrist: true, bed: bedWords(at(1, 0, 3)) }))
      .toBe('今天 4 首，过了 2 首，45 分。错过了：组会、交作业。手腕。……1 点了。睡。')
    expect(bedWords(at(1, 20, 3))).toBe('……1:20 了。睡。')
  })

  it('is said when osu! is closed, after the question about what Hammerspoon held', async () => {
    const w = osuDay()
    await session(w, 600, () => play(w, 260, true))
    expect(w.of('desk.ask').at(-1)).toMatchObject({ what: 'osu', quit: true, wrist: false })
    w.facts({ missed: ['组会'], bed: true })
    expect(w.said().at(-1)).toMatchObject({ kind: 'osuDone', pose: 'bow' })
    expect(w.texts().at(-1)).toBe(`今天 1 首，过了 1 首，10 分。错过了：组会。${bedWords(w.time.now())}`)
  })

  it('only away: nothing is said until you stayed away 15 minutes', async () => {
    const w = osuDay()
    w.osu.running = true
    await session(w, 600, () => play(w, 260, true))
    w.facts({})
    expect(w.said()).toHaveLength(0)
    w.time.advance(15 * 60 + 1)
    expect(kinds(w)).toEqual(['osuDone'])
  })

  it('closed while you are elsewhere: said then', async () => {
    const w = osuDay()
    w.osu.running = true
    await session(w, 600, () => play(w, 260, true))
    w.facts({})
    w.osu.running = false
    front(w, 'com.apple.Safari')
    await settle()
    w.time.advance(2)
    expect(kinds(w)).toEqual(['osuDone'])
  })

  it('is not said when it is switched off, or after a look of less than a minute', async () => {
    const off = osuDay({ config: { osuSummary: false } })
    await session(off, 600, () => play(off, 260, true))
    off.facts({})
    const short = osuDay()
    await session(short, 30)
    short.facts({})
    expect([...off.said(), ...short.said()]).toHaveLength(0)
  })

  it('logs no name of a map', async () => {
    const w = osuDay()
    await session(w, 600, () => play(w, 260, true))
    w.facts({ missed: ['组会'] })
    expect(JSON.stringify(w.of('desk.log'))).not.toContain('Long Song')
    expect(JSON.stringify(w.of('desk.log'))).not.toContain('组会')
  })
})

describe('leaving osu!: the lines that were held', () => {
  /** A command ends while the game is in front, and you are in it for 50 minutes. */
  async function left(w: Rig) {
    front(w, OSU)
    w.main({ game: true })
    play(w, 260, true)
    w.time.advance(49 * 60)
    command(w)
    w.time.advance(60)
    w.main({})
    front(w, 'com.apple.finder')
    w.time.advance(3)
    await settle()
  }

  it('only away: the word about the wrist comes first, and the rest after it', async () => {
    const w = osuDay({ items: ['osuday', 'shell'] })
    w.osu.running = true
    await left(w)
    w.facts({})
    w.time.advance(30)
    expect(kinds(w)).toEqual(['wrist', 'shell'])
    expect(w.texts()[0]).toBe('手腕。')
  })

  it('before the time for the wrist there is no word about it', async () => {
    const w = osuDay({ items: ['osuday', 'shell'], config: { osuWrist: 60 } })
    w.osu.running = true
    await left(w)
    w.facts({})
    w.time.advance(30)
    expect(kinds(w)).toEqual(['shell'])
  })

  it('closed: the wrist is in the summary, and the rest comes after it', async () => {
    const w = osuDay({ items: ['osuday', 'shell'] })
    await left(w)
    w.facts({})
    w.time.advance(30)
    expect(kinds(w)).toEqual(['osuDone', 'shell'])
    expect(w.texts()[0]).toContain('手腕。')
    expect(w.said()[0]!.pose).toBe('stretch')
  })
})

// The numbers of the day --------------------------------------------------------------------------------

describe('the numbers of the day', () => {
  it('takes the first two for the bedtime line, only numbers, or nothing', () => {
    expect(tallyBed({ use: 380, focus: 75, claude: 6, cmds: 12, osu: 0 })).toBe('今天专注了 75 分钟，Claude 做完 6 回。')
    expect(tallyBed({ use: 0, focus: 0, claude: 0, cmds: 0, osu: 0 })).toBeUndefined()
  })

  it('counts 10 seconds for each look while you are there, and starts anew each day', () => {
    const w = rig({ items: ['tally'] })
    w.pass(60, 0)
    const counted = w.stored.keep!.use!.secs
    expect(counted).toBeGreaterThanOrEqual(50)
    w.pass(60, 400)
    w.system('lock')
    w.pass(60, 0)
    expect(w.stored.keep!.use!.secs).toBeLessThanOrEqual(counted + 20)
    expect(w.stored.keep!.use!.day).toBe(dayKey(w.time.now(), 4))
  })

  it('takes over the time of the other side, when it is the greater number of the same day', () => {
    const w = rig({ items: ['tally'] })
    w.handle({ v: 1, type: 'desk.keep', use: { day: '2026-11-02', secs: 3000 } })
    expect(w.stored.keep?.use?.secs).toBe(3000)
    w.handle({ v: 1, type: 'desk.keep', use: { day: '2026-11-02', secs: 10 } })
    w.handle({ v: 1, type: 'desk.keep', use: { day: '2026-11-01', secs: 9000 } })
    expect(w.stored.keep?.use?.secs).toBe(3000)
  })

  it('reads the files of the day for the end of the bedtime line: focus, Claude, commands, osu!', () => {
    const t = at(9)
    const w = rig({
      now: at(0, 40, 3),
      items: ['sitting', 'tally'],
      config: { sitMinutes: 0 },
      cache: new Map([
        ['focus.json', '[{"date":"2026-11-02","min":75},{"date":"2026-11-01","min":25}]'],
        ['claude.log', `{"ev":"done","t":${t}}\n{"ev":"start","t":${t}}\n{"ev":"done","t":${at(1)}}\n`],
        ['cmd.log', `{"cmd":"make","t":${t}}\n`],
      ]),
    })
    w.hs()
    w.pass(12, 5)
    w.facts({ tally: '这句不用' })
    w.pass(5, 5)
    expect(w.texts().at(-1)).toContain('今天专注了 75 分钟，Claude 做完 1 回。')
  })

  it('adds nothing when it is switched off', () => {
    const w = rig({ now: at(0, 40, 3), items: ['sitting', 'tally'], config: { dayTally: false, sitMinutes: 0 }, cache: new Map([['focus.json', '[{"date":"2026-11-02","min":75}]']]) })
    w.hs()
    w.pass(12, 5)
    w.facts({})
    w.pass(5, 5)
    expect(w.texts().at(-1)).not.toContain('专注')
  })
})

// Commands that fail again and again --------------------------------------------------------------------

describe('commands that fail again and again (notice_spec)', () => {
  const fail = (state: ReturnType<typeof newFails>, t: number, options = { need: 3, stuck: false }, cmd = 'make', tty = 'ttys001', code = 2) =>
    failStep(state, { ev: 'fail', cmd, code, tty, t }, t, options)
  const t = at(15)

  it('asks at the third in one window within 10 minutes; each window counts for itself', () => {
    const state = newFails()
    expect(fail(state, t).ask).toBe(false)
    expect(fail(state, t + 60, undefined, 'make', 'ttys002').ask).toBe(false)
    expect(fail(state, t + 120).ask).toBe(false)
    expect(fail(state, t + 180)).toEqual({ ask: true, tty: 'ttys001' })
  })

  it('leaves those that are too old, and starts anew after a success', () => {
    const old = newFails()
    fail(old, t)
    fail(old, t + 60)
    expect(fail(old, t + 11 * 60).ask).toBe(false)
    const after = newFails()
    fail(after, t)
    fail(after, t + 30)
    failStep(after, { ev: 'ok', cmd: '', code: 0, tty: 'ttys001' }, t + 40, { need: 3, stuck: false })
    expect(fail(after, t + 50).ask).toBe(false)
  })

  it('does not count grep, diff, Ctrl-C, or a command that is not there; a path counts by its last part', () => {
    const state = newFails()
    for (let i = 0; i < 5; i++)
      expect(fail(state, t + i, undefined, 'grep')).toEqual({ ask: false, why: 'skipped' })
    expect(fail(state, t, undefined, 'make', 'ttys001', 130)).toEqual({ ask: false, why: 'code' })
    expect(fail(state, t, undefined, 'make', 'ttys001', 127)).toEqual({ ask: false, why: 'code' })
    expect(fail(state, t, undefined, '/usr/bin/diff')).toEqual({ ask: false, why: 'skipped' })
  })

  it('after it asked: not in this window for half an hour, and in no window for 15 minutes', () => {
    const state = newFails()
    fail(state, t)
    fail(state, t + 1)
    expect(fail(state, t + 2).ask).toBe(true)
    failAsked(state, 'ttys001', t + 2)
    fail(state, t + 60)
    fail(state, t + 61)
    expect(fail(state, t + 62)).toEqual({ ask: false, why: 'window' })
    const other = (time: number) => fail(state, time, undefined, 'cargo', 'ttys009')
    other(t + 63)
    other(t + 64)
    expect(other(t + 65)).toEqual({ ask: false, why: 'recent' })
    other(t + 16 * 60)
    other(t + 16 * 60 + 1)
    expect(other(t + 16 * 60 + 2).ask).toBe(true)
  })

  it('asks one time earlier (at 2) when your typing looks stuck; 0 switches it off', () => {
    const state = newFails()
    fail(state, t, { need: 3, stuck: true })
    expect(fail(state, t + 1, { need: 3, stuck: true }).ask).toBe(true)
    expect(fail(newFails(), t, { need: 0, stuck: false })).toEqual({ ask: false, why: 'off' })
  })

  function errors(options: Parameters<typeof rig>[0] = {}) {
    const w = rig({ now: at(15), items: ['errors'], ...options })
    w.hs()
    return w
  }
  const feed = (w: Rig, times: number, cmd = 'cargo') => {
    for (let i = 0; i < times; i++)
      w.sense({ kind: 'fail', entry: { ev: 'fail', cmd, code: 101, tty: 'ttys001', t: w.time.now() } })
  }

  it('says the line at the third fail, and a click asks Hammerspoon to ask the model; the command goes nowhere', () => {
    const w = errors()
    feed(w, 3)
    expect(kinds(w)).toEqual(['stuck'])
    w.click()
    expect(requests(w)).toEqual(['failAsk'])
    expect(JSON.stringify([...w.said(), ...w.of('desk.log')])).not.toContain('cargo')
  })

  it('is asked about in a quiet application, and is not kept for later', () => {
    const w = errors()
    w.hs({ appQuiet: true })
    feed(w, 3)
    expect(kinds(w)).toEqual(['stuck'])
  })

  it('says nothing when the whole of it, or this part, is switched off', () => {
    for (const config of [{ notice: false }, { noticeErrors: 0 }]) {
      const w = errors({ config })
      feed(w, 5)
      expect(w.said()).toHaveLength(0)
    }
  })

  it('says nothing without Hammerspoon, which asks the model', () => {
    const w = rig({ now: at(15), items: ['errors'] })
    feed(w, 3)
    expect(w.said()).toHaveLength(0)
  })

  it('not so soon after she sent you to stand up, or to bed', () => {
    for (const kind of ['sit', 'bedtime'] as const) {
      const w = errors()
      w.handle({ v: 1, type: 'desk.spent', kind })
      w.time.advance(10 * 60)
      feed(w, 3)
      expect(w.said(), kind).toHaveLength(0)
    }
  })
})
