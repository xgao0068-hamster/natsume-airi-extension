import type { PreviewHost } from './action-preview'

import { describe, expect, it } from 'vitest'

import { ACTION_MS } from '../shared/performances'
import { ActionPreview, PREVIEW_FACE_TAIL_MS, PREVIEW_LOAD_MS, PREVIEW_TAIL_MS } from './action-preview'
import { FACE_PREVIEW_MS, GROOVE_PREVIEW_MS } from './preview-catalog'
import { FakeClock } from './test-support'

function setup() {
  const clock = new FakeClock()
  const calls: string[] = []
  const state: { why?: string } = {}
  const host: PreviewHost = {
    clock,
    guard: (_name, callback) => callback,
    refuse: () => state.why,
    begin: () => calls.push('begin'),
    play: (item, speed) => calls.push(`play ${item.id} ${speed}`),
    beat: beat => calls.push(`beat ${beat.in} ${beat.period}`),
    cut: item => calls.push(`cut ${item.id}`),
    release: item => calls.push(`release ${item.id}`),
    changed: () => calls.push('changed'),
  }
  const preview = new ActionPreview(host)
  const plays = () => calls.filter(call => call.startsWith('play ')).length
  return { clock, calls, state, preview, plays }
}

const once = { speed: 1, loop: false } as const
const loop = { speed: 1, loop: true } as const
const NOD = ACTION_MS.nod + PREVIEW_TAIL_MS

describe('the preview of the settings (PRO-1633)', () => {
  it('plays one time, and gives her back without cutting what ended by itself', () => {
    const t = setup()
    t.preview.play('action.nod', once)
    expect(t.calls).toEqual(['begin', 'play action.nod 1', 'changed'])
    expect(t.preview.status()).toEqual({ playing: { name: 'action.nod', label: '点头', speed: 1, loop: false } })
    t.calls.length = 0
    t.clock.advance(NOD)
    expect(t.calls).toEqual(['release action.nod', 'changed'])
    expect(t.preview.status()).toEqual({ last: { name: 'action.nod', label: '点头', state: 'done' } })
    expect(t.clock.pending).toBe(0)
  })

  it('cuts what plays before another one begins', () => {
    const t = setup()
    t.preview.play('action.nod', once)
    t.calls.length = 0
    t.preview.play('face.smile', once)
    expect(t.calls).toEqual(['cut action.nod', 'release action.nod', 'begin', 'play face.smile 1', 'changed'])
    t.clock.advance(NOD)
    expect(t.preview.active).toBe(true)
    t.clock.advance(FACE_PREVIEW_MS + PREVIEW_FACE_TAIL_MS - NOD)
    expect(t.preview.active).toBe(false)
  })

  it('takes longer at a slower speed, and waits for the model of a gesture', () => {
    const slow = setup()
    slow.preview.play('action.nod', { speed: 0.25, loop: false })
    slow.clock.advance(ACTION_MS.nod * 4 + PREVIEW_TAIL_MS - 1)
    expect(slow.preview.active).toBe(true)
    slow.clock.advance(1)
    expect(slow.preview.active).toBe(false)
    const gesture = setup()
    gesture.preview.play('action.wave', once)
    gesture.clock.advance(Math.round(ACTION_MS.wave) + PREVIEW_TAIL_MS)
    expect(gesture.preview.active).toBe(true)
    gesture.clock.advance(PREVIEW_LOAD_MS + 1)
    expect(gesture.preview.active).toBe(false)
  })

  // The first of the two ways that a loop did not stop (PRO-689): a stop that waits for an answer that never
  // comes. Here a stop needs no answer.
  it('loops until it is stopped, and after the stop nothing comes again', () => {
    const t = setup()
    t.preview.play('action.nod', loop)
    t.clock.advance(NOD * 3)
    expect(t.plays()).toBe(4)
    t.preview.stop()
    expect(t.preview.status()).toEqual({ last: { name: 'action.nod', label: '点头', state: 'stopped' } })
    expect(t.clock.pending).toBe(0)
    t.clock.advance(60_000)
    expect(t.plays()).toBe(4)
  })

  // The second one: she is hidden while it loops.
  it('ends a loop when she cannot do it any more, and says why', () => {
    const t = setup()
    t.preview.play('action.nod', loop)
    t.state.why = '她藏起来了'
    t.calls.length = 0
    t.clock.advance(60_000)
    expect(t.calls).toEqual(['cut action.nod', 'release action.nod', 'changed'])
    expect(t.preview.status().last).toMatchObject({ state: 'stopped', why: '她藏起来了' })
  })

  it('ends after the round that runs when the loop is switched off', () => {
    const t = setup()
    t.preview.play('action.nod', loop)
    t.preview.setLoop(false)
    t.clock.advance(NOD * 3)
    expect(t.plays()).toBe(1)
    expect(t.preview.status().last).toMatchObject({ state: 'done' })
  })

  it('plays nothing for a name that is not on the list, and leaves what plays alone', () => {
    const t = setup()
    t.preview.play('tapHead', once)
    expect(t.calls).toEqual([])
    t.preview.play('action.nod', once)
    t.calls.length = 0
    t.preview.play('osu.pass', once)
    expect(t.calls).toEqual([])
    expect(t.preview.active).toBe(true)
  })

  it('says why she does not do it', () => {
    const t = setup()
    t.state.why = '她正被拎着'
    t.preview.play('action.nod', once)
    expect(t.calls).toEqual(['changed'])
    expect(t.preview.status()).toEqual({ last: { name: 'action.nod', label: '点头', state: 'no', why: '她正被拎着' } })
  })

  it('says the beat of a move to a song again and again, and takes the move off at its end', () => {
    const t = setup()
    t.preview.play('groove.sway', once)
    t.clock.advance(2000)
    expect(t.calls.filter(call => call.startsWith('beat '))).toEqual(['beat 0 500', 'beat 0 500', 'beat 0 500'])
    t.calls.length = 0
    t.clock.advance(GROOVE_PREVIEW_MS)
    expect(t.calls.filter(call => !call.startsWith('beat '))).toEqual(['cut groove.sway', 'release groove.sway', 'changed'])
    expect(t.clock.pending).toBe(0)
  })

  it('keeps the count of a looped move, and does not begin it again', () => {
    const t = setup()
    t.preview.play('groove.nod', { speed: 0.25, loop: true })
    t.clock.advance(3 * (GROOVE_PREVIEW_MS * 4 + PREVIEW_TAIL_MS))
    expect(t.plays()).toBe(1)
    expect(t.calls).toContain('beat 0 2000')
    t.preview.stop()
    expect(t.clock.pending).toBe(0)
  })
})
