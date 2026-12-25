import type { DoneEntry } from '../shared/desk'

import { describe, expect, it } from 'vitest'

import { MAX_DONE_ENTRIES } from '../shared/desk'
import { fingerprint, KEEP_SECONDS, Ledger } from './ledger'

const ledger = (entries: DoneEntry[] = []) => {
  const told: DoneEntry[] = []
  const list = new Ledger({ since: 0, entries }, changed => told.push(...changed))
  return { list, told }
}

describe('the numbers of the done list', () => {
  // `ledger_spec.lua` has the same values: the two sides must name a reminder alike.
  it('are the same here and in Hammerspoon', () => {
    expect(fingerprint('r', 'A', 1800000000)).toBe('2b0dee9d')
    expect(fingerprint('e', 'ev1', 1800000300.7)).toBe('0b42f444')
    expect(fingerprint('r', '待办', 1800000000)).toBe('59b05061')
  })
})

describe('the done list', () => {
  it('tells apart what waits from what is done', () => {
    const { list, told } = ledger()
    list.wait('00000001', 10)
    expect(list.isDone('00000001')).toBe(false)
    expect(list.get('00000001')).toEqual({ h: '00000001', t: 10, again: 10 })
    list.done('00000001', 20)
    expect(list.isDone('00000001')).toBe(true)
    list.wait('00000001', 30)
    expect(list.isDone('00000001')).toBe(true)
    expect(told).toHaveLength(2)
  })

  it('keeps that "later" was picked', () => {
    const { list } = ledger()
    list.later('00000001', 10, 610)
    list.done('00000001', 700)
    expect(list.get('00000001')).toEqual({ h: '00000001', t: 700, snoozed: true })
  })

  it('takes the newer entry of the other side, and tells nothing back', () => {
    const { list, told } = ledger([{ h: '00000001', t: 10, again: 10 }])
    expect(list.merge([{ h: '00000001', t: 20 }, { h: '00000002', t: 5 }])).toBe(true)
    expect(list.isDone('00000001')).toBe(true)
    expect(list.merge([{ h: '00000001', t: 15, again: 15 }])).toBe(false)
    expect(told).toEqual([])
  })

  it('does not wait again for what is done here and not yet known there', () => {
    const { list } = ledger([{ h: '00000001', t: 10 }])
    list.merge([{ h: '00000001', t: 20, again: 20 }])
    expect(list.isDone('00000001')).toBe(true)
    // A "later" that was picked after it was said is newer.
    list.merge([{ h: '00000001', t: 30, again: 630, snoozed: true }])
    expect(list.isDone('00000001')).toBe(false)
  })

  it('forgets old entries, and holds no more than one message takes', () => {
    const { list } = ledger([{ h: '00000001', t: 0 }])
    list.done('00000002', KEEP_SECONDS + 1)
    expect(list.get('00000001')).toBeUndefined()
    for (let i = 0; i < MAX_DONE_ENTRIES + 5; i += 1)
      list.done(i.toString(16).padStart(8, '0'), KEEP_SECONDS + 2 + i)
    expect(list.all()).toHaveLength(MAX_DONE_ENTRIES)
  })
})
