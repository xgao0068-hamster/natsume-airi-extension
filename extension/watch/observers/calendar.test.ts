import type { RigOptions } from '../test-support'

import { describe, expect, it } from 'vitest'

import { agendaRig, flush } from '../agenda-test-support'
import { at } from '../test-support'

const LINK = 'https://zoom.us/j/123?pwd=abc'
const meeting = (extra: Record<string, unknown> = {}) => ({ id: 'ev1', title: '组会', start: at(10, 20), end: at(11, 20), link: LINK, ...extra })
/** The line comes ten minutes before, at 10:10. */
const setup = (extra: Record<string, unknown> = {}, options: RigOptions = {}) =>
  agendaRig({ items: ['calendar'], ...options, agenda: { events: [meeting(extra)] } })

describe('the line before an event', () => {
  it('comes ten minutes before, one time, with join, later, and skip', async () => {
    const r = await setup()
    await r.step(9 * 60)
    expect(r.texts()).toEqual([])
    await r.step(60)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('组会')
    expect(r.said()[0]).toMatchObject({ kind: 'event', pose: 'agenda' })
    expect(r.ids()).toBe('join,later,skip')
    expect(r.card()!.ttlMs).toBe(60_000)
    await r.step(900)
    expect(r.texts()).toHaveLength(1)
    expect(r.agenda.links).toEqual([])
  })

  it('is not said for a whole day event, or when the lead is 0', async () => {
    for (const r of [await setup({ allDay: true }), await setup({}, { config: { eventLead: 0 } })]) {
      await r.step(25 * 60)
      expect(r.texts()).toEqual([])
    }
  })

  it('has no "join" without a link of a meeting service', async () => {
    for (const link of [undefined, 'https://example.com/?u=zoom.us', 'https://zoom.us@example.com/', 'file:///zoom.us']) {
      const r = await setup({ link })
      await r.step(10 * 60)
      expect(r.ids(), String(link)).toBe('later,skip')
    }
  })

  it('opens the link at a click on "join" only, one time', async () => {
    const r = await setup()
    await r.step(10 * 60)
    await r.pick('join')
    await r.pick('join')
    await r.pick('skip')
    expect(r.agenda.links).toEqual([LINK])
  })

  it('checks the newest link at the click', async () => {
    const r = await setup()
    await r.step(10 * 60)
    r.agenda.events = [meeting({ link: 'https://example.com/x' })]
    r.agenda.changed()
    await r.pick('join')
    expect(r.agenda.links).toEqual([])
  })

  const short = (end: number) => setup({ start: at(10), end }, { now: at(9, 57), config: { eventLead: 2 } })

  const offered = at(9, 58)
  it.each([at(10, 2), offered + 300])('keeps join but hides later when five minutes reaches or passes %i', async (end) => {
    const r = await short(end)
    await r.step(56)
    expect(r.said()[0]?.time).toBe(offered)
    expect(r.ids()).toBe('join,skip')
    await r.pick('join')
    expect(r.agenda.links).toEqual([LINK])
  })

  it('rechecks the remaining five minutes when the card has been open', async () => {
    const r = await short(offered + 330)
    await r.step(56)
    expect(r.said()[0]?.time).toBe(offered)
    expect(r.ids()).toBe('join,later,skip')
    await r.step(30)
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
    expect(r.card()!.items[1]?.label).toBe('5 分钟后提醒')
  })

  it.each(['join', 'later'])('ignores %s from an expired card', async (id) => {
    const r = await setup()
    await r.step(11 * 60)
    await r.pick(id)
    expect(r.agenda.links).toEqual([])
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
  })

  it.each(['join', 'later'])('honors %s at second 59 of the card', async (id) => {
    const r = await setup()
    await r.step(10 * 60)
    const clicked = r.said()[0]!.time + 59
    await r.step(clicked - r.time.now())
    await r.pick(id)
    expect(r.agenda.links).toEqual(id === 'join' ? [LINK] : [])
    expect(r.stored.ledger!.entries[0]?.again).toBe(id === 'later' ? clicked + 300 : undefined)
  })

  it.each(['join', 'later'])('does nothing at "%s" when the access is gone', async (id) => {
    const r = await setup()
    await r.step(10 * 60)
    r.agenda.access = 'denied'
    r.agenda.changed()
    await r.pick(id)
    await r.step(35)
    expect(r.host.running).toEqual([])
    expect(r.agenda.links).toEqual([])
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
    expect(r.texts()).toHaveLength(1)
    for (const secret of ['组会', 'zoom', 'pwd'])
      expect(r.logs()).not.toContain(secret)
  })

  it('rejects later when only the end moves to the requested reminder time', async () => {
    const r = await short(at(11))
    await r.step(56)
    expect(r.ids()).toContain('later')
    r.agenda.events = [meeting({ start: at(10), end: r.time.now() + 300 })]
    r.agenda.changed()
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
  })

  it('rejects join once the updated end is reached', async () => {
    const r = await setup({ start: at(10, 2) }, { items: ['calendar', 'wechat'], config: { eventLead: 1 } })
    r.wechat(true)
    await r.step(120)
    r.wechat(false)
    await r.step(10)
    expect(r.ids()).toBe('join,skip')
    expect(r.time.now() + 2 - r.said()[0]!.time).toBeLessThan(60)
    r.agenda.events = [meeting({ start: at(10, 2), end: r.time.now() + 2 })]
    r.agenda.changed()
    r.time.advance(2)
    await r.pick('join')
    expect(r.agenda.links).toEqual([])
  })

  it.each(['moved', 'deleted', 'denied'])('checks for a %s event before opening a link or repeating', async (change) => {
    for (const id of ['join', 'later']) {
      const r = await setup()
      await r.step(10 * 60)
      if (id === 'later')
        await r.pick(id)
      if (change === 'denied')
        r.agenda.access = 'denied'
      else
        r.agenda.events = change === 'deleted' ? [] : [meeting({ start: at(11) })]
      r.agenda.changed()
      if (id === 'join')
        await r.pick(id)
      await r.step(320)
      expect(r.agenda.links).toEqual([])
      expect(r.texts()).toHaveLength(1)
    }
  })

  it('"later" says it once more after five minutes, without a second "later"', async () => {
    const r = await setup()
    await r.step(10 * 60)
    const clicked = r.time.now()
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBe(clicked + 300)
    await r.step(4 * 60)
    expect(r.texts()).toHaveLength(1)
    await r.step(90)
    expect(r.texts()).toHaveLength(2)
    expect(r.ids()).toBe('join,skip')
    await r.step(900)
    expect(r.texts()).toHaveLength(2)
  })

  it('says that it started when "later" comes after the start', async () => {
    const r = await setup({ start: at(10, 14) }, { config: { eventLead: 4 } })
    await r.step(10 * 60)
    await r.pick('later')
    await r.step(6 * 60)
    expect(r.texts().at(-1)).toContain('已经开始了')
    expect(r.ids()).toBe('join,skip')
  })

  it('forgets a "later" one that was deleted', async () => {
    const r = await setup()
    await r.step(10 * 60)
    await r.pick('later')
    r.agenda.events = []
    await r.step(900)
    expect(r.texts()).toHaveLength(1)
  })

  it('does not come back after "skip", also after a new read', async () => {
    const r = await setup()
    await r.step(10 * 60)
    await r.pick('skip')
    await r.step(900)
    expect(r.texts()).toHaveLength(1)
    expect(r.agenda.links).toEqual([])
  })

  it('has no "later" once the event started, and no card ten minutes after it', async () => {
    const late = await setup({ start: at(10, 1), end: at(11) }, { now: at(10, 2), ledger: { since: at(9), entries: [] } })
    expect(late.texts()).toEqual([])
    const r = await setup()
    r.main({ game: true })
    await r.step(21 * 60)
    r.main({ game: false })
    await r.step(20)
    expect(r.texts()[0]).toContain('已经开始了')
    expect(r.ids()).toBe('join,skip')

    const over = await setup()
    over.main({ game: true })
    await over.step(31 * 60)
    over.main({ game: false })
    await over.step(20)
    expect(over.texts()).toHaveLength(1)
    expect(over.card()).toBeUndefined()
  })

  it.each(['join', 'later'])('allows only join after the start while the card is live (%s)', async (id) => {
    // Half a second before the tick: the card then outlives the start by half a second.
    const start = at(10, 2) - 0.5
    const r = await setup({ start }, { config: { eventLead: 1 } })
    await r.step(114)
    r.time.advance(0.5)
    expect(r.ids()).toBe('join,later,skip')
    expect(r.time.now()).toBe(start)
    expect(r.time.now() - r.said()[0]!.time).toBeLessThan(60)
    await r.pick(id)
    expect(r.agenda.links).toEqual(id === 'join' ? [LINK] : [])
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
    await r.step(900)
    expect(r.texts()).toHaveLength(1)
  })

  it('is said with the newest state after WeChat was in front', async () => {
    const r = await setup({}, { items: ['calendar', 'wechat'] })
    r.wechat(true)
    await r.step(11 * 60)
    r.agenda.events = [meeting({ link: undefined, title: '周会' })]
    r.wechat(false)
    await r.step(10)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('周会')
    expect(r.ids()).toBe('later,skip')
  })

  it('is not said when the event was deleted while it waited', async () => {
    const r = await setup({}, { items: ['calendar', 'wechat'] })
    r.wechat(true)
    await r.step(11 * 60)
    r.agenda.events = []
    r.wechat(false)
    await r.step(30)
    expect(r.texts()).toEqual([])
  })

  it('is not said, and not counted as said, while the line is switched off', async () => {
    const r = await setup({}, { config: { lineOverrides: { event: '-' } } })
    await r.step(10 * 60)
    expect(r.texts()).toEqual([])
    expect(r.stored.ledger!.entries).toEqual([])
  })

  it('is said after a sleep, when a minute or more is left', async () => {
    const r = await setup()
    await r.sleep(15 * 60)
    await r.step(5)
    expect(r.texts()).toHaveLength(1)
  })

  it('is not said again after AIRI starts again', async () => {
    const first = await setup()
    await first.step(10 * 60)
    const second = await setup({}, { now: at(10, 12), ledger: structuredClone(first.stored.ledger) })
    await second.step(60)
    expect(second.texts()).toEqual([])
  })

  it('asks the helper for nothing by itself', async () => {
    const r = await setup()
    r.main({ game: true })
    await r.step(400)
    r.main({})
    await r.step(900)
    expect(r.agenda.calls).toEqual([])
  })

  it('writes no title, link, or host into the log', async () => {
    const r = await setup()
    await r.step(10 * 60)
    await r.pick('join')
    for (const secret of ['组会', 'zoom', 'pwd'])
      expect(r.logs()).not.toContain(secret)
  })
})

