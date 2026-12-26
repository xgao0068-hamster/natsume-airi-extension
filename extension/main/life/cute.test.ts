/** When she does the four cute poses by herself (PRO-1351), and when she does not. */
import type { DirectorStage } from '../director'

import { describe, expect, it } from 'vitest'

import { Director, MORNING_GREETING } from '../director'
import { FakeClock } from '../test-support'
import { PRIORITY } from '../triggers'
import { CROUCH_STILL_MS, CUTE_PACING, CutePacing, olderAction } from './cute'
import { DAILY_SCENES, MORNING_WAKE_SCENE, WAKE_SCENE } from './scenes'
import { pickScene } from './selector'

const MINUTE = 60_000

function setup(options: { hour?: number } = {}) {
  const clock = new FakeClock()
  const sent: Array<Record<string, unknown>> = []
  const state = {
    hour: options.hour ?? 14,
    calm: false,
    meeting: false,
    fullscreen: false,
    idleSeconds: 0,
    /** 0 takes every chance. */
    random: 0.5,
  }
  const start = new Date(2026, 0, 15, state.hour).getTime()
  const stage: DirectorStage = {
    face: name => sent.push({ face: name }),
    action: name => sent.push({ action: name }),
    end: name => sent.push({ end: name }),
    gaze: () => {},
    facing: () => {},
    mark: () => {},
    stop: () => sent.push({ stop: true }),
  }
  const director = new Director({
    clock,
    stage,
    calm: () => state.calm,
    meeting: () => state.meeting,
    random: () => state.random,
    hour: () => state.hour,
    wall: () => start + clock.now(),
    pointer: () => ({ x: 2000, y: 0 }),
    idle: () => ({ seconds: state.idleSeconds, locked: false }),
    fullscreen: () => state.fullscreen,
  })
  const actions = () => sent.splice(0).flatMap(item => (typeof item.action === 'string' && !item.action.startsWith('blink') ? [item.action] : []))
  /** The squats and the ends of them since the last look. */
  const squats = () => sent.splice(0).flatMap(item => (item.action === 'crouchWatch' ? ['down'] : item.end === 'crouchWatch' ? ['up'] : []))
  return { clock, director, state, sent, actions, squats }
}

describe('the pacing of the cute poses', () => {
  const day = new Date(2026, 0, 15, 14).getTime()

  it.each(Object.entries(CUTE_PACING))('%s: has a time between two, and a most for a day', (name, { cooldownMs, perDay }) => {
    const pacing = new CutePacing()
    const action = name as keyof typeof CUTE_PACING
    let wall = day - 12 * 60 * MINUTE
    for (let i = 0; i < perDay; i += 1) {
      expect(pacing.ready(action, wall)).toBe(true)
      pacing.count(action, wall, 14)
      expect(pacing.ready(action, wall + cooldownMs - 1)).toBe(false)
      wall += cooldownMs
    }
    expect(pacing.ready(action, wall)).toBe(false)
    expect(pacing.ready(action, wall + 24 * 60 * MINUTE)).toBe(true)
  })

  it('leaves every other action alone', () => {
    const pacing = new CutePacing()
    pacing.count('wave', day, 14)
    expect(pacing.ready('wave', day)).toBe(true)
    expect(olderAction('wave')).toBe('wave')
    expect(olderAction('cheer')).toBe('hop')
  })
})

describe('a focus block that is done', () => {
  it('gets a cheer, and the older hop for another one soon after', () => {
    const t = setup()
    t.director.trigger('focusDone')
    expect(t.actions()).toEqual(['cheer'])
    t.clock.advance(5 * MINUTE)
    t.director.trigger('focusDone')
    expect(t.actions()).toEqual(['hop'])
    t.clock.advance(CUTE_PACING.cheer.cooldownMs)
    t.director.trigger('focusDone')
    expect(t.actions()).toEqual(['cheer'])
  })

  it('gets no cheer in a meeting, and nothing while she is quiet', () => {
    const t = setup()
    t.state.meeting = true
    t.director.trigger('focusDone')
    expect(t.actions()).toEqual(['hop'])
    t.state.meeting = false
    t.state.calm = true
    t.clock.advance(MINUTE)
    t.director.trigger('focusDone')
    expect(t.actions()).toEqual([])
  })

  it('paces what she does with osu! too, and not what is asked for by hand', () => {
    const t = setup()
    t.director.accompany({ action: 'cheer' }, true)
    t.clock.advance(5000)
    t.director.accompany({ action: 'cheer' }, true)
    expect(t.actions()).toEqual(['cheer', 'hop'])
    t.clock.advance(5000)
    t.director.play({ action: 'cheer' }, PRIORITY.user)
    expect(t.actions()).toEqual(['cheer'])
  })
})

