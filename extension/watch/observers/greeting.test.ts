import type { RigOptions } from '../test-support'

import { describe, expect, it, vi } from 'vitest'

import { MAX_FACT_EVENTS } from '../../shared/desk'
import { Japanese } from '../../voice/ja'
import { agendaRig, flush } from '../agenda-test-support'
import { at, rig } from '../test-support'

const first = { id: 'a', title: '示例甲', start: at(10), end: at(11) }
const tomorrow = { ...first, start: at(0, 0, 3), end: at(1, 0, 3) }
const morning = '(おはよう。|……おはよう。|おはよ。……眠そうだね。)'
const hello = new RegExp(`^${morning}$`)
const empty = new RegExp(`^${morning}(今日は予定なし。|予定はないけど、寝直さないでね。)$`)
const local = (options: RigOptions & { told?: boolean } = {}) =>
  agendaRig({ now: at(8), items: ['unlock', 'calendar'], agenda: { events: [first] }, ...options })

function check(r: ReturnType<typeof rig>, reads = 2, text = '……早。', voice = hello) {
  expect(r.agenda.calls.filter(([cmd]) => cmd === 'events')).toHaveLength(reads)
  expect(r.agenda.calls.flat()).not.toContain('--request')
  expect(r.of('desk.mark').filter(m => m.key === 'greetDay')).toMatchObject([{ value: '2026-11-02' }])
  expect(r.said()).toMatchObject([{ kind: 'greet', pose: 'wave', text, voiced: true, japanese: expect.stringMatching(voice) }])
  expect(r.said()[0]!.japanese).not.toContain(first.title)
  expect(JSON.stringify([r.of('desk.log'), r.stored])).not.toContain(first.title)
}