describe('after a command by voice added to the calendar, or was refused', () => {
  const soon = { id: 'ev2', title: '面谈', start: at(10, 8), end: at(11) }
  const told = async (r: Awaited<ReturnType<typeof setup>>) => {
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(2)
  }

  it('is not needed for an event that was added: the helper tells it by itself', async () => {
    const r = await setup()
    r.agenda.events.push(soon)
    await r.step(2)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('面谈')
    expect(r.agenda.calls).toEqual([])
  })

  it('asks the helper to read again, and never for access', async () => {
    const r = await setup()
    await told(r)
    expect(r.agenda.calls).toEqual([['refresh']])
  })

  it('keeps the state of a calendar that may only be written or is refused, and gives the item back', async () => {
    for (const access of ['write', 'denied']) {
      const r = await setup()
      expect(r.host.running).toEqual(['calendar'])
      r.agenda.access = access
      await told(r)
      expect(r.host.running, access).toEqual([])
      expect(r.of('desk.running').at(-1)!.items, access).toEqual([])
      expect(r.of('desk.log'), access).toContainEqual(expect.objectContaining({ event: 'events-access', why: access }))
      expect(r.agenda.calls.some(args => args.includes('--request')), access).toBe(false)
      // The meeting of 10:20 is not said any more: its list is gone.
      await r.step(15 * 60)
      expect(r.texts(), access).toEqual([])
    }
  })

  it('takes the item at once when the access came meanwhile', async () => {
    // Not `setup`: it gives the helper its own lists.
    const r = await agendaRig({ items: ['calendar'], agenda: { access: 'denied', events: [soon] } })
    expect(r.host.running).toEqual([])
    r.agenda.access = 'full'
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(1)
    expect(r.host.running).toEqual(['calendar'])
    await r.step(5)
    expect(r.texts()).toHaveLength(1)
  })
})