describe('rubbing her eyes', () => {
  it('comes with the first greeting of a morning, once', () => {
    const t = setup({ hour: 8 })
    t.director.trigger('greet')
    expect(t.sent.splice(0)).toEqual([{ face: MORNING_GREETING.face }, { action: 'rubEye' }])
    t.clock.advance(2 * 60 * MINUTE)
    t.director.trigger('greet')
    expect(t.actions()).not.toContain('rubEye')
  })

  it('does not come with a greeting later in the day, nor in a meeting', () => {
    const later = setup({ hour: 14 })
    later.director.trigger('greet')
    expect(later.actions()).not.toContain('rubEye')
    const meeting = setup({ hour: 8 })
    meeting.state.meeting = true
    meeting.director.trigger('greet')
    expect(meeting.actions()).not.toContain('rubEye')
  })

  it('is in the first wake of a morning, which still ends with the wave and the hops', () => {
    expect(MORNING_WAKE_SCENE.steps.map(step => step.action)).toContain('rubEye')
    expect(MORNING_WAKE_SCENE.steps.slice(-2)).toEqual(WAKE_SCENE.steps.slice(-2))
    const t = setup({ hour: 8 })
    t.director.unlocked()
    t.director.start()
    t.state.idleSeconds = 600
    t.clock.advance(2000)
    t.director.unlocked()
    t.clock.advance(4000)
    expect(t.actions()).toContain('rubEye')
    t.director.dispose()
  })

  it('is a scene of the night only', () => {
    const scene = DAILY_SCENES.find(item => item.name === 'sleepyEyes')!
    const context = { now: 0, energy: 20, ignoredMs: 0, sitting: false, recent: [], lastRun: new Map<string, number>(), random: () => 0 }
    expect(pickScene([scene], { ...context, hour: 1 })?.name).toBe('sleepyEyes')
    expect(pickScene([scene], { ...context, hour: 14 })).toBeUndefined()
    expect(pickScene([scene], { ...context, hour: 9 })).toBeUndefined()
  })
})

describe('the squat', () => {
  const still = CROUCH_STILL_MS / 1000

  function squatting() {
    const t = setup()
    t.state.random = 0
    t.director.start()
    t.state.idleSeconds = still
    t.clock.advance(1200)
    expect(t.squats()).toEqual(['down'])
    return t
  }

  it('comes when you have been still for a while, and she stands up as you move', () => {
    const t = squatting()
    t.clock.advance(3000)
    expect(t.squats()).toEqual([])
    t.state.idleSeconds = 0
    t.clock.advance(200)
    expect(t.squats()).toEqual(['up'])
    t.director.dispose()
  })

  it('ends by itself when you stay still', () => {
    const t = squatting()
    t.clock.advance(20_000)
    expect(t.squats()).toEqual([])
    t.director.dispose()
  })

  it.each([
    ['a tap on her', (t: ReturnType<typeof setup>) => t.director.pet('head')],
    ['a desktop event', (t: ReturnType<typeof setup>) => void t.director.trigger('success')],
    ['a full-screen window', (t: ReturnType<typeof setup>) => {
      t.state.fullscreen = true
      t.clock.advance(200)
    }],
    ['a quiet time', (t: ReturnType<typeof setup>) => {
      t.state.calm = true
      t.clock.advance(200)
    }],
  ])('ends with %s', (_, happen) => {
    const t = squatting()
    happen(t)
    expect(t.squats()).toEqual(['up'])
    t.director.dispose()
  })

  it('comes once in a still stretch, and not again soon after', () => {
    const t = squatting()
    t.clock.advance(60_000)
    expect(t.squats()).toEqual([])
    t.state.idleSeconds = 0
    t.clock.advance(5000)
    t.state.idleSeconds = still
    t.clock.advance(5000)
    expect(t.squats()).toEqual([])
    t.director.dispose()
  })

  it.each([
    ['before you have been still that long', (t: ReturnType<typeof setup>) => { t.state.idleSeconds = still - 1 }],
    ['in a meeting', (t: ReturnType<typeof setup>) => { t.state.meeting = true }],
    ['while she is quiet', (t: ReturnType<typeof setup>) => { t.state.calm = true }],
    ['with a full-screen window', (t: ReturnType<typeof setup>) => { t.state.fullscreen = true }],
    ['while she sits', (t: ReturnType<typeof setup>) => t.director.motion('sitting')],
  ])('does not come %s', (_, set) => {
    const t = setup()
    t.state.random = 0
    t.state.idleSeconds = still
    set(t)
    t.director.start()
    t.clock.advance(10_000)
    expect(t.squats()).toEqual([])
    t.director.dispose()
  })
})
