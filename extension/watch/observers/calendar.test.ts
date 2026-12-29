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
    await r.pick('join')
    expect(r.agenda.links).toEqual([])
  })

  const short = (end: number) => setup({ start: at(10), end }, { now: at(9, 57), config: { eventLead: 2 } })

  // The helper replies one tick after the reminder becomes due.
  const offered = at(9, 58) + 1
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

  it.each(['join', 'later'])('honors %s at second 59 when the read takes two seconds', async (id) => {
    const r = await setup()
    await r.step(10 * 60)
    const clicked = r.said()[0]!.time + 59
    await r.step(clicked - r.time.now())
    const result = r.pick(id)
    // Advance before the helper promise settles.
    r.time.advance(2)
    await result
    expect(r.agenda.links).toEqual(id === 'join' ? [LINK] : [])
    expect(r.stored.ledger!.entries[0]?.again).toBe(id === 'later' ? clicked + 300 : undefined)
  })

  it('retries a timeout once and uses the new link', async () => {
    const r = await setup()
    await r.step(10 * 60)
    r.agenda.fails.events = 'timeout'
    await r.pick('join')
    expect(r.agenda.links).toEqual([])
    delete r.agenda.fails.events
    const link = 'https://zoom.us/j/456'
    r.agenda.events = [meeting({ link })]
    await r.step(3)
    expect(r.agenda.links).toEqual([link])
  })

  it.each(['timeout', 'denied'])('bounds reads after %s without using cached data', async (error) => {
    for (const id of ['join', 'later']) {
      const r = await setup()
      await r.step(10 * 60)
      const reads = () => r.agenda.calls.filter(([command]) => command === 'events').length
      const before = reads()
      if (error === 'denied')
        r.agenda.access = 'denied'
      r.agenda.fails.events = error
      await r.pick(id)
      await r.step(35)
      expect(reads() - before).toBe(error === 'denied' ? 1 : 2)
      expect(r.agenda.links).toEqual([])
      expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
      expect(r.texts()).toHaveLength(1)
      for (const secret of ['组会', 'zoom', 'pwd'])
        expect(r.logs()).not.toContain(secret)
    }
  })

  it('cancels a pending retry when calendar access is revoked', async () => {
    const r = await setup()
    await r.step(10 * 60)
    r.agenda.fails.events = 'timeout'
    await r.pick('join')
    delete r.agenda.fails.events
    r.agenda.access = 'denied'
    r.handle({ v: 1, type: 'desk.calendar' })
    const reads = () => r.agenda.calls.filter(([command]) => command === 'events').length
    const before = reads()
    await flush()
    await r.step(3)
    expect(r.host.running).toEqual([])
    expect(reads()).toBe(before)
    expect(r.agenda.links).toEqual([])
  })

  it('rejects later when only the end moves to the requested reminder time', async () => {
    const r = await short(at(11))
    await r.step(56)
    expect(r.ids()).toContain('later')
    r.agenda.events = [meeting({ start: at(10), end: r.time.now() + 300 })]
    await r.pick('later')
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
  })

  it('rejects join if the updated end is reached while reading', async () => {
    const r = await setup({ start: at(10, 2) }, { config: { eventLead: 1 } })
    r.hs({ chatOpen: true })
    await r.step(120)
    r.hs({ chatOpen: false })
    await r.step(10)
    expect(r.ids()).toBe('join,skip')
    expect(r.time.now() + 2 - r.said()[0]!.time).toBeLessThan(60)
    r.agenda.events = [meeting({ start: at(10, 2), end: r.time.now() + 2 })]
    const result = r.pick('join')
    r.time.advance(2)
    await result
    expect(r.agenda.links).toEqual([])
  })

  it.each(['moved', 'deleted', 'denied'])('checks for a %s event before opening a link or repeating', async (change) => {
    for (const id of ['join', 'later']) {
      const r = await setup()
      await r.step(10 * 60)
      if (id === 'later')
        await r.pick(id)
      if (change === 'denied')
        r.agenda.fails.events = 'denied'
      else
        r.agenda.events = change === 'deleted' ? [] : [meeting({ start: at(11) })]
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
    const r = await setup({ start: at(10, 2) }, { config: { eventLead: 1 } })
    await r.step(115)
    expect(r.ids()).toBe('join,later,skip')
    expect(r.time.now()).toBe(at(10, 2))
    expect(r.time.now() - r.said()[0]!.time).toBeLessThan(60)
    await r.pick(id)
    expect(r.agenda.links).toEqual(id === 'join' ? [LINK] : [])
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
    await r.step(900)
    expect(r.texts()).toHaveLength(1)
  })

  it('is said with the newest state after the chat card was open', async () => {
    const r = await setup()
    r.hs({ chatOpen: true })
    await r.step(11 * 60)
    r.agenda.events = [meeting({ link: undefined, title: '周会' })]
    r.hs({ chatOpen: false })
    await r.step(10)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('周会')
    expect(r.ids()).toBe('later,skip')
  })

  it('is not said when the event was deleted while it waited', async () => {
    const r = await setup()
    r.hs({ chatOpen: true })
    await r.step(11 * 60)
    r.agenda.events = []
    r.hs({ chatOpen: false })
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

  it('does not read the calendar during a game', async () => {
    const r = await setup()
    r.main({ game: true })
    const reads = () => r.agenda.calls.filter(([command]) => command === 'events').length
    const before = reads()
    await r.step(400)
    expect(reads()).toBe(before)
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

  it('reads it at once, and says the line of an event that starts soon', async () => {
    const r = await setup()
    r.agenda.events.push(soon)
    // By itself it is read only after five minutes.
    await r.step(30)
    expect(r.texts()).toEqual([])
    await told(r)
    expect(r.texts()).toHaveLength(1)
    expect(r.texts()[0]).toContain('面谈')
    expect(r.agenda.calls.some(args => args.includes('--request'))).toBe(false)
  })

  it('keeps the state of a calendar that may only be written or is refused, and gives the item back', async () => {
    for (const access of ['write', 'denied']) {
      const r = await setup()
      expect(r.host.running).toEqual(['calendar'])
      r.agenda.access = access
      const reads = r.agenda.calls.filter(([command]) => command === 'events').length
      await told(r)
      expect(r.host.running, access).toEqual([])
      expect(r.of('desk.running').at(-1)!.items, access).toEqual([])
      expect(r.of('desk.log'), access).toContainEqual(expect.objectContaining({ event: 'events-access', why: access }))
      expect(r.agenda.calls.filter(([command]) => command === 'events'), access).toHaveLength(reads)
      expect(r.agenda.calls.some(args => args.includes('--request')), access).toBe(false)
      // The meeting of 10:20 is not said any more: its list is gone.
      await r.step(15 * 60)
      expect(r.texts(), access).toEqual([])
    }
  })

  it('takes the item and reads at once when the access came meanwhile', async () => {
    // Not `setup`: it gives the helper its own answers. The sender has not heard of an item that does not run.
    const r = await agendaRig({ items: ['calendar'], told: false, agenda: { access: 'denied', events: [soon] } })
    expect(r.host.running).toEqual([])
    r.agenda.access = 'full'
    await told(r)
    expect(r.host.running).toEqual(['calendar'])
    expect(r.agenda.calls.filter(([command]) => command === 'events')).toHaveLength(1)
    expect(r.texts()).toEqual([])
    // As the sender does after it heard that the item is taken: then the line may be said.
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    await r.step(5)
    expect(r.texts()).toHaveLength(1)
  })

  it('takes no access away when the helper does not answer about the permission', async () => {
    const r = await setup()
    r.agenda.fails.auth = 'timeout'
    r.agenda.events.push(soon)
    await told(r)
    expect(r.host.running).toEqual(['calendar'])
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

  it.each(['failed', 'late', 'deleted', 'moved', 'ended', 'all-day', 'gap'])('drops the %s repeat including its card and fallback', async (change) => {
    const r = await scheduled()
    await r.step(300)
    const reads = () => r.agenda.calls.filter(([command]) => command === 'events').length
    const before = reads()
    if (change === 'failed') {
      r.agenda.events = []
      r.agenda.fails.events = 'timeout'
    }
    if (change === 'deleted')
      r.agenda.events = []
    if (change === 'moved')
      r.agenda.events = [meeting({ start: at(11) })]
    if (change === 'ended')
      r.agenda.events = [meeting({ end: r.time.now() + 1 })]
    if (change === 'all-day')
      r.agenda.events = [meeting({ allDay: true })]
    if (change === 'gap')
      r.handle({ v: 1, type: 'desk.spent', kind: 'download' })
    if (change === 'late') {
      // Run the speaker's timeout before delivering the helper's successful promise.
      r.idle(5)
      r.time.advance(6)
      expect(r.logs()).toContain('late')
      await flush()
    }
    else {
      await r.step(1)
    }
    if (change === 'gap') {
      expect(r.logs()).toContain('turn')
      r.agenda.events = []
    }
    await r.step(40)
    expect(reads() - before).toBe(change === 'gap' ? 2 : 1)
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
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    const restarted = await setup({}, { now: r.time.now(), ledger: structuredClone(r.stored.ledger) })
    await r.step(280)
    await restarted.step(280)
    expect([r.said().length, restarted.said().length]).toEqual([1, 0])
  })

  it.each(['join', 'later'])('discards a pending %s read when permission changes', async (id) => {
    const r = await setup()
    await r.step(600)
    const picking = r.pick(id)
    r.agenda.access = 'denied'
    r.handle({ v: 1, type: 'desk.calendar' })
    await picking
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

  it('does not replay a held repeat when the post-game read fails', async () => {
    const r = await scheduled()
    r.main({ game: true })
    await r.step(310)
    expect(r.logs()).toContain('hold')
    r.agenda.fails.events = 'timeout'
    r.main({ game: false })
    await r.step(80)
    silent(r)
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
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
    const end = at(9, 58) + 1 + duration
    const r = await setup({ start: at(10), end }, { now: at(9, 57), config: { eventLead: 2 } })
    await r.step(56)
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

describe('bounded recovery for the first calendar alert', () => {
  it.each(['timeout', 'late', 'twice', 'deleted', 'moved', 'expired', 'denied'])('checks fresh data once more after %s', async (mode) => {
    const r = await setup()
    await r.step(595)
    const reads = () => r.agenda.calls.filter(([command]) => command === 'events').length
    const before = reads()
    if (mode !== 'late')
      r.agenda.fails.events = 'timeout'
    r.idle(5)
    if (mode === 'late') {
      r.time.advance(5.5)
      expect(r.logs()).toContain('late')
    }
    await flush()
    expect(r.said().length).toBe(0)
    if (mode !== 'twice')
      delete r.agenda.fails.events
    r.agenda.events = [meeting({ link: undefined })]
    if (mode === 'deleted')
      r.agenda.events = []
    if (mode === 'moved')
      r.agenda.events = [meeting({ start: at(11) })]
    if (mode === 'expired')
      r.agenda.events = [meeting({ end: r.time.now() + 1 })]
    if (mode === 'denied') {
      r.agenda.access = 'denied'
      r.agenda.fails.events = 'denied'
    }
    await r.step(60)
    expect(reads() - before).toBe(2)
    const valid = mode === 'timeout' || mode === 'late'
    expect(r.said().length).toBe(valid ? 1 : 0)
    expect(r.ids()).toBe(valid ? 'later,skip' : undefined)
    expect(r.of('desk.notify').length).toBe(0)
    expect(r.agenda.links.length).toBe(0)
  })

  it('replaces a stuck first read and ignores its reply after recovery', async () => {
    const r = await setup()
    await r.step(595)
    r.idle(5)
    r.agenda.events = [meeting({ link: undefined })]
    // Both promises settle after the second request has started.
    r.time.advance(6)
    await flush()
    await r.step(30)
    expect(r.said().length).toBe(1)
    expect(r.ids()).toBe('later,skip')
  })

  it('stops after two speaker deadlines even if both answers arrive later', async () => {
    const r = await setup()
    await r.step(595)
    r.idle(5)
    r.time.advance(12)
    await flush()
    await r.step(60)
    expect(r.of('desk.log').filter(item => item.why === 'late').length).toBe(2)
    expect(r.said().length).toBe(0)
    expect(r.stored.ledger!.entries[0]?.again).toBeUndefined()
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

  it.each(['launch', 'timeout'])('preserves a pending repeat after an auth helper %s failure', async (error) => {
    const r = await setup()
    await r.step(600)
    await r.pick('later')
    r.agenda.fails.auth = error
    r.handle({ v: 1, type: 'desk.auth', entity: 'events' })
    await flush()
    delete r.agenda.fails.auth
    expect(r.host.running).toEqual(['calendar'])
    await r.step(320)
    expect(r.said().length).toBe(2)
    expect(r.ids()).toBe('join,skip')
  })

  it('does not apply a pre-handover denial to a different owner’s incoming snooze', async () => {
    const r = await agendaRig({ items: ['calendar'], told: false, agenda: { access: 'denied' } })
    const t = at(10)
    const entry = { h: '00000004', t, again: t + 300, snoozed: true }
    r.handle({ v: 1, type: 'desk.reminded', entries: [entry] })
    r.agenda.access = 'full'
    r.handle({ v: 1, type: 'desk.calendar' })
    await flush()
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    await r.step(10)
    expect(r.stored.ledger!.entries).toEqual([entry])
  })

  it.each(['full', 'denied'])('leaves the shared ledger alone before handover (%s)', async (access) => {
    const t = at(10)
    const entry = { h: '00000003', t, again: t + 300, snoozed: true }
    const r = await agendaRig({ items: ['calendar'], told: false, agenda: { access }, ledger: { since: t, entries: [entry] } })
    r.agenda.access = 'denied'
    r.handle({ v: 1, type: 'desk.calendar' })
    await r.step(10)
    expect(r.stored.ledger!.entries).toEqual([entry])
    expect(r.of('desk.reminded').length).toBe(0)
  })
})
