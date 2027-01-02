import { describe, expect, it } from 'vitest'

import { agendaRig, flush } from '../agenda-test-support'
import { at } from '../test-support'
import { OSU_APPS } from './osu'

const first = { id: 'a', title: '示例甲', start: at(10, 12), end: at(10, 15) }
const second = { ...first, id: 'b', title: '示例乙' }

async function game(events = [first], osuSummary = true, now = at(10)) {
  const r = await agendaRig({ now, items: ['osuday', 'calendar'], config: { osuSummary, osuWrist: 1 }, agenda: { events } })
  const enter = () => {
    r.sense({ kind: 'front', bundle: [...OSU_APPS][0]! })
    r.main({ game: true })
  }
  enter()
  const from = r.time.now()
  r.osu.lines.push({ ev: 'enter', at: from, screen: 'SoloPlayer', id: 'p' }, { ev: 'enter', at: from + 90, screen: 'SoloResultsScreen', id: 'r' })
  await r.step(125)
  expect(r.of('desk.log').some(log => log.event === 'hold' && log.kind === 'event')).toBe(events.length > 0)
  const change = () => r.agenda.changed()
  const leave = async (running = false) => {
    r.osu.running = running
    r.main({})
    r.sense({ kind: 'front', bundle: 'com.apple.finder' })
    r.time.advance(3)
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
  it.each(['denied', 'restricted', 'write', 'gone'])('keeps the rest of the summary on %s', async (access) => {
    const r = await game()
    r.end()
    if (access === 'gone') {
      r.agenda.gone()
    }
    else {
      r.agenda.access = access
      r.change()
    }
    await r.leave()
    const line = await r.finish()
    expect(line.includes(first.title)).toBe(false)
    expect(line.includes('今天 1 首') && line.includes('手腕')).toBe(true)
  })

  it.each(['delete', 'move', 'all day', 'rename'])('names what the calendar has when it is said: %s', async (change) => {
    const r = await game()
    r.agenda.events = change === 'delete'
      ? []
      : [{ ...first, ...(change === 'move' ? { start: at(10, 14) } : change === 'rename' ? { title: second.title } : { allDay: true }) }]
    r.change()
    r.end()
    await r.leave()
    const line = await r.finish()
    expect(line.includes(first.title)).toBe(false)
    expect(line.includes(second.title)).toBe(change === 'rename')
  })

  it('names the ended ones in order, without asking the helper', async () => {
    const r = await game([first, second])
    r.end()
    await r.leave()
    expect((await r.finish()).includes('错过了：示例甲、示例乙。')).toBe(true)
    expect(r.agenda.calls).toEqual([])
  })

  it.each([true, false])('protects names saved while away, returning = %s', async (back) => {
    const r = await game()
    r.end()
    await r.leave(true)
    if (back)
      r.enter()
    r.agenda.access = 'denied'
    r.change()
    r.agenda.access = 'full'
    r.change()
    if (back)
      await r.leave()
    else
      r.time.advance(900)
    await flush()
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().filter(line => line.kind === 'osuDone').length).toBe(1)
  })

  it.each(['stop', 'return', 'revoked'])('takes the names at the actual turn, after the gap: %s', async (action) => {
    const r = await game()
    r.end()
    r.handle({ v: 1, type: 'desk.spent', kind: 'download' })
    await r.leave()
    expect(r.said().length).toBe(0)
    if (action === 'stop')
      r.host.stop()
    if (action === 'return')
      r.enter()
    if (action === 'revoked') {
      r.agenda.access = 'denied'
      r.change()
    }
    r.time.advance(40)
    await flush()
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().length).toBe(action === 'revoked' ? 1 : 0)
  })

  it.each(['off', 'empty', 'disabled', 'muted'])('names nothing when %s', async (mode) => {
    const r = await game(mode === 'empty' ? [] : [first], mode !== 'off')
    r.end()
    if (mode === 'disabled')
      r.handle({ v: 1, type: 'desk.config', config: { eventLead: 0 } })
    if (mode === 'muted')
      r.handle({ v: 1, type: 'desk.config', config: { lineOverrides: { event: '-' } } })
    await r.leave()
    r.time.advance(40)
    expect(r.texts().some(line => line.includes(first.title))).toBe(false)
    expect(r.said().filter(line => line.kind === 'osuDone').length).toBe(mode === 'off' ? 0 : 1)
  })

  it('says an ongoing event as an ordinary reminder only', async () => {
    const r = await game([{ ...first, end: at(11) }])
    r.end()
    await r.leave()
    r.time.advance(10)
    await flush()
    expect(r.said().map(line => line.kind)).toEqual(['osuDone', 'event'])
    expect(r.texts().map(line => line.includes(first.title))).toEqual([false, true])
  })

  it('drops only the changed occurrence while away', async () => {
    const r = await game([first, second])
    r.end()
    await r.leave(true)
    r.agenda.events = [{ ...first, start: at(11), end: at(12) }, second]
    r.change()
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
    r.change()
    r.agenda.access = 'full'
    r.change()
    expect((await r.finish()).includes(first.title)).toBe(false)
  })

  it('names the occurrence that ended beside a later one of the same event', async () => {
    const r = await game([first, { ...first, start: at(15), end: at(16) }])
    r.end()
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(true)
  })

  it('does not name an event of yesterday that the list of today has no more', async () => {
    const r = await game([{ ...first, start: at(23, 20, 0), end: at(23, 50, 0) }], true, at(23, 8, 0))
    r.time.advance(at(0, 5, 1) - r.time.now())
    r.agenda.events = []
    r.change()
    await r.leave()
    expect((await r.finish()).includes(first.title)).toBe(false)
  })
})
