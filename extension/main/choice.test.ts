import type { StageInbound } from '../shared'

import { safeParse } from 'valibot'
import { describe, expect, it } from 'vitest'

import { choiceListSchema } from '../shared/choices'

import { CARD_TICK_MS, Choices } from './choice'
import { FakeClock } from './test-support'

const items = [{ id: 'done', label: '完成' }, { id: 'later', label: '稍后' }]
const offer = { items, ttlMs: 60_000 }

function setup() {
  const clock = new FakeClock()
  const stage: StageInbound[] = []
  const desk: Array<[number, string]> = []
  const answers: Array<[number, string | undefined]> = []
  const state = { blocked: false }
  const choices = new Choices({
    clock,
    blocked: () => state.blocked,
    stage: message => stage.push(message),
    pickDesk: (ticket, id) => desk.push([ticket, id]),
    answer: (id, pick) => answers.push([id, pick]),
  })
  const shown = () => stage.flatMap(message => message.type === 'choices.show' ? [message] : [])
  const click = (id: string, ticket = shown().at(-1)!.ticket): void => choices.picked(ticket, id)
  return { clock, stage, desk, answers, state, choices, shown, click }
}

describe('the card under her bubble', () => {
  it('shows the buttons, and uses a card one time', () => {
    const t = setup()
    expect(t.choices.show({ kind: 'desk', ticket: 3 }, offer)).toBe(true)
    expect(t.shown()).toMatchObject([{ items, ttlMs: 60_000 }])
    t.click('later')
    t.click('later')
    expect(t.desk).toEqual([[3, 'later']])
    expect(t.stage.at(-1)).toEqual({ v: 1, type: 'choices.hide' })
    expect(t.choices.open).toBe(false)
    expect(t.clock.pending).toBe(0)
  })

  it('goes when its time is over, and a sender hears that it is gone', () => {
    const t = setup()
    t.choices.show({ kind: 'sender', id: 8 }, offer)
    t.clock.advance(60_000 - CARD_TICK_MS)
    expect(t.choices.open).toBe(true)
    t.clock.advance(CARD_TICK_MS * 2)
    expect(t.choices.open).toBe(false)
    expect(t.answers).toEqual([[8, undefined]])
    expect(t.clock.pending).toBe(0)
  })

  it('gives the place to a new card, which keeps the bubble', () => {
    const t = setup()
    t.choices.show({ kind: 'sender', id: 8 }, offer)
    const first = t.shown()[0]!.ticket
    t.choices.show({ kind: 'desk', ticket: 1 }, offer)
    expect(t.stage.at(-2)).toEqual({ v: 1, type: 'choices.hide', keepBubble: true })
    expect(t.answers).toEqual([[8, undefined]])
    t.click('done', first)
    expect(t.desk).toEqual([])
    t.click('done')
    expect(t.desk).toEqual([[1, 'done']])
  })

  it('takes no id that is not on it', () => {
    const t = setup()
    t.choices.show({ kind: 'desk', ticket: 1 }, offer)
    t.click('join')
    expect(t.desk).toEqual([])
    expect(t.choices.open).toBe(true)
  })

  // A lock, a game, do-not-disturb, a full screen, or a lift of her: the main layer says so in one word.
  it('does not open, does not take a click, and goes while she may not be clicked', () => {
    const t = setup()
    t.state.blocked = true
    expect(t.choices.show({ kind: 'desk', ticket: 1 }, offer)).toBe(false)
    expect(t.stage).toEqual([])
    t.state.blocked = false
    t.choices.show({ kind: 'desk', ticket: 2 }, offer)
    t.state.blocked = true
    t.click('done')
    expect(t.desk).toEqual([])
    t.clock.advance(CARD_TICK_MS)
    expect(t.choices.open).toBe(false)
  })

  it('tells a sender of its pick', () => {
    const t = setup()
    t.choices.show({ kind: 'sender', id: 8 }, offer)
    t.click('done')
    expect(t.answers).toEqual([[8, 'done']])
    expect(t.desk).toEqual([])
  })

  it('closes a card of a watcher for a line of the sender, and no card of the sender', () => {
    const t = setup()
    t.choices.show({ kind: 'sender', id: 8 }, offer)
    t.choices.closeDesk()
    expect(t.choices.open).toBe(true)
    t.choices.show({ kind: 'desk', ticket: 1 }, offer)
    t.choices.closeDesk()
    expect(t.choices.open).toBe(false)
    expect(t.stage.at(-1)).toEqual({ v: 1, type: 'choices.hide', keepBubble: true })
  })

  it('closes the card that the sender names, without an answer', () => {
    const t = setup()
    t.choices.show({ kind: 'sender', id: 8 }, offer)
    t.choices.closeSender(7)
    expect(t.choices.open).toBe(true)
    t.choices.closeSender(8)
    expect(t.choices.open).toBe(false)
    expect(t.answers).toEqual([])
  })

  it('leaves no timer after a stop', () => {
    const t = setup()
    t.choices.show({ kind: 'desk', ticket: 1 }, offer)
    t.choices.stop()
    expect(t.clock.pending).toBe(0)
  })
})

describe('the buttons that a card may have', () => {
  it('are one to four, each with its own short id and a word', () => {
    expect(safeParse(choiceListSchema, items).success).toBe(true)
    const one = (id: string, label = '好') => ({ id, label })
    for (const bad of [[], ['完成'], [one('Done')], [one('a b')], [one('完成')], [one('a.b')], [one('a', '')], [one('a'), one('a')], ['a', 'b', 'c', 'd', 'e'].map(id => one(id))])
      expect(safeParse(choiceListSchema, bad).success, JSON.stringify(bad)).toBe(false)
  })
})
