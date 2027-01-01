import type { AiriChatState } from '../shared'
import type { Greeting, GreetingSlot } from '../shared/greetings'
import type { GreetHost, SummonState } from './raycast-greet'
import type { Performance } from './triggers'

import { describe, expect, it } from 'vitest'

import { GREETING_JAPANESE, GREETING_TIMES, GREETINGS } from '../shared/greetings'
import { hasSimplified, speakable } from '../voice/text'
import { MOVES, pickGreeting, planSummon, RaycastGreeting } from './raycast-greet'
import { FakeClock, flush } from './test-support'

const STATE: SummonState = { hidden: false, game: false, quiet: false, silenced: false, voice: true, posture: 'standing', turned: false, travelling: false, talking: false }
/** A time of a day, by the local clock. */
const at = (hour: number, day = 10): number => new Date(2026, 2, day, hour).getTime()

describe('what a call of Raycast gets (PRO-1262)', () => {
  it('is a curtsy and a greeting when she stands or sits', () => {
    expect(planSummon(STATE, at(9), at(12))).toMatchObject({ move: 'curtsy', greet: 'longAgo' })
    expect(planSummon({ ...STATE, posture: 'sitting' }, at(11), at(12))).toEqual({ move: 'curtsy', greet: 'day' })
  })

  it('is only a nod, with no words, within 20 seconds of the call before', () => {
    const before = at(12)
    expect(planSummon(STATE, before, before + GREETING_TIMES.repeatMs - 1)).toEqual({ move: 'nod' })
    expect(planSummon(STATE, before, before + GREETING_TIMES.repeatMs)).toEqual({ move: 'curtsy', greet: 'day' })
    expect(MOVES.nod).toMatchObject({ face: 'smile', action: 'nod' })
  })

  it('is nothing while she is hidden, in a game, held, or in the air', () => {
    for (const state of [{ hidden: true }, { game: true }, { posture: 'held' as const }, { posture: 'air' as const }])
      expect(planSummon({ ...STATE, ...state }, undefined, at(12))).toBeUndefined()
  })

  it('is nothing while she is quiet', () => {
    expect(planSummon({ ...STATE, quiet: true }, undefined, at(12))).toBeUndefined()
  })

  it('is a light curtsy with no words while she may not be heard, as when muted or in a meeting', () => {
    expect(planSummon({ ...STATE, silenced: true }, undefined, at(12))).toEqual({ move: 'curtsyLight' })
  })

  it('is a curtsy with no words while her voice stays with Hammerspoon, or while a talk goes on', () => {
    expect(planSummon({ ...STATE, voice: false }, undefined, at(12))).toEqual({ move: 'curtsy' })
    expect(planSummon({ ...STATE, talking: true }, undefined, at(12))).toEqual({ move: 'curtsy' })
  })

  it('is a bow of the head when her side is to you, or she is on a trip, so there is no time for more', () => {
    expect(planSummon({ ...STATE, turned: true }, undefined, at(12))).toEqual({ move: 'nod', greet: 'first' })
    expect(planSummon({ ...STATE, travelling: true }, undefined, at(12))).toEqual({ move: 'nod', greet: 'first' })
  })

  it('picks the part of the greetings by the time and the occasion', () => {
    const greet = (before: number | undefined, wall: number) => planSummon(STATE, before, wall)?.greet
    expect(greet(at(8), at(9))).toBe('morning')
    expect(greet(at(11), at(12))).toBe('day')
    expect(greet(at(17), at(18))).toBe('evening')
    expect(greet(at(22), at(23))).toBe('night')
    expect(greet(at(1), at(2))).toBe('night')
    expect(greet(undefined, at(9))).toBe('first')
    expect(greet(at(20, 9), at(9))).toBe('first')
    expect(greet(at(8), at(8 + 3))).toBe('longAgo')
    // Late at night the word of care comes first, also for the first call of the day.
    expect(greet(undefined, at(1))).toBe('night')
    // The day turns at 6: a call at 2 was still the day before.
    expect(greet(at(2), at(7))).toBe('first')
  })
})

describe('the greetings', () => {
  it('have at least three lines for each time, all Japanese that the voice may say', () => {
    for (const slot of Object.keys(GREETINGS) as GreetingSlot[])
      expect(GREETINGS[slot].length, slot).toBeGreaterThanOrEqual(3)
    for (const line of GREETING_JAPANESE) {
      expect(speakable(line), line).toBe(true)
      expect(hasSimplified(line), line).toBe(false)
    }
    expect(new Set(GREETING_JAPANESE).size).toBe(GREETING_JAPANESE.length)
  })

  it('never give the same line two times in a row', () => {
    for (const slot of Object.keys(GREETINGS) as GreetingSlot[]) {
      for (const random of [0, 0.5, 0.999]) {
        let last: string | undefined
        for (let i = 0; i < 8; i += 1) {
          const next = pickGreeting(slot, last, () => random).ja
          expect(next).not.toBe(last)
          last = next
        }
      }
    }
  })
})