describe('calendar repeats through the speaker', () => {
  const scheduled = async () => {
    const r = await setup()
    await r.step(600)
    const origin = r.said()[0]!.time
    await r.step(origin + 59 - r.time.now())
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBe(origin + 359)
    return r
  }

  const silent = (r: Awaited<ReturnType<typeof setup>>) => {
    expect(r.said().length).toBe(1)
    expect(r.of('desk.notify').length).toBe(0)
    expect(r.agenda.links.length).toBe(0)
  }

  it.each(['deleted', 'moved', 'ended', 'all-day', 'gap'])('drops the %s repeat including its card and fallback', async (change) => {
    const r = await scheduled()
    await r.step(300)
    if (change === 'deleted')
      r.agenda.events = []
    if (change === 'moved')
      r.agenda.events = [meeting({ start: at(11) })]
    if (change === 'ended')
      r.agenda.events = [meeting({ end: r.time.now() })]
    if (change === 'all-day')
      r.agenda.events = [meeting({ allDay: true })]
    if (change === 'gap')
      r.handle({ v: 1, type: 'desk.spent', kind: 'download' })
    await r.step(1)
    if (change === 'gap') {
      expect(r.logs()).toContain('turn')
      r.agenda.events = []
    }
    await r.step(40)
    silent(r)
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
  })

  it('retires a repeat on revocation across a new grant and restart', async () => {
    const r = await scheduled()
    await r.step(31)
    r.agenda.access = 'denied'
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(10)
    expect(r.of('desk.log').some(item => item.event === 'events-access' && item.why === 'denied')).toBe(true)
    r.agenda.access = 'full'
    r.handle({ v: 1, type: 'desk.calendar' })
    await flush()
    const restarted = await setup({}, { now: r.time.now(), ledger: structuredClone(r.stored.ledger) })
    await r.step(280)
    await restarted.step(280)
    expect([r.said().length, restarted.said().length]).toEqual([1, 0])
  })

  it.each(['join', 'later'])('discards "%s" when the permission was taken back', async (id) => {
    const r = await setup()
    await r.step(600)
    r.agenda.access = 'denied'
    r.handle({ v: 1, type: 'desk.calendar' })
    await flush()
    await r.pick(id)
    await r.step(310)
    silent(r)
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
  })

  it('retires only calendar snoozes when starting without permission', async () => {
    const r = await scheduled()
    const ledger = structuredClone(r.stored.ledger!)
    const t = r.time.now()
    const other = [
      { h: '00000001', t, again: t + 600, snoozed: true },
      { h: '00000002', t, again: t },
    ]
    ledger.entries.push(...other)
    const denied = await agendaRig({ items: ['calendar'], now: t, ledger, agenda: { access: 'denied' } })
    await denied.step(310)
    expect(denied.said().length).toBe(0)
    expect(ledger.entries.filter(entry => entry.again !== undefined)).toEqual(other)
  })

  it('keeps a valid repeat across ordinary restart', async () => {
    const r = await scheduled()
    const restarted = await setup({}, { now: r.time.now(), ledger: structuredClone(r.stored.ledger) })
    await restarted.step(294)
    expect(restarted.said().length).toBe(0)
    await restarted.step(40)
    expect(restarted.said().length).toBe(1)
    expect(restarted.ids()).toBe('join,skip')
  })

  it.each([300.501, 301, 301.5, 302])('leaves a full polling interval before the end at +%f', async (duration) => {
    const end = at(9, 58) + duration
    const r = await setup({ start: at(10), end }, { now: at(9, 57), config: { eventLead: 2 } })
    await r.step(55)
    // The tick of 09:58, without the second after it.
    r.idle(5)
    expect(r.ids()).toBe(duration > 301 ? 'join,later,skip' : 'join,skip')
    r.time.advance(0.5)
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBe(duration > 301.5 ? r.time.now() + 300 : undefined)
    if (duration === 302) {
      r.time.advance(0.5)
      await r.step(300)
      silent(r)
      r.idle(5)
      await flush()
      expect(r.said().length).toBe(2)
      expect(r.said()[1]!.time).toBe(end - 1)
    }
  })
})

