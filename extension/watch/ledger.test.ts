import type { DoneEntry } from '../shared/desk'

import { describe, expect, it } from 'vitest'

import { MAX_DONE_ENTRIES } from '../shared/desk'
import { fingerprint, KEEP_SECONDS, Ledger } from './ledger'

const ledger = (entries: DoneEntry[] = []) => {
  let saves = 0
  const list = new Ledger({ since: 0, entries }, () => saves += 1)
  return { list, saves: () => saves }
}

describe('the numbers of the done list', () => {
  // The values of `ledger_spec.lua`: a list that was kept from before still names its reminders alike.
  it('are the same here and in Hammerspoon', () => {
    expect(fingerprint('r', 'A', 1800000000)).toBe('2b0dee9d')
    expect(fingerprint('e', 'ev1', 1800000300.7)).toBe('0b42f444')
    expect(fingerprint('r', '待办', 1800000000)).toBe('59b05061')
  })
})

describe('the done list', () => {
  it('tells apart what waits from what is done', () => {
    const { list, saves } = ledger()
    list.wait('00000001', 10)
    expect(list.isDone('00000001')).toBe(false)
    expect(list.get('00000001')).toEqual({ h: '00000001', t: 10, again: 10 })
    list.done('00000001', 20)
    expect(list.isDone('00000001')).toBe(true)
    list.wait('00000001', 30)
    expect(list.isDone('00000001')).toBe(true)
    expect(saves()).toBe(2)
  })

  it('keeps that "later" was picked', () => {
    const { list } = ledger()
    list.later('00000001', 10, 610)
    list.done('00000001', 700)
    expect(list.get('00000001')).toEqual({ h: '00000001', t: 700, snoozed: true })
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