describe('the calendar in the morning greeting', () => {
  it('keeps the complete greeting on a confirmed empty day, including a tomorrow-only list', async () => {
    for (const events of [[], [tomorrow]]) {
      const r = await local({ agenda: { events } })
      r.away(60)
      await r.step(8)
      check(r, 2, '……早。今天没排日程，别睡回去。', empty)
    }
  })

  it('joins the unlock read, never the previous list, and uses only the time in Japanese', async () => {
    const r = await local()
    r.agenda.events = [tomorrow, { ...first, title: '示例乙', start: at(9, 30) }]
    r.away(60)
    r.time.advance(2)
    expect(r.said()).toEqual([])
    await flush()
    check(r, 2, '……早。第一件事是 09:30 的示例乙。', new RegExp(`^${morning}(最初の予定は9時半から。|9時半に予定があるよ。)$`))
    expect(r.said()[0]!.japanese).not.toContain('示例乙')
  })

  it('stops waiting after five seconds and ignores a late success', async () => {
    const r = await local()
    r.away(60)
    r.time.advance(6.5)
    check(r)
    await r.step(10)
    check(r)
  })

  it.each(['denied', 'launch', 'timeout', 'noresult'])('does not reuse a list after %s', async (error) => {
    const r = await local()
    r.agenda.fails.events = error
    r.away(60)
    await r.step(8)
    check(r)
  })

  it('needs access and handover', async () => {
    for (const access of ['denied', 'restricted', 'write', 'undetermined']) {
      const r = await local({ agenda: { access } })
      r.away(60)
      await r.step(8)
      check(r, 0)
    }
    const r = await local({ told: false })
    r.away(60)
    await r.step(8)
    check(r)
  })

  it('does not infer an empty day or a first appointment from incomplete evidence', async () => {
    const allDay = { ...first, allDay: true, start: at(0) }
    for (const events of [
      [allDay], [{ ...first, start: at(7) }], [{ id: 'bad' }], [{ ...first, end: at(9) }],
      [{ id: 'bad' }, first], [...Array(MAX_FACT_EVENTS).fill(allDay), first],
    ]) {
      const r = await local({ agenda: { events } })
      r.away(60)
      await r.step(8)
      check(r)
    }
  })

  it('does not promote a missing list or a malformed flag to a valid result', async () => {
    for (const eventData of [{}, { items: null }, { items: [{ ...first, allDay: 1 }] }]) {
      const r = await local()
      r.agenda.eventData = eventData
      r.away(60)
      await r.step(8)
      check(r)
    }
  })

  it('ignores the superseded unlock read when a change arrives in flight', async () => {
    const r = await local()
    r.away(60)
    r.time.advance(2)
    r.agenda.fails.events = 'timeout'
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(8)
    check(r, 3)
  })

  it('keeps the previous list for a return from an event but uses the current day for bedtime', async () => {
    const r = await local({
      state: { greetDay: '2026-11-02' },
      agenda: { events: [{ ...first, start: at(7), end: at(8, 5), loc: '示例地点' }] },
    })
    r.agenda.events = []
    r.away(15 * 60)
    await r.step(5)
    expect(r.said()).toMatchObject([{ kind: 'outBack', text: '回来了。示例甲顺利吗？' }])
    const bed = await local({ now: at(0, 40), items: ['sitting', 'calendar'] })
    await bed.step(15)
    expect(bed.agenda.calls.filter(([cmd]) => cmd === 'events')).toHaveLength(1)
    expect(bed.said()).toMatchObject([{ kind: 'bedtime', text: '……都 00:40 了。今天 10 点有示例甲。早点休息吧。' }])
  })

  it.each(['success', 'failed', 'denied', 'late', 'not owned', 'incomplete', 'game'])('refreshes a confirmed 23:57 list once for local bedtime at midnight: %s', async (mode) => {
    const r = await local({
      now: at(23, 57, 1), items: ['sitting', 'calendar'], config: { bedtime: '00:00' },
      told: mode !== 'not owned', agenda: { events: mode === 'incomplete' ? [{ id: 'bad' }, first] : [first] },
    })
    await r.step(at(0) - r.time.now() - 1)
    expect(r.texts()).toEqual([])
    expect(r.agenda.calls.filter(([cmd]) => cmd === 'events')).toHaveLength(1)
    r.agenda.events = [{ ...first, title: '组会' }]
    if (mode === 'failed' || mode === 'denied')
      r.agenda.fails.events = mode === 'failed' ? 'timeout' : 'denied'
    if (mode === 'game')
      r.main({ game: true })
    if (mode === 'late') {
      // Hold the helper callback until the original five-second deadline.
      r.time.advance(5)
      expect(r.said()).toEqual([])
      r.time.advance(1)
      expect(r.texts()).toEqual(['……都 00:00 了。早点休息吧。'])
    }
    await r.step(70)
    const expected = mode === 'success' ? '……都 00:00 了。今天 10 点有组会。早点休息吧。' : '……都 00:00 了。早点休息吧。'
    expect(r.texts()).toEqual(mode === 'game' ? [] : [expected])
    expect(r.agenda.calls.filter(([cmd]) => cmd === 'events')).toHaveLength(['game', 'not owned', 'incomplete'].includes(mode) ? 1 : 2)
    expect(r.agenda.calls.flat()).not.toContain('--request')
    expect(r.of('desk.ask')).toEqual([])
  })

  it.each([0, 1])('joins the local read started %i seconds before midnight without retrying it', async (seconds) => {
    const r = await local({ now: at(23, 57, 1, 1), items: ['sitting', 'calendar'], config: { bedtime: '00:00' } })
    // The first tick after midnight is at 00:00:01. Unlock starts a read before it.
    r.away(at(0) - seconds - r.time.now())
    r.time.advance(seconds + 1)
    expect(r.said()).toEqual([])
    await flush()
    expect(r.texts()).toEqual([seconds === 0 ? '……都 00:00 了。今天 10 点有示例甲。早点休息吧。' : '……都 00:00 了。早点休息吧。'])
    expect(r.agenda.calls.filter(([cmd]) => cmd === 'events')).toHaveLength(2)
  })

  it('does not carry a replacement read into a bedtime request already in flight', async () => {
    const r = await local({ now: at(0, 40), items: ['sitting', 'calendar'] })
    r.handle({ v: 1, type: 'desk.calendar' })
    r.time.advance(5)
    expect(r.said()).toEqual([])
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(2)
    expect(r.texts()).toEqual(['……都 00:40 了。早点休息吧。'])
  })

  it.each(['revoked', 'failed', 'incomplete', 'not owned'])('keeps only the bedtime reminder when the local calendar is %s', async (mode) => {
    const r = await local({ now: at(0, 40), items: ['sitting', 'calendar'], told: mode !== 'not owned' })
    if (mode === 'failed' || mode === 'incomplete') {
      if (mode === 'failed')
        r.agenda.fails.events = 'timeout'
      else
        r.agenda.events = [{ id: 'bad' }, first]
      r.handle({ v: 1, type: 'desk.calendar' })
    }
    await r.step(6, 0)
    expect(r.said()).toEqual([])
    if (mode === 'revoked') {
      r.agenda.access = 'denied'
      r.handle({ v: 1, type: 'desk.calendar' })
    }
    await r.step(3, 0)
    await r.step(5)
    expect(r.texts()).toEqual(['……都 00:40 了。早点休息吧。'])
    expect(r.agenda.calls.flat()).not.toContain('--request')
    expect(r.logs()).not.toContain(first.title)
  })

  it.each(['revoked', 'changed', 'started', 'empty changed'])('drops stale facts in both languages while typing: %s', async (mode) => {
    const r = await local()
    if (mode === 'started')
      r.agenda.events = [{ ...first, start: r.time.now() + 63 }]
    if (mode === 'empty changed')
      r.agenda.events = []
    r.away(60)
    await r.step(2, 0)
    expect(r.said()).toEqual([])
    if (mode !== 'started') {
      if (mode === 'revoked')
        r.agenda.access = 'denied'
      r.agenda.events = []
      r.handle({ v: 1, type: 'desk.calendar' })
    }
    await r.step(3, 0)
    await r.step(5)
    check(r, mode === 'changed' || mode === 'empty changed' ? 3 : 2)
  })

  it('does not carry a confirmed empty day over midnight', async () => {
    const r = await local({ now: at(23, 58, 2, 52), agenda: { events: [] } })
    r.away(60)
    r.main({ held: true })
    await r.step(4)
    r.main()
    await r.step(5)
    check(r, 2, '……早。', new RegExp('^……こんな時間に？おはよう。$'))
  })

  it('honors missing facts, changes and disconnects on the remote channel', () => {
    for (const mode of ['missing', 'change', 'disconnect', 'capped']) {
      const r = rig({ now: at(8), items: ['unlock'] })
      r.hs({ busy: true })
      r.away(60)
      r.pass(2)
      r.facts(mode === 'missing' ? {} : { events: mode === 'capped' ? Array(MAX_FACT_EVENTS).fill(tomorrow) : [first] })
      if (mode === 'change')
        r.handle({ v: 1, type: 'desk.calendar' })
      if (mode === 'disconnect')
        r.gone()
      else
        r.hs()
      r.pass(8)
      expect(r.of('desk.ask')).toHaveLength(1)
      check(r, 0)
    }
  })

  it.each(['before', 'after'])('drops a remote answer when access is lost %s the question', async (when) => {
    const r = await local()
    r.agenda.fails.events = 'denied'
    r.hs({ busy: true })
    r.away(60)
    if (when === 'before')
      await flush()
    r.time.advance(2)
    r.facts({ events: [first] })
    await flush()
    r.hs()
    await r.step(5)
    check(r)
  })

  it('accepts a fresh remote result before local handover', async () => {
    const r = await local({ agenda: { access: 'denied' }, told: false })
    r.hs()
    r.away(60)
    await r.step(2)
    r.facts({ events: [first] })
    expect(r.of('desk.ask')).toHaveLength(1)
    check(r, 0, '……早。第一件事是 10:00 的示例甲。', new RegExp('10時'))
  })

  it.each([1, 14])('shares a read started %i seconds before unlock only within its deadline', async (age) => {
    const r = await local({ agenda: { events: [] } })
    r.system('lock')
    r.time.advance(300)
    r.agenda.events = [first]
    r.idle(5, true)
    r.time.advance(age)
    r.system('unlock')
    r.time.advance(2)
    await flush()
    if (age === 1)
      check(r, 2, '……早。第一件事是 10:00 的示例甲。', new RegExp('10時'))
    else
      check(r)
  })

  it.each(['local', 'remote'])('allows a zero duration but not a reversed interval: %s', async (source) => {
    for (const end of [first.start, first.start - 1]) {
      const event = { ...first, end }
      const r = await local({ agenda: { events: [event] } })
      if (source === 'remote')
        r.hs()
      r.away(60)
      await r.step(2)
      if (source === 'remote')
        r.facts({ events: [event] })
      if (end === first.start)
        check(r, 2, '……早。第一件事是 10:00 的示例甲。', new RegExp('10時'))
      else
        check(r)
    }
  })

  it('keeps the greeting and its follow-up if delayed Japanese fails', async () => {
    const r = await local({ items: ['unlock', 'calendar', 'reminders', 'morning'], state: { firstDay: '2026-10-27' }, config: { speak: true } })
    r.agenda.fails.events = 'timeout'
    r.away(60)
    await r.step(2, 0)
    expect(r.said()).toEqual([])
    const voice = vi.spyOn(Japanese.prototype, 'pickWay').mockImplementationOnce(() => { throw new Error(first.title) })
    try {
      await r.step(15)
      expect(voice).toHaveBeenCalledOnce()
      expect(r.said()).toMatchObject([{ kind: 'greet', pose: 'wave', text: '……早。', voiced: false }, { kind: 'days' }])
      expect(r.said()[0]!.japanese).toBeUndefined()
      expect(r.logs()).not.toContain(first.title)
      expect(r.running()).toContain('unlock')
      expect(r.of('desk.mark').filter(m => m.key === 'greetDay')).toHaveLength(1)
    }
    finally {
      voice.mockRestore()
    }
  })

  it('respects overrides, including a muted part and a completely disabled bubble', async () => {
    for (const noEvent of ['今天有空。', '-']) {
      const r = await local({ config: { lineOverrides: { 'greet.hello': '早安。', 'greet.noEvent': noEvent } }, agenda: { events: [] } })
      r.away(60)
      await r.step(8)
      check(r, 2, noEvent === '-' ? '早安。' : '早安。今天有空。', noEvent === '-' ? hello : empty)
    }
    const r = rig({ now: at(8), items: ['unlock'], config: { lineOverrides: { 'greet.hello': '-' } } })
    r.away(60)
    r.pass(8)
    expect(r.said()).toEqual([])
  })

  it('keeps the solar term without calendar access and respects quiet mode', () => {
    for (const dnd of [false, true]) {
      const r = rig({ now: at(8, 0, 7), items: ['unlock'] })
      r.main({ dnd })
      r.away(60)
      r.pass(8)
      expect(r.texts()).toEqual(dnd ? [] : ['……早。今天立冬。'])
      if (!dnd)
        expect(r.said()[0]!.japanese).toMatch(hello)
    }
  })

  it('still follows the greeting once, after the usual gap, on a failed read', async () => {
    const r = await local({ items: ['unlock', 'calendar', 'reminders', 'morning'], state: { firstDay: '2026-10-27' } })
    r.agenda.fails.events = 'timeout'
    r.away(60)
    await r.step(15)
    expect(r.said().map(line => [line.kind, line.time - r.said()[0]!.time])).toEqual([['greet', 0], ['days', 6]])
    expect(r.texts()[0]).toBe('……早。')
    expect(r.said()[0]!.japanese).toMatch(hello)
  })
})