describe('the calendar as the helper has it now', () => {
  it.each(['deleted', 'moved', 'ended', 'denied'])('says nothing at the old time of an event that was %s before it', async (change) => {
    const r = await setup()
    await r.step(9 * 60)
    if (change === 'deleted')
      r.agenda.events = []
    if (change === 'moved')
      r.agenda.events = [meeting({ start: at(11), end: at(12) })]
    if (change === 'ended')
      r.agenda.events = [meeting({ end: r.time.now() })]
    if (change === 'denied')
      r.agenda.access = 'denied'
    await r.step(5 * 60)
    expect(r.texts()).toEqual([])
  })

  it('says a moved event before its new time', async () => {
    const r = await setup()
    await r.step(5 * 60)
    r.agenda.events = [meeting({ start: at(10, 40), end: at(11) })]
    await r.step(20 * 60)
    expect(r.said()).toEqual([])
    await r.step(6 * 60)
    expect(r.said().map(line => line.time)).toEqual([at(10, 30)])
  })

  it('says each occurrence of a repeating event that was added, one time', async () => {
    const r = await setup()
    await r.step(15 * 60)
    r.agenda.events.push(
      meeting({ id: 'weekly', title: '周会', start: at(10, 40), end: at(10, 50) }),
      meeting({ id: 'weekly', title: '周会', start: at(11, 40), end: at(11, 50) }),
    )
    await r.step(100 * 60)
    expect(r.texts().filter(text => text.includes('周会'))).toHaveLength(2)
  })

  it('says the event of the new day when the list of it comes', async () => {
    const r = await agendaRig({ now: at(23, 55), items: ['calendar'], agenda: { events: [] } })
    await r.step(6 * 60)
    r.agenda.events = [meeting({ start: at(0, 10, 3), end: at(0, 30, 3) })]
    await r.step(60)
    expect(r.texts()).toHaveLength(1)
  })

  it('does not say after a sleep what was deleted meanwhile', async () => {
    const r = await setup()
    r.agenda.events = []
    await r.sleep(15 * 60)
    await r.step(5)
    expect(r.texts()).toEqual([])
  })

  it('says nothing while the helper is gone, and says it once when the next one tells the list', async () => {
    const r = await setup()
    await r.step(9 * 60)
    r.agenda.gone()
    await r.step(2 * 60)
    expect(r.texts()).toEqual([])
    r.agenda.push()
    await r.step(60)
    expect(r.texts()).toHaveLength(1)
    r.agenda.gone()
    r.agenda.push()
    await r.step(60)
    expect(r.texts()).toHaveLength(1)
  })

  it('retires a restored repeat when the new owner observes a denial', async () => {
    const r = await setup()
    await r.step(600)
    await r.pick('later')
    const next = await setup({}, { now: r.time.now(), ledger: structuredClone(r.stored.ledger) })
    next.agenda.access = 'denied'
    next.handle({ v: 1, type: 'desk.calendar' })
    await flush()
    expect(next.of('desk.log').some(item => item.event === 'events-access' && item.why === 'denied')).toBe(true)
    expect(next.stored.ledger!.entries[0]?.again).toBeUndefined()
    await next.step(320)
    expect(next.said().length).toBe(0)
  })

  it('keeps a pending repeat while the helper is gone and back', async () => {
    const r = await setup()
    await r.step(600)
    await r.pick('later')
    r.agenda.gone()
    await r.step(10)
    r.agenda.push()
    expect(r.host.running).toEqual(['calendar'])
    await r.step(320)
    expect(r.said().length).toBe(2)
    expect(r.ids()).toBe('join,skip')
  })

  it('retires a kept calendar snooze as soon as access is refused at the start', async () => {
    const t = at(10)
    const entry = { h: '00000003', t, again: t + 300, snoozed: true }
    const r = await agendaRig({ items: ['calendar'], agenda: { access: 'denied' }, ledger: { since: t, entries: [entry] } })
    expect(r.stored.ledger!.entries).toMatchObject([{ h: '00000003' }])
    expect(r.stored.ledger!.entries[0]!.again).toBeUndefined()
  })
})
