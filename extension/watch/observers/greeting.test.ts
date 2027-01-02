import type { RigOptions } from '../test-support'

import { describe, expect, it, vi } from 'vitest'

import { MAX_FACT_EVENTS } from '../../shared/desk'
import { Japanese } from '../../voice/ja'
import { agendaRig } from '../agenda-test-support'
import { at, rig } from '../test-support'

const first = { id: 'a', title: '示例甲', start: at(10), end: at(11) }
const tomorrow = { ...first, start: at(0, 0, 3), end: at(1, 0, 3) }
const morning = '(おはよう。|……おはよう。|おはよ。……眠そうだね。)'
const hello = new RegExp(`^${morning}$`)
const empty = new RegExp(`^${morning}(今日は予定なし。|予定はないけど、寝直さないでね。)$`)
const local = (options: RigOptions = {}) =>
  agendaRig({ now: at(8), items: ['unlock', 'calendar'], agenda: { events: [first] }, ...options })

function check(r: ReturnType<typeof rig>, text = '……早。', voice = hello) {
  expect(r.agenda.calls.flat()).not.toContain('--request')
  expect(r.stored.state.greetDay).toBe('2026-11-02')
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
      check(r, '……早。今天没排日程，别睡回去。', empty)
    }
  })

  it('greets with the newest list, and uses only the time in Japanese', async () => {
    const r = await local()
    r.agenda.events = [tomorrow, { ...first, title: '示例乙', start: at(9, 30) }]
    r.agenda.changed()
    r.away(60)
    r.time.advance(2)
    check(r, '……早。第一件事是 09:30 的示例乙。', new RegExp(`^${morning}(最初の予定は9時半から。|9時半に予定があるよ。)$`))
    expect(r.said()[0]!.japanese).not.toContain('示例乙')
  })

  it.each(['gone', 'revoked'])('does not use a list after the helper is %s', async (mode) => {
    const r = await local()
    if (mode === 'gone') {
      r.agenda.gone()
    }
    else {
      r.agenda.access = 'denied'
      r.agenda.changed()
    }
    r.away(60)
    await r.step(8)
    check(r)
  })

  it('needs access', async () => {
    for (const access of ['denied', 'restricted', 'write', 'undetermined']) {
      const r = await local({ agenda: { access } })
      r.away(60)
      await r.step(8)
      check(r)
    }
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
      r.agenda.changed()
      r.away(60)
      await r.step(8)
      check(r)
    }
  })

  it('keeps an event that ended for the way back, and uses the current day for bedtime', async () => {
    const r = await local({
      state: { greetDay: '2026-11-02' },
      agenda: { events: [{ ...first, start: at(7), end: at(8, 5), loc: '示例地点' }] },
    })
    r.away(15 * 60)
    await r.step(5)
    expect(r.said()).toMatchObject([{ kind: 'outBack', text: '回来了。示例甲顺利吗？' }])
    const bed = await local({ now: at(0, 40), items: ['sitting', 'calendar'] })
    await bed.step(15)
    expect(bed.said()).toMatchObject([{ kind: 'bedtime', text: '……都 00:40 了。今天 10 点有示例甲。早点休息吧。' }])
  })

  it.each(['success', 'denied', 'incomplete', 'game'])('says at bedtime, over midnight, what the newest list has: %s', async (mode) => {
    const r = await local({ now: at(23, 57, 1), items: ['sitting', 'calendar'], config: { bedtime: '00:00' } })
    await r.step(at(0) - r.time.now() - 1)
    expect(r.texts()).toEqual([])
    const renamed = { ...first, title: '组会' }
    r.agenda.events = mode === 'incomplete' ? [{ id: 'bad' }, renamed] : [renamed]
    if (mode === 'denied')
      r.agenda.access = 'denied'
    if (mode === 'game')
      r.main({ game: true })
    await r.step(70)
    const expected = mode === 'success' ? '……都 00:00 了。今天 10 点有组会。早点休息吧。' : '……都 00:00 了。早点休息吧。'
    expect(r.texts()).toEqual(mode === 'game' ? [] : [expected])
    expect(r.agenda.calls).toEqual([])
  })

  it.each(['revoked', 'gone', 'incomplete'])('keeps only the bedtime reminder when the local calendar is %s', async (mode) => {
    const r = await local({ now: at(0, 40), items: ['sitting', 'calendar'] })
    if (mode === 'gone')
      r.agenda.gone()
    if (mode === 'incomplete')
      r.agenda.events = [{ id: 'bad' }, first]
    await r.step(6, 0)
    expect(r.said()).toEqual([])
    if (mode === 'revoked')
      r.agenda.access = 'denied'
    await r.step(3, 0)
    await r.step(5)
    expect(r.texts()).toEqual(['……都 00:40 了。早点休息吧。'])
    expect(r.agenda.calls.flat()).not.toContain('--request')
    expect(r.logs()).not.toContain(first.title)
  })

  it.each(['revoked', 'deleted', 'started', 'added to an empty day'])('drops stale facts in both languages while typing: %s', async (mode) => {
    const r = await local()
    if (mode === 'started')
      r.agenda.events = [{ ...first, start: r.time.now() + 63 }]
    if (mode === 'added to an empty day')
      r.agenda.events = []
    r.agenda.changed()
    r.away(60)
    await r.step(2, 0)
    expect(r.said()).toEqual([])
    if (mode === 'revoked')
      r.agenda.access = 'denied'
    if (mode === 'deleted')
      r.agenda.events = []
    if (mode === 'added to an empty day')
      r.agenda.events = [first]
    await r.step(3, 0)
    await r.step(5)
    check(r)
  })

  it('does not carry a confirmed empty day over midnight', async () => {
    const r = await local({ now: at(23, 58, 2, 52), agenda: { events: [] } })
    r.away(60)
    // Dictation runs over midnight, so the line waits.
    r.recording(true)
    await r.step(4)
    expect(r.said()).toEqual([])
    r.recording(false)
    await r.step(5)
    check(r, '……早。', new RegExp('^……こんな時間に？おはよう。$'))
  })

  it('allows a zero duration but not a reversed interval', async () => {
    for (const end of [first.start, first.start - 1]) {
      const r = await local({ agenda: { events: [{ ...first, end }] } })
      r.away(60)
      await r.step(2)
      if (end === first.start)
        check(r, '……早。第一件事是 10:00 的示例甲。', new RegExp('10時'))
      else
        check(r)
    }
  })

  it('keeps the greeting and its follow-up if delayed Japanese fails', async () => {
    const r = await local({ items: ['unlock', 'calendar', 'reminders', 'morning'], state: { firstDay: '2026-10-27' }, config: { speak: true } })
    r.agenda.gone()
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
      expect(r.stored.state.greetDay).toBe('2026-11-02')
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
      check(r, noEvent === '-' ? '早安。' : '早安。今天有空。', noEvent === '-' ? hello : empty)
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

  it('still follows the greeting once, after the usual gap, without a list', async () => {
    const r = await local({ items: ['unlock', 'calendar', 'reminders', 'morning'], state: { firstDay: '2026-10-27' } })
    r.agenda.gone()
    r.away(60)
    await r.step(15)
    expect(r.said().map(line => [line.kind, line.time - r.said()[0]!.time])).toEqual([['greet', 0], ['days', 6]])
    expect(r.texts()[0]).toBe('……早。')
    expect(r.said()[0]!.japanese).toMatch(hello)
  })
})
