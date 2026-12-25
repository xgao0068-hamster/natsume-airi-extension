import type { RigOptions } from '../test-support'

import { describe, expect, it } from 'vitest'

import { at, rig } from '../test-support'
import { crowded, failAsked, failPrompt, failStep, late, newFails, runStep } from './notice'

describe('a run of work', () => {
  it('goes on over a pause of less than 10 minutes, and ends at a lock', () => {
    expect(runStep(undefined, 1000, 30, false)).toBe(970)
    expect(runStep(100, 1000, 599, false)).toBe(100)
    expect(runStep(100, 1000, 600, false)).toBeUndefined()
    expect(runStep(100, 1000, 0, true)).toBeUndefined()
  })

  it('is late only after midnight and after the set hours, half of them when the typing looks stuck', () => {
    expect(late({ minute: 120, run: 2 * 3600, hours: 2 })).toBe('late')
    expect(late({ minute: 14 * 60, run: 9 * 3600, hours: 2 })).toBeUndefined()
    expect(late({ minute: 120, run: 3600, hours: 2 })).toBeUndefined()
    expect(late({ minute: 120, run: 9 * 3600, hours: 0 })).toBeUndefined()
    expect(late({ minute: 120, run: 3600, hours: 2, stuck: true })).toBe('lateStuck')
  })

  it('is not told right after a line about bed or about sitting', () => {
    const said = (kind: string, at: number) => (name: string) => name === kind ? at : undefined
    expect(crowded(said('bedtime', 0), 89 * 60)).toBe('bedtime')
    expect(crowded(said('bedtime', 0), 90 * 60)).toBeUndefined()
    expect(crowded(said('sit', 0), 19 * 60)).toBe('sit')
  })
})

describe('a command that fails again and again', () => {
  const fail = (tty: string, extra: { cmd?: string, code?: number } = {}) => ({ ev: 'fail' as const, tty, cmd: 'make', code: 2, ...extra })
  const feed = (count: number, entry = fail('t1'), need = 3, stuck = false) => {
    const state = newFails()
    let last
    for (let i = 0; i < count; i += 1)
      last = failStep(state, entry, 100 + i, { need, stuck })
    return { state, last }
  }

  it('is asked about at the third time in one terminal, and each terminal counts alone', () => {
    const { state, last } = feed(2)
    expect(last).toEqual({ why: 'not-yet' })
    expect(failStep(state, fail('t2'), 102, { need: 3 })).toEqual({ why: 'not-yet' })
    expect(failStep(state, fail('t1'), 103, { need: 3 })).toEqual({ tty: 't1', count: 3, code: 2 })
  })

  it('counts anew after a success, and drops what is older than 10 minutes', () => {
    const { state } = feed(2)
    failStep(state, { ev: 'ok', tty: 't1' }, 110, { need: 3 })
    expect(failStep(state, fail('t1'), 111, { need: 3 })).toEqual({ why: 'not-yet' })
    const old = feed(2)
    expect(failStep(old.state, fail('t1'), 900, { need: 3 })).toEqual({ why: 'not-yet' })
  })

  it('leaves out commands that return more than 0 by design', () => {
    expect(feed(5, fail('t1', { cmd: '/usr/bin/grep' })).last).toEqual({ why: 'expected' })
    expect(feed(5, fail('t1', { cmd: 'diff a b' })).last).toEqual({ why: 'expected' })
    for (const code of [127, 130])
      expect(feed(5, fail('t1', { code })).last).toEqual({ why: 'no-command' })
  })

  it('is not asked again in this terminal for half an hour, or anywhere for 15 minutes', () => {
    const { state } = feed(3)
    failAsked(state, 't1', 103)
    for (let i = 0; i < 2; i += 1)
      failStep(state, fail('t2'), 104 + i, { need: 3 })
    expect(failStep(state, fail('t2'), 106, { need: 3 })).toEqual({ why: 'just-asked' })
    for (let i = 0; i < 2; i += 1)
      failStep(state, fail('t1'), 103 + 20 * 60 + i, { need: 3 })
    expect(failStep(state, fail('t1'), 106 + 20 * 60, { need: 3 })).toEqual({ why: 'same-terminal' })
  })

  it('needs one less when the typing looks stuck, but at least 2, and 0 switches it off', () => {
    expect(feed(2, fail('t1'), 3, true).last).toEqual({ tty: 't1', count: 2, code: 2 })
    expect(feed(1, fail('t1'), 2, true).last).toEqual({ why: 'not-yet' })
    expect(feed(5, fail('t1'), 0).last).toEqual({ why: 'off' })
  })

  it('asks the model with the number of fails and the exit code, and with no name of a command', () => {
    const question = failPrompt({ count: 3, code: 2 })
    expect(question).toContain('3 次')
    expect(question).toContain('退出码 2')
    expect(question).toContain('一条命令')
    expect(question).not.toContain('「')
  })
})

