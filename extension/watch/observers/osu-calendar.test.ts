import { describe, expect, it } from 'vitest'

import { agendaRig, flush } from '../agenda-test-support'
import { at } from '../test-support'
import { OSU_APPS } from './osu'

const first = { id: 'a', title: '示例甲', start: at(10, 12), end: at(10, 15) }
const second = { ...first, id: 'b', title: '示例乙' }

async function game(events = [first], osuSummary = true, now = at(10)) {
  const r = await agendaRig({ now, items: ['osuday', 'calendar'], config: { osuSummary, osuWrist: 1 }, agenda: { events } })
  r.hs()
  const enter = () => {
    r.sense({ kind: 'front', bundle: [...OSU_APPS][0]! })
    r.main({ game: true })
  }
  enter()
  const from = r.time.now()
  r.osu.lines.push({ ev: 'enter', at: from, screen: 'SoloPlayer', id: 'p' }, { ev: 'enter', at: from + 90, screen: 'SoloResultsScreen', id: 'r' })
  await r.step(125)
  expect(r.of('desk.log').some(log => log.event === 'hold' && log.kind === 'event')).toBe(events.length > 0)
  const change = async () => {
    r.handle({ v: 1, type: 'desk.calendar' })
    await flush()
  }
  const leave = async (running = false, missed: string[] = [], duringCheck?: () => void) => {
    r.osu.running = running
    r.main({})
    r.sense({ kind: 'front', bundle: 'com.apple.finder' })
    r.time.advance(3)
    await flush()
    r.facts({ missed, bed: true })
    duringCheck?.()
    await flush()
  }
  const finish = async () => {
    r.time.advance(40)
    await flush()
    expect(r.said().map(line => line.kind)).toEqual(['osuDone'])
    expect(r.of('desk.notify')).toHaveLength(0)
    expect(JSON.stringify([r.logs(), r.stored, [...r.cache], r.agenda.calls]).includes(first.title)).toBe(false)
    return r.texts()[0]!
  }
  return Object.assign(r, { enter, change, leave, finish, end: () => r.time.advance(900) })
}

