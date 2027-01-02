import type { DirectorStage } from './director'
import type { Scene } from './life/scenes'

import { describe, expect, it } from 'vitest'

import { Director } from './director'
import { FakeClock } from './test-support'
import { PRIORITY } from './triggers'

function setup() {
  const clock = new FakeClock()
  const sent: Array<Record<string, unknown>> = []
  const state = { calm: false }
  const broken: string[] = []
  const stage: DirectorStage = {
    face: (name, extra) => sent.push({ face: name, ...extra }),
    action: (name, idle, as) => sent.push({ action: name, ...(idle ? { idle } : {}), ...as }),
    gaze: (x, y) => sent.push({ gaze: [x, y] }),
    facing: degrees => sent.push({ facing: degrees }),
    mark: name => sent.push({ mark: name }),
    stop: () => sent.push({ stop: true }),
  }
  const director: Director = new Director({
    clock,
    stage,
    calm: () => state.calm,
    random: () => 0,
    hour: () => 14,
    pointer: () => ({ x: 2000, y: 0 }),
    cursor: () => ({ x: 0.5, y: 0 }),
    previewBroken: (why) => {
      broken.push(why)
      director.endPreview()
    },
  })
  const take = () => sent.splice(0)
  return { clock, director, sent, state, broken, take }
}

const scene: Scene = { name: 'one', label: 'one', steps: [{ ms: 1000, action: 'nod', face: 'smile' }, { ms: 500, action: 'shake' }] }

describe('the director while the preview has her (PRO-1633)', () => {
  it('begins nothing of her own', () => {
    const t = setup()
    t.director.start()
    t.director.beginPreview()
    t.take()
    t.clock.advance(20 * 60_000)
    // Only her blinks go on beside what plays.
    expect(t.sent.filter(item => !String(item.action).startsWith('blink'))).toEqual([])
    expect(t.director.engaged).toBe(true)
    t.director.endPreview()
    expect(t.director.engaged).toBe(false)
  })

  it('lets nothing of the desktop move her', () => {
    const t = setup()
    t.director.beginPreview()
    t.director.previewPlay({ action: 'bow', as: { rate: 1, preview: true } })
    t.take()
    // Also after the time that the action holds her.
    t.clock.advance(10_000)
    expect(t.director.trigger('success')).toBe(false)
    expect(t.director.play({ face: 'smile' }, PRIORITY.desktop)).toBe(false)
    expect(t.sent).toEqual([])
    expect(t.broken).toEqual([])
  })

  it.each([
    ['a tap', (director: Director) => director.pet('body')],
    ['being picked up', (director: Director) => director.motion('held')],
    ['a walk that you ask for', (director: Director) => director.depart()],
    ['your call', (director: Director) => director.summoned()],
  ])('gives way to %s', (_name, act) => {
    const t = setup()
    t.director.beginPreview()
    t.director.previewScene(scene, 1)
    t.take()
    act(t.director)
    expect(t.broken).toHaveLength(1)
    t.take()
    t.clock.advance(5000)
    expect(t.sent.filter(item => item.action === 'shake')).toEqual([])
  })

  it('plays an action in quiet, at the speed that was asked for, and with no word', () => {
    const t = setup()
    t.state.calm = true
    t.director.beginPreview()
    t.take()
    t.director.previewPlay({ action: 'sneeze', as: { rate: 0.5, preview: true } })
    expect(t.take()).toEqual([{ action: 'sneeze', rate: 0.5, preview: true }])
  })

  it('plays a scene in quiet, with its steps as slow as its actions', () => {
    const t = setup()
    t.director.start()
    t.state.calm = true
    t.director.beginPreview()
    t.take()
    t.director.previewScene(scene, 0.5)
    expect(t.take()).toEqual([
      { face: 'smile', holdMs: 2200, idle: false },
      { action: 'nod', rate: 0.5, preview: true },
    ])
    t.clock.advance(1999)
    expect(t.sent.filter(item => item.action === 'shake')).toEqual([])
    t.clock.advance(1)
    expect(t.sent.filter(item => item.action === 'shake')).toEqual([{ action: 'shake', rate: 0.5, preview: true }])
  })

  it('does not rest by a nap that the preview shows', () => {
    const t = setup()
    t.director.start()
    t.director.beginPreview()
    t.director.previewScene({ name: 'nap', label: 'nap', steps: [{ ms: 600_000, face: 'snooze' }] }, 1)
    t.clock.advance(60_000)
    const before = t.director.energy
    t.clock.advance(5 * 60_000)
    expect(t.director.energy).toBeLessThan(before)
  })

  it('goes on with a scene while she speaks', () => {
    const t = setup()
    t.director.beginPreview()
    t.director.previewScene(scene, 1)
    t.director.setSpeaking(true)
    t.clock.advance(1000)
    expect(t.sent.filter(item => item.action === 'shake')).toHaveLength(1)
  })
})