describe('the lines of what she notices', () => {
  const setup = (options: RigOptions = {}) => rig({ now: at(2), items: ['notice'], ...options })
  /** Works for this long without a break. */
  const work = (r: ReturnType<typeof rig>, seconds: number) => r.pass(seconds, 30)

  it('says late one time a night', () => {
    const r = setup({ now: at(0) })
    work(r, 2 * 3600 + 120)
    expect(r.said().map(line => line.kind)).toEqual(['late'])
    expect(r.stored.state.lateNight).toBeDefined()
    work(r, 3600)
    expect(r.texts()).toHaveLength(1)
  })

  it('says nothing when a line about bed was just said by the sender', () => {
    const r = setup({ now: at(0) })
    work(r, 3600)
    r.handle({ v: 1, type: 'desk.spent', kind: 'bedtime' })
    work(r, 3700)
    expect(r.texts()).toEqual([])
  })

  it('takes the word of the sender that the typing looks stuck', () => {
    const r = setup({ now: at(0) })
    r.hs({ stuck: true })
    work(r, 3600 + 120)
    expect(r.said().map(line => line.kind)).toEqual(['lateStuck'])
  })

  it('asks after three failed commands, also with a quiet application in front', () => {
    const r = setup({ now: at(14) })
    r.hs({ appQuiet: true })
    for (let i = 0; i < 3; i += 1)
      r.sense({ kind: 'fail', entry: { ev: 'fail', tty: 't1', cmd: 'make', code: 2 } })
    expect(r.said().map(line => line.kind)).toEqual(['stuck'])
  })

  it('puts the question into the chat at a click, and the command goes nowhere', () => {
    const r = setup({ now: at(14) })
    r.hs()
    for (let i = 0; i < 3; i += 1)
      r.sense({ kind: 'fail', entry: { ev: 'fail', tty: 't1', cmd: 'cargo', code: 101 } })
    expect(r.said()).toMatchObject([{ kind: 'stuck', claimSeconds: 10 }])
    expect(r.of('desk.question')).toEqual([])
    r.click()
    expect(r.of('desk.question').map(message => message.text)).toEqual([failPrompt({ count: 3, code: 101 })])
    expect(r.of('desk.request')).toEqual([])
    expect(JSON.stringify(r.sent)).not.toContain('cargo')
  })

  it('copies what the main layer could not put into the chat box, and logs only a failure', async () => {
    const r = setup({ now: at(14) })
    r.handle({ v: 1, type: 'desk.copy', text: '一个问题' })
    expect(r.mac.copied).toEqual(['一个问题'])
    r.mac.copies = false
    r.handle({ v: 1, type: 'desk.copy', text: '另一个问题' })
    await Promise.resolve()
    expect(r.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'copy-failed' }))
    expect(JSON.stringify(r.sent)).not.toContain('问题')
  })

  it('takes the click also without Hammerspoon', () => {
    const r = setup({ now: at(14) })
    for (let i = 0; i < 3; i += 1)
      r.sense({ kind: 'fail', entry: { ev: 'fail', tty: 't1', cmd: 'make', code: 2 } })
    expect(r.said()).toMatchObject([{ kind: 'stuck', claimSeconds: 10 }])
    r.click()
    expect(r.of('desk.question')).toHaveLength(1)
  })

  it('says nothing when it is switched off', () => {
    const r = setup({ now: at(0), config: { notice: false } })
    work(r, 3 * 3600)
    for (let i = 0; i < 5; i += 1)
      r.sense({ kind: 'fail', entry: { ev: 'fail', tty: 't1', cmd: 'make', code: 2 } })
    expect(r.texts()).toEqual([])
  })
})