describe('calendar names in the osu! summary', () => {
  it.each(['denied', 'restricted', 'write', 'timeout', 'hang'])('keeps the rest of the summary on %s', async (access) => {
    const r = await game()
    r.end()
    if (access === 'timeout' || access === 'hang')
      r.agenda.fails.auth = access
    else
      r.agenda.access = access
    await r.leave(false, ['示例丙'])
    r.time.advance(1)
    expect(r.said().length).toBe(1)
    const line = await r.finish()
    expect(line.includes(first.title)).toBe(false)
    expect(line.includes('错过了：示例丙。') && line.includes('今天 1 首') && line.includes('手腕') && line.includes('睡')).toBe(true)
  })

  it.each(['delete', 'move', 'all day', 'rename', 'revoke'])('remembers a confirmed change even after another read: %s', async (change) => {
    const r = await game()
    if (change === 'revoke')
      r.agenda.access = 'denied'
    else
      r.agenda.events = change === 'delete' ? [] : [{ ...first, ...(
        change === 'move' ? { start: at(10, 14) } : change === 'rename' ? { title: second.title } : { allDay: true }
      ) }]
    await r.change()
    r.agenda.access = 'full'
    r.agenda.events = [first]
    await r.change()
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    r.end()
    const before = r.agenda.calls.length
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(false)
    expect(r.agenda.calls.length).toBe(before)
  })

  it('keeps ended events in order despite an empty refresh and checks only access once', async () => {
    const r = await game([first, second])
    r.end()
    r.agenda.events = []
    await r.change()
    const before = r.agenda.calls.length
    await r.leave(false, ['示例丙'])
    expect((await r.finish()).includes('错过了：示例甲、示例乙、示例丙。')).toBe(true)
    expect(r.agenda.calls.slice(before)).toEqual([['auth', '--entity', 'events']])
  })

  it.each([true, false])('protects names saved while away, returning = %s', async (back) => {
    const r = await game()
    r.end()
    const before = r.agenda.calls.length
    await r.leave(true)
    expect(r.agenda.calls.length).toBe(before)
    if (back)
      r.enter()
    r.agenda.access = 'denied'
    await r.change()
    r.agenda.access = 'full'
    await r.change()
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    if (back)
      await r.leave()
    else
      r.time.advance(900)
    await flush()
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().filter(line => line.kind === 'osuDone').length).toBe(1)
  })

  it('checks at the actual turn, after the gap', async () => {
    const r = await game()
    r.end()
    r.handle({ v: 1, type: 'desk.spent', kind: 'download' })
    const before = r.agenda.calls.length
    await r.leave()
    expect(r.said().length).toBe(0)
    expect(r.agenda.calls.length).toBe(before)
    r.agenda.access = 'denied'
    r.time.advance(3)
    await flush()
    expect((await r.finish()).includes(first.title)).toBe(false)
    expect(r.agenda.calls.slice(before)).toEqual([['auth', '--entity', 'events']])
  })

  it.each(['stop', 'return', 'late', 'changed'])('does not reuse a pending full answer after %s', async (action) => {
    const r = await game()
    r.end()
    await r.leave(false, [], () => {
      if (action === 'stop')
        r.host.stop()
      else if (action === 'return')
        r.enter()
      else if (action === 'late')
        r.time.advance(1)
      else {
        r.agenda.access = 'denied'
        r.handle({ v: 1, type: 'desk.calendar' })
      }
    })
    r.time.advance(40)
    await flush()
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().length).toBe(action === 'stop' || action === 'return' ? 0 : 1)
  })

  it.each(['off', 'empty', 'disabled', 'muted', 'unconfirmed change'])('does no extra work when %s', async (mode) => {
    const r = await game(mode === 'empty' ? [] : [first], mode !== 'off')
    r.end()
    if (mode === 'disabled')
      r.handle({ v: 1, type: 'desk.config', config: { eventLead: 0 } })
    if (mode === 'muted')
      r.handle({ v: 1, type: 'desk.config', config: { lineOverrides: { event: '-' } } })
    if (mode === 'unconfirmed change') {
      r.agenda.fails.events = 'timeout'
      await r.change()
    }
    const before = r.agenda.calls.length
    await r.leave(false, ['示例丙'])
    r.time.advance(40)
    expect(r.agenda.calls.length).toBe(before)
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().filter(line => line.kind === 'osuDone').length).toBe(mode === 'off' ? 0 : 1)
    if (mode !== 'off')
      expect(r.texts()[0]?.includes('示例丙')).toBe(true)
  })

  it('rechecks an ongoing event as an ordinary reminder only', async () => {
    const r = await game([{ ...first, end: at(11) }])
    r.end()
    const before = r.agenda.calls.length
    await r.leave()
    expect(r.agenda.calls.length).toBe(before)
    // Run the catch-up timers without a periodic calendar refresh.
    r.time.advance(10)
    await flush()
    expect(r.said().map(line => line.kind)).toEqual(['osuDone', 'event'])
    expect(r.texts().map(line => line.includes(first.title))).toEqual([false, true])
    expect(r.agenda.calls.slice(before)).toEqual([['events']])
  })

  it('drops only the changed occurrence while away', async () => {
    const r = await game([first, second])
    r.end()
    await r.leave(true)
    r.agenda.events = [{ ...first, start: at(11), end: at(12) }]
    await r.change()
    r.time.advance(900)
    await flush()
    const summaries = r.said().filter(line => line.kind === 'osuDone')
    expect(summaries.length).toBe(1)
    expect(summaries[0]!.text.includes(first.title)).toBe(false)
    expect(summaries[0]!.text.includes(second.title)).toBe(true)
  })

  it('cannot replay an ongoing event from a revoked generation', async () => {
    const r = await game([{ ...first, end: at(11) }])
    r.end()
    await r.leave()
    r.agenda.access = 'denied'
    await r.change()
    r.agenda.access = 'full'
    await r.change()
    r.handle({ v: 1, type: 'desk.told', items: ['calendar'] })
    expect((await r.finish()).includes(first.title)).toBe(false)
  })

  it('does not mistake a known later occurrence for a move', async () => {
    const later = { ...first, start: at(15), end: at(16) }
    const r = await game([first, later])
    r.end()
    r.agenda.events = [later]
    await r.change()
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(true)
  })

  it('rejects a missing event when the list started before its end but arrived later', async () => {
    const r = await game()
    r.time.advance(first.end - r.time.now() - 1)
    r.agenda.events = []
    const before = r.agenda.calls.length
    r.handle({ v: 1, type: 'desk.calendar' })
    // Let auth finish and capture the empty list, but do not deliver it yet.
    await Promise.resolve()
    await Promise.resolve()
    expect(r.agenda.calls.slice(before)).toEqual([['auth', '--entity', 'events'], ['events']])
    r.time.advance(2)
    await flush()
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(false)
  })

  it('uses the list start even when the permission check began before the end', async () => {
    const r = await game()
    r.time.advance(first.end - r.time.now() - 1)
    r.agenda.events = []
    const before = r.agenda.calls.length
    r.handle({ v: 1, type: 'desk.calendar' })
    expect(r.agenda.calls.slice(before)).toEqual([['auth', '--entity', 'events']])
    r.time.advance(2)
    await flush()
    expect(r.agenda.calls.slice(before + 1)).toEqual([['events']])
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(true)
  })

  it.each(['daily', 'no sibling', 'moved', 'renamed'])('handles the rolling two-day window at midnight: %s', async (mode) => {
    // October 31 to November 2 crosses a clock change in some local zones.
    const occurrence = (day: number) => ({ ...first, start: at(23, 20, day), end: at(23, 50, day) })
    const next = occurrence(1)
    const r = await game(mode === 'no sibling' ? [occurrence(0)] : [occurrence(0), next], true, at(23, 8, 0))
    r.time.advance(at(0, 5, 1) - r.time.now())
    const added = occurrence(2)
    if (mode === 'moved')
      added.start += 60
    if (mode === 'renamed')
      added.title = second.title
    r.agenda.events = mode === 'no sibling' ? [added] : [next, added]
    await r.change()
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(mode === 'daily')
  })
})
