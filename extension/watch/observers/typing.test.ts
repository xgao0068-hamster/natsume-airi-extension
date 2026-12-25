/**
 * The rhythm of your typing (PRO-1340). The cases of the section "打字节奏" of `notice_spec.lua` come first, one
 * for one, then what the watcher does with the helper.
 */
import type { Typing } from './typing'

import { describe, expect, it } from 'vitest'

import { at, rig } from '../test-support'
import { newTyping, parseTypingLine, typed, typingEval } from './typing'

/** `keys` keys in each of `minutes` minutes, the first `deletes` of each minute delete. */
function typeMinutes(state: Typing, from: number, minutes: number, keys: number, deletes: number): void {
  for (let minute = 0; minute < minutes; minute += 1) {
    for (let i = 1; i <= keys; i += 1)
      typed(state, from + minute * 60 + i * 0.5, 1, i <= deletes ? 1 : 0)
  }
}

describe('the count of the keys', () => {
  it('does not call usual typing stuck (one in ten deletes)', () => {
    const state = newTyping()
    typeMinutes(state, at(14), 10, 40, 4)
    expect(typingEval(state, at(14) + 9 * 60 + 30)).toMatchObject({ stuck: false, keys: 400 })
  })

  it('calls it stuck when you type and delete for minutes (four in ten delete)', () => {
    const state = newTyping()
    typeMinutes(state, at(14), 10, 30, 12)
    expect(typingEval(state, at(14) + 9 * 60 + 30)).toMatchObject({ stuck: true, churn: 10 })
  })

  it('takes no few keys, and no deleting of only a minute or two', () => {
    const few = newTyping()
    typeMinutes(few, at(14), 10, 8, 4)
    expect(typingEval(few, at(14) + 9 * 60 + 30).stuck).toBe(false)
    const short = newTyping()
    typeMinutes(short, at(14), 8, 40, 2)
    typeMinutes(short, at(14) + 8 * 60, 2, 40, 30)
    expect(typingEval(short, at(14) + 9 * 60 + 30).stuck).toBe(false)
  })

  it('asks more of somebody who always deletes much', () => {
    const state = newTyping()
    state.base = 0.3
    typeMinutes(state, at(9), 10, 30, 10)
    expect(typingEval(state, at(9) + 9 * 60 + 30).stuck).toBe(false)
  })

  it('counts a long pause, not a walk away, and drops old minutes', () => {
    const state = newTyping()
    typed(state, at(9), 1, 0)
    typed(state, at(9) + 40, 1, 0)
    typed(state, at(9) + 40 + 400, 1, 0)
    expect(typingEval(state, at(9) + 440).pauses).toBe(1)
    expect(typingEval(state, at(9) + 700).pauses).toBe(0)
    typingEval(state, at(9) + 3600)
    expect(state.buckets.size).toBe(0)
  })

  it('reads only the two numbers of the helper', () => {
    expect(parseTypingLine('{"permission":false}')).toEqual({ permission: false })
    expect(parseTypingLine('{"typed":{"n":7,"del":2}}')).toEqual({ keys: 7, deletes: 2 })
    for (const line of ['{"key":"s"}', '{"typed":{"n":2,"del":3}}', '{"typed":{"n":0,"del":0}}', '{"typed":{"n":1.5,"del":0}}', 'null', 'x'])
      expect(parseTypingLine(line), line).toBeUndefined()
  })
})

describe('the watcher of the typing', () => {
  const start = (options: Parameters<typeof rig>[0] = {}) => rig({ now: at(0), items: ['typing', 'notice'], ...options })
  const allow = (r: ReturnType<typeof rig>) => r.helper('keys')!.line('{"permission":true}')
  /** Types for this many minutes without a rest of the Mac, `deletes` of each 30 keys delete. */
  const typing = (r: ReturnType<typeof rig>, minutes: number, deletes: number) => {
    for (let i = 0; i < minutes; i += 1) {
      r.helper('keys')!.line(JSON.stringify({ typed: { n: 30, del: deletes } }))
      r.pass(60, 30)
    }
  }
  /** Typing and deleting. */
  const churn = (r: ReturnType<typeof rig>, minutes: number) => typing(r, minutes, 12)

  it('asks the helper to count, and is not taken until it may listen', () => {
    const r = start()
    expect(r.helper('keys')!.sent).toEqual(['count on'])
    expect(r.running()).toEqual(['notice'])
    r.helper('keys')!.line('{"permission":false}')
    expect(r.running()).toEqual(['notice'])
    expect(r.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'typing', why: 'no-permission' }))
    allow(r)
    expect(r.running()).toEqual(['typing', 'notice'])
  })

  it('makes late come after half the time, and tells Hammerspoon that you look stuck', () => {
    const r = start()
    allow(r)
    // Usual typing for most of the hour, then you get stuck.
    typing(r, 55, 3)
    expect(r.said()).toEqual([])
    churn(r, 8)
    expect(r.said().map(line => line.kind)).toEqual(['lateStuck'])
    expect(r.state()).toMatchObject({ stuck: true })
    // Only that it changed, with no count.
    expect(r.of('desk.log').filter(message => message.kind === 'typing')).toMatchObject([{ why: 'stuck' }])
  })

  it('no longer calls it stuck when deleting much has become your usual', () => {
    const r = start()
    allow(r)
    churn(r, 62)
    // The usual part follows you, as in `notice.lua`: an hour of it is not a sign of anything.
    expect(r.state()).toMatchObject({ stuck: false })
    expect(r.said()).toEqual([])
    expect(r.of('desk.log').filter(message => message.kind === 'typing')).toMatchObject([{ why: 'stuck' }, { why: 'fine' }])
  })

  it('counts by itself while it may, whatever Hammerspoon says', () => {
    const r = start()
    allow(r)
    r.hs({ stuck: true })
    r.pass(3600 + 120, 30)
    expect(r.texts()).toEqual([])
  })

  it('leaves the word to Hammerspoon without the permission, and after the helper gave up', () => {
    const without = start()
    without.helper('keys')!.line('{"permission":false}')
    without.hs({ stuck: true })
    without.pass(3600 + 120, 30)
    expect(without.said().map(line => line.kind)).toEqual(['lateStuck'])
    const lost = start()
    allow(lost)
    lost.helper('keys')!.gaveUp()
    expect(lost.running()).toEqual(['notice'])
    lost.hs({ stuck: true })
    lost.pass(3600 + 120, 30)
    expect(lost.said().map(line => line.kind)).toEqual(['lateStuck'])
  })

  it('counts nothing that you press in a game', () => {
    const r = start()
    allow(r)
    r.main({ game: true })
    churn(r, 10)
    r.main()
    r.pass(20, 30)
    expect(r.of('desk.log').filter(message => message.kind === 'typing')).toEqual([])
  })

  it('counts nothing while it is switched off, and no longer says that you are stuck', () => {
    const off = start({ config: { noticeTyping: false } })
    expect(off.helpers).toEqual([])
    expect(off.running()).toEqual(['typing', 'notice'])
    const r = start()
    allow(r)
    churn(r, 6)
    expect(r.state()).toMatchObject({ stuck: true })
    r.handle({ v: 1, type: 'desk.config', config: { notice: false } })
    expect(r.helper('keys')).toBeUndefined()
    expect(r.state()).toMatchObject({ stuck: false })
  })
})