function host(options: { state?: Partial<SummonState>, chatState?: () => Promise<AiriChatState>, kept?: string } = {}) {
  const clock = new FakeClock()
  const performed: Performance[] = []
  const said: Greeting[] = []
  const looks: Array<{ x: number, y: number }> = []
  const written: string[] = []
  const state = { ...STATE, ...options.state }
  let attentions = 0
  const value: GreetHost = {
    clock,
    guard: (_name, callback) => callback,
    wall: () => at(12) + clock.now(),
    random: () => 0,
    state: () => state,
    attention: () => (attentions += 1),
    perform: performance => performed.push(performance),
    say: greeting => said.push(greeting),
    chatState: options.chatState,
    look: point => looks.push(point),
    store: {
      read: async () => {
        if (options.kept === undefined)
          throw new Error('missing')
        return options.kept
      },
      write: async text => void written.push(text),
    },
    notKept: () => {},
  }
  return { clock, greeting: new RaycastGreeting(value), performed, said, looks, written, state, attentions: () => attentions }
}

const PANEL = { x: 720, y: 300 }

describe('the call', () => {
  it('curtsies, looks to the panel as she comes up, and greets; the next one within 20 seconds only nods', () => {
    const t = host()
    t.greeting.appeared(PANEL)
    expect(t.performed).toEqual([{ action: 'curtsy' }])
    expect(t.said).toHaveLength(1)
    expect(t.attentions()).toBe(1)
    expect(t.looks).toEqual([])
    t.clock.advance(1000)
    expect(t.looks).toEqual([PANEL])
    t.clock.advance(4000)
    t.greeting.appeared(PANEL)
    expect(t.performed.at(-1)).toBe(MOVES.nod)
    expect(t.said).toHaveLength(1)
    t.clock.advance(GREETING_TIMES.repeatMs)
    t.greeting.appeared(PANEL)
    expect(t.performed.at(-1)).toEqual({ action: 'curtsy' })
    expect(t.said).toHaveLength(2)
    expect(t.said[1]!.ja).not.toBe(t.said[0]!.ja)
  })

  it('does not count a call that she could not answer', () => {
    const t = host({ state: { hidden: true } })
    t.greeting.appeared(PANEL)
    expect(t.performed).toEqual([])
    expect(t.attentions()).toBe(0)
    t.state.hidden = false
    t.greeting.appeared(PANEL)
    expect(t.performed).toEqual([{ action: 'curtsy' }])
  })

  it('says nothing while the official chat answers', async () => {
    const t = host({ chatState: async () => 'answering' })
    t.greeting.appeared(PANEL)
    await flush()
    t.clock.advance(1000)
    expect(t.performed).toEqual([{ action: 'curtsy' }])
    expect(t.said).toEqual([])
  })

  it('greets once when the chat is idle, and does not wait long for an answer about it', async () => {
    const idle = host({ chatState: async () => 'idle' })
    idle.greeting.appeared(PANEL)
    await flush()
    idle.clock.advance(1000)
    expect(idle.said).toHaveLength(1)

    const slow = host({ chatState: () => new Promise(() => {}) })
    slow.greeting.appeared(PANEL)
    slow.clock.advance(GREETING_TIMES.chatStateWaitMs)
    expect(slow.said).toHaveLength(1)
  })

  it('drops a greeting that is still to come when something else is to be said', async () => {
    const t = host({ chatState: async () => 'idle' })
    t.greeting.appeared(PANEL)
    t.greeting.hush()
    await flush()
    t.clock.advance(1000)
    expect(t.said).toEqual([])
    expect(t.looks).toEqual([])
  })

  it('has a switch that is on at first, is kept, and ends it all when it is off', async () => {
    const t = host()
    await t.greeting.load()
    expect(t.greeting.enabled).toBe(true)
    t.greeting.toggle()
    expect(t.written).toEqual(['{"v":1,"on":false}'])
    t.greeting.appeared(PANEL)
    expect(t.performed).toEqual([])

    const off = host({ kept: '{"v":1,"on":false}' })
    await off.greeting.load()
    expect(off.greeting.enabled).toBe(false)
  })
})
