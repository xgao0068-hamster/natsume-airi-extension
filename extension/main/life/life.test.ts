import type { DirectorStage } from '../director'

import { describe, expect, it, vi } from 'vitest'

import { AFTER_LIGHT_MS, Director } from '../director'
import { FakeClock } from '../test-support'
import { PRIORITY } from '../triggers'
import { FACING_HOLD_MS } from './life'
import { Petting, PETTING } from './petting'
import { SceneRunner } from './runner'
import { DAILY_SCENES, sulkScene } from './scenes'
import { Energy, pickScene, sceneWeight } from './selector'

// The real pick, watched: what the director hands to it is checked.
vi.mock('./selector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./selector')>()
  return { ...actual, pickScene: vi.fn(actual.pickScene) }
})

type Sent = Record<string, unknown>

function setup(options: { hour?: number, random?: () => number, guard?: (name: string, callback: () => void) => () => void } = {}) {
  const clock = new FakeClock()
  const sent: Sent[] = []
  const state = {
    hour: options.hour ?? 10,
    calm: false,
    meeting: false,
    fullscreen: false,
    listening: false,
    /** From her head, in points. Far away unless a test moves it. */
    pointer: { x: 2000, y: 0 },
    idle: { seconds: 0, locked: false },
    /** Time that the machine slept. */
    slept: 0,
  }
  const start = new Date(2026, 0, 15, state.hour).getTime()
  const stage: DirectorStage = {
    face: (name, extra) => sent.push({ face: name, ...extra }),
    action: name => sent.push({ action: name }),
    end: name => sent.push({ end: name }),
    gaze: (x, y, _durationMs, eyesOnly) => sent.push({ gaze: [x, y], ...(eyesOnly ? { eyesOnly } : {}) }),
    facing: degrees => sent.push({ facing: degrees }),
    mark: name => sent.push({ mark: name }),
    stop: () => sent.push({ stop: true }),
  }
  const director = new Director({
    clock,
    stage,
    calm: () => state.calm,
    meeting: () => state.meeting,
    fullscreen: () => state.fullscreen,
    listening: () => state.listening,
    random: options.random ?? (() => 0.5),
    hour: () => state.hour,
    wall: () => start + clock.now() + state.slept,
    pointer: () => state.pointer,
    idle: () => state.idle,
    ...(options.guard ? { guard: options.guard } : {}),
  })
  const take = () => sent.splice(0)
  const run = (ms: number) => {
    clock.advance(ms)
    return take()
  }
  return { clock, director, stage, state, take, run }
}

type Fixture = ReturnType<typeof setup>

const facings = (sent: Sent[]) => sent.flatMap(item => (item.facing === undefined ? [] : [item.facing]))
const faces = (sent: Sent[]) => sent.flatMap(item => (item.face === undefined ? [] : [item.face]))
const actions = (sent: Sent[]) => sent.flatMap(item => (item.action === undefined || String(item.action).startsWith('blink') ? [] : [item.action]))

/** The starts of scenes over a time, with the second of each. */
function scenes(t: Fixture, ms: number) {
  const seen: Array<{ name: string, at: number }> = []
  let last: string | undefined
  for (let at = 0; at < ms; at += 500) {
    t.clock.advance(500)
    const name = t.director.scene
    if (name && name !== last)
      seen.push({ name, at: t.clock.now() })
    last = name
  }
  return seen
}

function seeded(seed = 11) {
  return () => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed / 2_147_483_647
  }
}

describe('the daily scenes', () => {
  it('are at least ten, each from 5 to 10 seconds', () => {
    expect(DAILY_SCENES.length).toBeGreaterThanOrEqual(10)
    expect(new Set(DAILY_SCENES.map(scene => scene.name)).size).toBe(DAILY_SCENES.length)
    for (const scene of DAILY_SCENES) {
      const total = scene.steps.reduce((sum, step) => sum + step.ms, 0)
      expect(total, scene.name).toBeGreaterThanOrEqual(5000)
      expect(total, scene.name).toBeLessThanOrEqual(10_000)
    }
  })

  it('do not turn while she sits', () => {
    for (const scene of DAILY_SCENES.filter(item => item.sitting)) {
      for (const step of scene.steps) {
        expect(step.facing, scene.name).toBeUndefined()
        expect(['turnLeft', 'turnRight'], scene.name).not.toContain(step.action)
      }
    }
  })

  it('have each of the kinds that must be there', () => {
    const names = DAILY_SCENES.map(scene => scene.name)
    // Looking round, a thought and its bulb, fighting sleep, on her toes, tidying and peering, humming.
    for (const name of ['noise', 'idea', 'stayAwake', 'tiptoe', 'tidy', 'hum'])
      expect(names).toContain(name)
  })

  const context = { ignoredMs: 10 * 60_000, now: 0, hour: 10, energy: 80, sitting: false, recent: [], lastRun: new Map<string, number>(), random: () => 0 }

  it('wait out their cooldown, and none of the last four comes again', () => {
    const [first] = DAILY_SCENES
    expect(pickScene(DAILY_SCENES, context)?.name).toBe(first!.name)
    const lastRun = new Map([[first!.name, 0]])
    expect(pickScene(DAILY_SCENES, { ...context, now: first!.cooldownMs - 1, lastRun })?.name).not.toBe(first!.name)
    expect(pickScene(DAILY_SCENES, { ...context, now: first!.cooldownMs, lastRun })?.name).toBe(first!.name)
    const recent = DAILY_SCENES.slice(0, 4).map(scene => scene.name)
    expect(pickScene(DAILY_SCENES, { ...context, recent })?.name).toBe(DAILY_SCENES[4]!.name)
    expect(pickScene(DAILY_SCENES.slice(0, 4), { ...context, recent })).toBeUndefined()
    // The one before the last four may come again.
    expect(pickScene(DAILY_SCENES.slice(0, 5), { ...context, recent: DAILY_SCENES.slice(0, 5).map(scene => scene.name) })?.name).toBe(first!.name)
  })

  it('come more in their part of the day, and by her energy', () => {
    const of = (name: string) => DAILY_SCENES.find(scene => scene.name === name)!
    expect(sceneWeight(of('stayAwake'), 1, 80, 600_000)).toBeGreaterThan(sceneWeight(of('stayAwake'), 14, 80, 600_000) * 3)
    expect(sceneWeight(of('stretch'), 8, 80, 600_000)).toBeGreaterThan(sceneWeight(of('stretch'), 14, 80, 600_000))
    expect(sceneWeight(of('daydream'), 14, 80, 600_000)).toBeGreaterThan(sceneWeight(of('daydream'), 8, 80, 600_000))
    expect(sceneWeight(of('tiptoe'), 14, 90, 600_000)).toBeGreaterThan(sceneWeight(of('tiptoe'), 14, 10, 600_000))
    expect(sceneWeight(of('stayAwake'), 14, 10, 600_000)).toBeGreaterThan(sceneWeight(of('stayAwake'), 14, 90, 600_000))
  })

  it('tire her on her feet, faster late at night, and rest her while she sits', () => {
    const measure = (resting: boolean, hour: number) => {
      const energy = new Energy()
      energy.update(0, resting, hour)
      energy.update(10 * 60_000, resting, hour)
      return energy.value
    }
    expect([measure(false, 14), measure(false, 1), measure(true, 14)]).toEqual([70, 60, 100])
  })

  it('play one at a time, a few minutes apart, and never one of the last four', () => {
    const t = setup({ random: seeded() })
    t.director.start()
    const seen = scenes(t, 30 * 60_000)
    expect(seen.length).toBeGreaterThanOrEqual(7)
    expect(seen[0]!.at).toBeGreaterThanOrEqual(120_000)
    for (let i = 1; i < seen.length; i += 1) {
      expect(seen[i]!.at - seen[i - 1]!.at).toBeGreaterThanOrEqual(120_000)
      expect(seen.slice(Math.max(0, i - 4), i).map(item => item.name)).not.toContain(seen[i]!.name)
    }
  })

  it('lean to the quiet ones of her own the longer she is left alone', () => {
    const of = (name: string) => DAILY_SCENES.find(scene => scene.name === name)!
    const weight = (name: string, minutes: number) => sceneWeight(of(name), 14, 80, minutes * 60_000)
    expect(weight('daydream', 20)).toBeGreaterThan(weight('daydream', 1) * 3)
    expect(weight('noise', 20)).toBeLessThan(weight('noise', 1) / 2)
    expect(weight('daydream', 10)).toBeGreaterThan(weight('daydream', 4))
    expect(weight('daydream', 60)).toBe(weight('daydream', 20))
  })

  /** What the director handed to the last pick, after `ms` more. */
  function pickAfter(t: Fixture, ms: number) {
    vi.mocked(pickScene).mockClear()
    t.run(ms)
    return vi.mocked(pickScene).mock.calls.at(-1)![1]
  }
  const weightOf = (name: string, { hour, energy, ignoredMs }: Parameters<typeof pickScene>[1]) =>
    sceneWeight(DAILY_SCENES.find(scene => scene.name === name)!, hour, energy, ignoredMs)

  it('are picked with her energy and the hour: sleepy ones come more when she is tired', () => {
    const t = setup({ hour: 8 })
    t.director.start()
    const fresh = pickAfter(t, 4 * 60_000)
    const tired = pickAfter(t, 60 * 60_000)
    expect(fresh.energy).toBeGreaterThan(70)
    expect(tired.energy).toBeLessThan(30)
    // The same hour and the same time alone, so only the energy differs.
    expect(weightOf('stayAwake', { ...tired, ignoredMs: fresh.ignoredMs })).toBeGreaterThan(weightOf('stayAwake', fresh) * 2)

    t.state.hour = 1
    const night = pickAfter(t, 10 * 60_000)
    expect(night.hour).toBe(1)
    expect(weightOf('stayAwake', night)).toBeGreaterThan(weightOf('stayAwake', { ...night, hour: 8 }) * 3)
    expect(weightOf('stretch', night)).toBeLessThan(weightOf('stretch', { ...night, hour: 8 }))
  })

  it('are picked with the time that nobody has been with her: a talk, her words, or a full reaction', () => {
    const t = setup()
    t.director.start()
    expect(pickAfter(t, 30 * 60_000).ignoredMs).toBeGreaterThan(20 * 60_000)

    const withHer: Array<() => void> = [
      () => t.director.pet('body'),
      () => t.director.attend(),
      // The end of what she says counts too: a long talk does not leave her alone.
      () => {
        t.director.setSpeaking(true)
        t.run(10 * 60_000)
        t.director.setSpeaking(false)
      },
      () => void t.director.trigger('success'),
      () => void t.director.play({ face: 'smile' }, 1),
    ]
    for (const [index, act] of withHer.entries()) {
      t.run(10 * 60_000)
      act()
      expect(pickAfter(t, 4 * 60_000).ignoredMs, `${index}`).toBeLessThanOrEqual(4 * 60_000)
    }

    // The second of a kind only gets a nod: that is not being with her.
    t.director.trigger('screenshot')
    t.run(10 * 60_000)
    expect(t.director.trigger('screenshot')).toBe(true)
    expect(pickAfter(t, 4 * 60_000).ignoredMs).toBeGreaterThan(10 * 60_000)
  })

  it('go on to the next one after a step that throws', () => {
    const t = setup({
      random: seeded(),
      guard: (_name, callback) => () => {
        try {
          callback()
        }
        catch {}
      },
    })
    const { face } = t.stage
    let failed = false
    t.stage.face = (...args) => {
      if (!failed) {
        failed = true
        throw new Error('the stage is gone')
      }
      face(...args)
    }
    t.director.start()
    const seen = scenes(t, 20 * 60_000)
    expect(failed).toBe(true)
    expect(seen.length).toBeGreaterThanOrEqual(4)
  })

  it('end also when a step throws', () => {
    const clock = new FakeClock()
    let done = false
    const runner = new SceneRunner({
      clock,
      guard: (_name, callback) => callback,
      perform: () => {
        throw new Error('no stage')
      },
      front: () => {},
    })
    expect(() => runner.start({ name: 'one', label: 'one', steps: [{ ms: 100 }] }, { onDone: () => (done = true) })).toThrow('no stage')
    clock.advance(100)
    expect(done).toBe(true)
    expect(runner.running).toBeUndefined()
  })

  it('go on after a short interruption, and are dropped after a long one', () => {
    const t = setup()
    expect(t.director.playScene('idea')).toBe(true)
    t.run(500)
    t.director.pet('body')
    t.take()
    // The reaction of a tap blocks for at most 3 seconds, and then the step that was cut comes again.
    const later = t.run(3000)
    expect(t.director.scene).toBe('idea')
    expect(faces(later)).toContain('thinking')

    t.director.motion('held')
    t.run(3500)
    t.director.motion('standing')
    t.take()
    expect(t.director.scene).toBeUndefined()
    expect(t.run(10_000)).toEqual([])
  })

  it('go on when she is put down within 3 seconds', () => {
    const t = setup()
    t.director.playScene('idea')
    t.director.motion('held')
    t.run(1000)
    t.director.motion('standing')
    t.run(2500)
    expect(t.director.scene).toBe('idea')
  })

  it('do not run in quiet, and end at once, facing the front', () => {
    const t = setup()
    t.director.start()
    t.director.playScene('tidy')
    t.run(5200)
    t.state.calm = true
    t.director.stop()
    expect(facings(t.take())).toEqual([0])
    expect(t.run(20 * 60_000)).toEqual([])
  })
})

describe('the watch of the pointer', () => {
  function watching() {
    const t = setup()
    t.director.start()
    t.run(1000)
    return t
  }
  const looks = (sent: Sent[]) => sent.filter(item => item.gaze !== undefined)
  const blinks = (sent: Sent[]) => sent.filter(item => item.action === 'blink')

  function turned(side: number) {
    const t = watching()
    t.state.pointer.x = side * 300
    expect(facings(t.run(2600))).toEqual([])
    expect(facings(t.run(200))).toEqual([side * 45])
    expect(facings(t.run(1200))).toEqual([])
    return t
  }

  // Each move starts with an eyes-only tick. At 200 ms per tick the blink
  // falls 3 s after the move, and the first tick past its lead is at 3.4 s.
  function expectReturn(t: Fixture, x: number) {
    t.state.pointer.x = x
    const gaze = [x / 350, 0]
    expect(t.run(200)).toEqual([{ gaze, eyesOnly: true }])
    expect(t.run(200)).toEqual([{ gaze }])
    expect(facings(t.run(2400))).toEqual([])
    expect(t.run(200)).toEqual([{ action: 'blink' }])
    expect(facings(t.run(200))).toEqual([])
    expect(facings(t.run(200))).toEqual([0])
    expect(facings(t.run(1600))).toEqual([])
  }

  it.each([-1, 1])('looks back, blinks and faces front once from side %i', (side) => {
    const t = turned(side)
    expectReturn(t, 0)
    const stay = t.run(60_000)
    expect(facings(stay)).toEqual([])
    expect(blinks(stay)).toHaveLength(12)
    expect(looks(stay)).toHaveLength(100)
  })

  it.each([-1, 1])('faces front while side %i is still on cooldown, without extending it', (side) => {
    const t = turned(side)
    t.state.pointer.x = -side * 300
    expect(facings(t.run(4000))).toEqual([0, -side * 45])
    expectReturn(t, side * 300)
    // She left the first side at 7 s, and the pointer has stayed near for 13 s.
    expect(facings(t.run(23_800))).toEqual([])
    expect(facings(t.run(200))).toEqual([side * 45])
  })

  it.each([-90, -70, -51, 51, 70, 90])('keeps the buffer only on the side she faces at x=%i', (x) => {
    const side = Math.sign(x)
    const same = turned(side)
    same.state.pointer.x = x
    const stay = same.run(4000)
    expect(facings(stay)).toEqual([])
    expect(blinks(stay)).toEqual([])
    expect(same.director.facing).toBe(side * 45)
    expectReturn(turned(-side), x)
  })

  it.each([-91, 91])('still crosses through front to a settled pointer at x=%i', (x) => {
    const side = Math.sign(x)
    const same = turned(side)
    same.state.pointer.x = x
    expect(facings(same.run(4000))).toEqual([])
    const t = turned(-side)
    t.state.pointer.x = x
    expect(facings(t.run(2800))).toEqual([])
    expect(t.run(200)).toEqual([{ facing: 0 }, { action: 'blink' }])
    expect(facings(t.run(200))).toEqual([])
    expect(facings(t.run(200))).toEqual([side * 45])
  })

  it.each([-1, 1])('waits for a steady target across the 90-point boundary from side %i', (side) => {
    const t = turned(side)
    const wobble = () => {
      for (const distance of [91, 90, 91, 90]) {
        t.state.pointer.x = -side * distance
        expect(facings(t.run(1000))).toEqual([])
      }
    }
    t.state.pointer.x = -side * 90
    expect(blinks(t.run(3000))).toHaveLength(1)
    wobble() // The first step cancels the blink.
    expect(facings(t.run(2200))).toEqual([0])
    wobble() // Time spent at 90 must not qualify a brief visit to 91.
    t.state.pointer.x = -side * 91
    expect(facings(t.run(2600))).toEqual([])
    expect(facings(t.run(200))).toEqual([-side * 45])
  })

  it('keeps watching across the center during a song without starting a nap', () => {
    const t = turned(1)
    t.state.listening = true
    t.state.idle.seconds = 300
    expectReturn(t, -70)
    expect(t.director.scene).toBeUndefined()
  })

  it('faces front without displacing a higher priority reaction', () => {
    const t = turned(-1)
    t.state.pointer.x = 70
    expect(facings(t.run(2400))).toEqual([])
    expect(t.director.play({ face: 'smile', holdMs: 2000 }, PRIORITY.user)).toBe(true)
    const back = t.run(1000)
    expect(blinks(back)).toHaveLength(1)
    expect(facings(back)).toEqual([0])
    expect(t.director.accompany({ face: 'shy' }, false)).toBe(false)
    t.run(1000)
    expect(t.director.accompany({ face: 'shy' }, false)).toBe(true)
  })

  it('ignores repeated passes and a brief absence, then waits inside the front band', () => {
    const t = turned(1)
    const passes: Sent[] = []
    for (let i = 0; i < 25; i++) {
      for (const x of [0, -300, 0, 300]) {
        t.state.pointer.x = x
        passes.push(...t.run(200))
      }
    }
    expect(facings(passes)).toEqual([])
    expect(blinks(passes)).toHaveLength(4) // Only the regular idle blinks.
    expect(looks(passes).filter(item => item.eyesOnly)).toHaveLength(100)
    for (const [x, ms] of [[2000, 600], [0, 800], [90, 4000], [51, 4000]] as const) {
      t.state.pointer.x = x
      expect(facings(t.run(ms))).toEqual([])
    }
    t.state.pointer.x = 50
    const waiting = t.run(2800)
    expect(facings(waiting)).toEqual([])
    expect(waiting.at(-1)).toEqual({ action: 'blink' })
    t.state.pointer.x = 51 // Just outside the band after the blink.
    expect(facings(t.run(800))).toEqual([])
    const jitter: Sent[] = []
    for (const x of [12, -12, 10, -10]) {
      t.state.pointer.x = x
      jitter.push(...t.run(1000))
    }
    expect(facings(jitter)).toEqual([0])
  })

  it('drops a pending return when the pointer leaves, without borrowing the blink for a later turn', () => {
    const t = turned(-1)
    t.state.pointer.x = 0
    expect(blinks(t.run(3000))).toHaveLength(1)
    t.state.pointer.x = 2000
    expect(facings(t.run(600))).toEqual([])
    t.state.pointer.x = -300
    expect(facings(t.run(4000))).toEqual([])
    t.state.pointer.x = 0
    expect(facings(t.run(3000))).toEqual([])
    expect(facings(t.run(400))).toEqual([0])
  })

  it('lets a change of pose, a trip, quiet or a stop end the watch during the blink', () => {
    for (const interrupt of [
      (t: Fixture) => t.director.motion('held'),
      (t: Fixture) => t.director.motion('sitting'),
      (t: Fixture) => t.director.depart(),
      (t: Fixture) => { t.state.calm = true },
      (t: Fixture) => t.director.stop(),
    ]) {
      const t = turned(1)
      t.state.pointer.x = 0
      expect(blinks(t.run(3000))).toHaveLength(1)
      interrupt(t)
      expect(facings(t.run(200))).toEqual([0])
      t.state.calm = false
      t.director.motion('standing')
      expect(facings(t.run(4000))).toEqual([])
    }
  })

  it('waits for a fresh stay after speech interrupts the return blink', () => {
    const t = turned(-1)
    t.state.pointer.x = 0
    expect(blinks(t.run(3000))).toHaveLength(1)
    t.director.setSpeaking(true)
    expect(facings(t.run(2000))).toEqual([])
    t.director.setSpeaking(false)
    expect(facings(t.run(2800))).toEqual([])
    expect(facings(t.run(400))).toEqual([0])
  })

  it('counts the same watch toward the next scene even after facing front', () => {
    const t = watching()
    t.run(164_000)
    t.state.pointer.x = 300
    expect(facings(t.run(4000))).toEqual([45])
    t.state.pointer.x = 0
    expect(facings(t.run(4000))).toEqual([0])
    t.run(12_600)
    expect(t.director.scene).toBeUndefined()
    t.run(200)
    expect(t.director.scene).toBeDefined()
  })

  it('looks at a pointer that stays for half a second, and later turns to it', () => {
    const t = watching()
    t.state.pointer = { x: 300, y: 50 }
    expect(looks(t.run(400))).toEqual([])
    const first = looks(t.run(400))
    expect(first.length).toBeGreaterThan(0)
    expect(first[0]!.eyesOnly).toBeUndefined()
    expect(facings(t.run(1400))).toEqual([])
    expect(facings(t.run(1000))).toEqual([45])
  })

  it('gives a pointer that flies past only her eyes', () => {
    const t = watching()
    const seen: Sent[] = []
    for (const x of [-350, -100, 150, 380]) {
      t.state.pointer = { x, y: 0 }
      seen.push(...t.run(200))
    }
    expect(looks(seen).length).toBeGreaterThan(0)
    expect(looks(seen).every(item => item.eyesOnly === true)).toBe(true)
    expect(facings(seen)).toEqual([])
  })

  it('does not take a pointer farther than 400 points', () => {
    const t = watching()
    t.state.pointer = { x: 420, y: 0 }
    expect(looks(t.run(10_000))).toEqual([])
  })

  it('blinks before she turns back, and does not turn to the same side again within 30 seconds', () => {
    const t = watching()
    t.state.pointer = { x: -300, y: 0 }
    expect(facings(t.run(4000))).toEqual([-45])
    t.state.pointer = { x: 2000, y: 0 }
    expect(facings(t.run(1000))).toEqual([])
    const back = t.run(1500)
    expect(back.findIndex(item => item.action === 'blink')).toBeGreaterThanOrEqual(0)
    expect(back.findIndex(item => item.action === 'blink')).toBeLessThan(back.findIndex(item => item.facing === 0))
    t.state.pointer = { x: -300, y: 0 }
    expect(facings(t.run(5000))).toEqual([])
    t.state.pointer = { x: 2000, y: 0 }
    t.run(30_000)
    t.state.pointer = { x: -300, y: 0 }
    expect(facings(t.run(4000))).toEqual([-45])
  })

  it('comes to the front and blinks on the way to the other side', () => {
    const t = watching()
    t.state.pointer = { x: -300, y: 0 }
    expect(facings(t.run(4000))).toEqual([-45])
    t.state.pointer = { x: 300, y: 0 }
    const seen = t.run(4000)
    expect(facings(seen)).toEqual([0, 45])
    const front = seen.findIndex(item => item.facing === 0)
    const blink = seen.findIndex((item, index) => index > front && item.action === 'blink')
    expect(blink).toBeGreaterThan(front)
    expect(blink).toBeLessThan(seen.findIndex(item => item.facing === 45))
  })
})

describe('away and back', () => {
  function napping() {
    const t = setup()
    t.director.start()
    t.state.idle = { seconds: 300, locked: false }
    const seen = t.run(1500)
    expect(t.director.scene).toBe('nap')
    expect(faces(seen)).toContain('sleepy')
    return t
  }
  const back = (t: Fixture) => {
    t.state.idle = { seconds: 0, locked: false }
    return t.run(2500)
  }

  it('does not nap before five minutes', () => {
    const t = setup()
    t.director.start()
    t.state.idle = { seconds: 299, locked: false }
    t.run(5000)
    expect(t.director.scene).toBeUndefined()
  })

  it('dozes on for as long as you are away, and starts awake when you are back', () => {
    const t = napping()
    const long = t.run(10 * 60_000)
    expect(t.director.scene).toBe('nap')
    expect(actions(long)).toContain('doze')
    const woke = back(t)
    expect(faces(woke)).toContain('startled')
    expect(t.director.scene).toBe('wake')
    expect(actions(t.run(5000))).toContain('bigStretch')
  })

  it('plays the full wake four times a day, and then only lifts her head', () => {
    const t = setup()
    t.director.start()
    const wakes: string[] = []
    for (let i = 0; i < 5; i += 1) {
      t.state.idle = { seconds: 300, locked: false }
      t.run(1500)
      t.state.idle = { seconds: 0, locked: false }
      t.run(2000)
      wakes.push(t.director.scene!)
      t.run(20_000)
    }
    expect(wakes).toEqual(['wake', 'wake', 'wake', 'wake', 'wakeShort'])

    // The next day the full one is back.
    t.state.slept += 24 * 60 * 60_000
    t.run(30_000)
    t.state.idle = { seconds: 300, locked: false }
    t.run(1500)
    t.state.idle = { seconds: 0, locked: false }
    t.run(2000)
    expect(t.director.scene).toBe('wake')
  })

  it('keeps the greeting, and does not count the wake, when she does not get to stand', () => {
    const t = setup()
    t.director.start()
    for (let i = 0; i < 5; i += 1) {
      t.director.motion('sitting')
      t.state.idle = { seconds: 400, locked: true }
      t.run(2000)
      t.state.idle = { seconds: 0, locked: false }
      t.director.unlocked()
      expect(t.director.trigger('greet')).toBe(false)
      t.take()
      // The greetings fade, so a later one is a nod or a glance.
      const seen = t.run(5000)
      expect(t.director.scene).toBeUndefined()
      expect(faces(seen).length + actions(seen).length + seen.filter(item => item.gaze !== undefined).length, `${i}`).toBeGreaterThan(0)
      t.director.motion('standing')
      t.run(20_000)
    }
    t.state.idle = { seconds: 300, locked: false }
    t.run(1500)
    t.state.idle = { seconds: 0, locked: false }
    t.run(2000)
    expect(t.director.scene).toBe('wake')
  })

  it('takes a greeting that comes before the unlock, or after it, into the wake', () => {
    for (const greetFirst of [true, false]) {
      const t = napping()
      t.state.idle = { seconds: 400, locked: true }
      t.run(2000)
      t.state.idle = { seconds: 0, locked: false }
      if (greetFirst)
        expect(t.director.trigger('greet')).toBe(false)
      t.director.unlocked()
      if (!greetFirst)
        expect(t.director.trigger('greet')).toBe(false)
      const woke = t.run(3000)
      expect(faces(woke).filter(face => face === 'startled')).toHaveLength(1)
    }
  })

  it('greets as before after a short lock', () => {
    const t = setup()
    t.director.start()
    t.run(2000)
    t.director.unlocked()
    expect(t.director.scene).toBeUndefined()
    expect(t.director.trigger('greet')).toBe(true)
  })

  it('takes a sleep of the machine as time away', () => {
    const t = setup()
    t.director.start()
    t.run(2000)
    t.state.slept = 20 * 60_000
    t.director.unlocked()
    expect(faces(t.run(1000))).toContain('startled')
  })

  it('wakes from your hand, and does not wake after she was picked up', () => {
    const touched = napping()
    touched.director.pet('head')
    expect(touched.director.scene).toBe('wake')

    const lifted = napping()
    lifted.director.motion('held')
    lifted.director.motion('standing')
    lifted.take()
    expect(faces(back(lifted))).toEqual([])
  })
})

describe('after a throw', () => {
  function thrown(t: Fixture, speed = 600) {
    t.director.motion('held')
    t.director.motion('air', speed, -speed)
    t.director.motion('landing', 0, 0, { kind: 'land', vx: 0, vy: 800 })
    t.take()
  }
  function started() {
    const t = setup()
    t.director.start()
    return t
  }

  it.each([-1, 1] as const)('looks away from pointer side %i and glances back without turning away', (side) => {
    const { steps } = sulkScene(side)
    expect(steps.every(step => Math.abs(step.facing ?? 0) <= 45)).toBe(true)
    expect(steps.reduce((ms, step) => ms + step.ms, 0)).toBeLessThanOrEqual(7000)
    const t = started()
    t.state.pointer.x = side * 350
    t.director.motion('held')
    t.director.motion('air', side * 1900, -900)
    t.clock.advance(300)
    t.director.motion('air', -side * 600, 500, { kind: 'wall', vx: side * 1900, vy: 500 })
    t.clock.advance(300)
    t.director.motion('air', -side * 400, -300, { kind: 'land', vx: -side * 400, vy: 800 })
    t.clock.advance(300)
    t.director.motion('landing', 0, 0, { kind: 'land', vx: 0, vy: 400 })
    const seen = t.run(12_000)
    expect(facings(seen)).toEqual([-45 * side, 0])
    expect(faces(seen)).toContain('puffed')
    const looks = seen.filter(item => item.eyesOnly).map(item => item.gaze)
    expect(looks).toContainEqual([-0.8 * side, 0])
    expect(looks).toContainEqual([side, 0])
    expect(actions(seen)).toContain('hips')
    expect(seen).toContainEqual({ end: 'hips' })
    expect(t.director.scene).toBeUndefined()
  })

  it('turns round at once for a hand on her head, and is shy', () => {
    for (const wait of [200, 5200]) {
      const t = started()
      thrown(t)
      t.run(wait)
      t.director.pet('head')
      const seen = t.take()
      expect(faces(seen)).toEqual(['shy'])
      expect(facings(seen)).toEqual(wait > 200 ? [0] : [])
      const after = t.run(30_000)
      expect(facings(after)).toEqual([])
      // The reaction that was to follow the landing does not cover the shy face.
      expect(faces(after)).toEqual([])
    }
  })

  it('drops the first sulk as soon as she is thrown again', () => {
    const t = started()
    thrown(t)
    t.run(5200)
    expect(t.director.scene).toBe('sulk')
    t.director.motion('held')
    t.director.motion('air', 700, -600)
    expect(t.director.scene).toBeUndefined()
    expect(facings(t.take())).toEqual([0])
    expect(actions(t.run(4000))).not.toContain('hips')
  })

  it('does not turn after a gentle put down, or when she ends up sitting', () => {
    const gentle = started()
    thrown(gentle, 100)
    expect(facings(gentle.run(30_000))).toEqual([])

    const seated = started()
    seated.director.motion('held')
    seated.director.motion('air', 600, -600)
    seated.director.motion('sitting')
    expect(facings(seated.run(30_000))).toEqual([])
  })
})

describe('the window under her is gone', () => {
  it('looks down with wide eyes, and after the landing up at where it was', () => {
    const t = setup()
    t.director.start()
    t.director.ledgeGone()
    expect(t.take()).toEqual([{ face: 'surprised' }, { action: 'lookDown' }, { gaze: [0, -1] }])
    t.clock.advance(450)
    t.director.motion('air', 0, 300)
    t.director.motion('landing', 0, 0, { kind: 'land', vx: 0, vy: 800 })
    t.take()
    const after = t.run(AFTER_LIGHT_MS)
    expect(actions(after)).toContain('lookUp')
    expect(after).toContainEqual({ gaze: [0, 1] })
    expect(facings(t.run(30_000))).toEqual([])
  })
})

describe('the evening sky', () => {
  function evening(hour = 17) {
    const t = setup({ hour })
    t.director.start()
    return t
  }

  it('comes after ten minutes alone between 17 and 19, once a day', () => {
    const t = evening()
    expect(facings(t.run(10 * 60_000 - 1000))).not.toContain(180)
    expect(facings(t.run(20_000))).toContain(180)
    expect(facings(t.run(4 * 60_000)).at(-1)).toBe(0)
    expect(facings(t.run(60 * 60_000))).not.toContain(180)
  })

  it('comes again the next day', () => {
    const t = evening()
    expect(facings(t.run(15 * 60_000))).toContain(180)
    expect(facings(t.run(20 * 60_000))).not.toContain(180)
    t.state.slept += 24 * 60 * 60_000
    expect(facings(t.run(15 * 60_000))).toContain(180)
  })

  it('waits for ten minutes after a talk, her words, or a full reaction', () => {
    for (const act of [
      (t: Fixture) => t.director.attend(),
      (t: Fixture) => t.director.setSpeaking(true),
      (t: Fixture) => void t.director.trigger('success'),
    ]) {
      const t = evening()
      t.run(9 * 60_000)
      act(t)
      t.director.setSpeaking(false)
      expect(facings(t.run(9 * 60_000))).not.toContain(180)
      expect(facings(t.run(2 * 60_000))).toContain(180)
    }
  })

  it.each([16, 19])('does not come at %d', (hour) => {
    expect(facings(evening(hour).run(30 * 60_000))).not.toContain(180)
  })

  it('turns round at once for a pointer within 250 points, with a twitch of her shoulder', () => {
    const t = evening()
    t.run(10 * 60_000 + 20_000)
    expect(t.director.scene).toBe('sky')
    t.state.pointer = { x: 200, y: 0 }
    const seen = t.run(200)
    expect(actions(seen)).toContain('flinch')
    expect(facings(seen)).toEqual([0])
    expect(t.director.scene).toBeUndefined()
  })
})

describe('a desktop event that comes again', () => {
  it('gets smaller within three hours, and is full again after', () => {
    const t = setup({ random: () => 0 })
    const react = () => {
      t.clock.advance(5000)
      t.director.trigger('screenshot')
      return t.take()
    }
    expect(faces(react())).toEqual(['wink'])
    for (let i = 0; i < 2; i += 1)
      expect(react()).toEqual([{ action: 'nod' }])
    for (let i = 0; i < 3; i += 1)
      expect(react()).toEqual([{ gaze: [-0.7, -0.2], eyesOnly: true }])
    // Three hours after the last of them.
    t.clock.advance(3 * 60 * 60_000 - 60_000)
    expect(react()).toEqual([{ gaze: [-0.7, -0.2], eyesOnly: true }])
    t.clock.advance(3 * 60 * 60_000)
    expect(faces(react())).toHaveLength(1)
  })

  it('does not count your hand, or an answer to a talk', () => {
    const t = setup()
    for (let i = 0; i < 6; i += 1) {
      t.clock.advance(10_000)
      t.director.pet('head')
      expect(faces(t.take())).toHaveLength(1)
      t.clock.advance(10_000)
      t.director.trigger('success')
      const seen = t.take()
      expect(faces(seen).length + actions(seen).length).toBeGreaterThan(0)
    }
  })
})

describe('petting', () => {
  it('has two or three reactions or more for each part, and never the same twice in a row', () => {
    for (const part of Object.keys(PETTING) as Array<keyof typeof PETTING>) {
      expect(PETTING[part].flat().length, part).toBeGreaterThanOrEqual(2)
      const petting = new Petting()
      let last: unknown
      for (let i = 0; i < 12; i += 1) {
        const next = petting.next(part, i * 1000, () => 0)
        expect(next, part).not.toBe(last)
        last = next
      }
    }
  })

  it('goes from shy to enjoying it to embarrassed, and starts over after a pause', () => {
    const petting = new Petting()
    const stageOf = (now: number) => {
      const next = petting.next('head', now, () => 0)
      return PETTING.head.findIndex(pool => pool.includes(next))
    }
    expect([0, 1000, 2000, 3000, 4000].map(stageOf)).toEqual([0, 0, 1, 1, 2])
    expect(stageOf(20_000)).toBe(0)
  })
})

describe('a direction set by hand', () => {
  function held(degrees = 90) {
    const t = setup()
    t.director.start()
    t.director.holdFacing(degrees)
    expect(facings(t.take())).toEqual([degrees])
    return t
  }

  it('stays for its time with no scene and no watch of the pointer, and then she faces the front', () => {
    const t = held()
    t.state.pointer = { x: -300, y: 0 }
    const during = t.run(FACING_HOLD_MS - 400)
    expect(facings(during)).toEqual([])
    expect(during.filter(item => item.gaze !== undefined && item.eyesOnly !== true).length).toBeLessThanOrEqual(1)
    expect(t.director.scene).toBeUndefined()
    t.state.pointer = { x: 2000, y: 0 }
    expect(facings(t.run(800))).toEqual([0])
    expect(t.director.facing).toBe(0)
  })

  it('starts its time again with a new direction', () => {
    const t = held()
    t.run(FACING_HOLD_MS - 1000)
    t.director.holdFacing(180)
    expect(facings(t.take())).toEqual([180])
    expect(facings(t.run(FACING_HOLD_MS - 1000))).toEqual([])
    expect(facings(t.run(1400))).toEqual([0])
  })

  it('ends with its time also while she speaks and while you are away', () => {
    for (const keep of [
      (t: Fixture) => t.director.setSpeaking(true),
      (t: Fixture) => { t.state.idle = { seconds: 600, locked: false } },
    ]) {
      const t = held()
      keep(t)
      expect(facings(t.run(FACING_HOLD_MS + 400))[0]).toBe(0)
    }
  })

  it('ends at once when she is quiet, leaves on a trip, is called, is lifted, or sits', () => {
    for (const end of [
      (t: Fixture) => { t.state.calm = true },
      (t: Fixture) => t.director.depart(),
      (t: Fixture) => t.director.summoned(),
      (t: Fixture) => t.director.motion('held'),
      (t: Fixture) => t.director.motion('sitting'),
    ]) {
      const t = held()
      end(t)
      expect(facings(t.run(400))).toEqual([0])
      expect(t.director.facing).toBe(0)
    }
  })

  it('ends a scene that runs', () => {
    const t = setup()
    t.director.start()
    t.director.playScene('noise')
    t.director.holdFacing(-45)
    expect(t.director.scene).toBeUndefined()
    expect(t.director.facing).toBe(-45)
  })
})

it('changes a pending scene without rerolling or starving it on refresh', () => {
  const t = setup({ random: () => 0 })
  t.director.start()
  t.state.idle.seconds = 3
  for (let i = 0; i < 89; i++) {
    t.director.setActivity('quiet')
    t.director.setActivity('lively')
    t.director.setActivity('lively')
    t.clock.advance(1000)
    expect(t.director.scene).toBeUndefined()
  }
  expect(scenes(t, 2000)).toHaveLength(1)
})

it('paces real daily scenes over four hours and preserves the default random sequence', () => {
  const run = (activity?: 'quiet' | 'normal' | 'lively') => {
    const t = setup({ random: seeded() })
    t.state.idle.seconds = 3
    t.director.start()
    if (activity)
      t.director.setActivity(activity)
    const seen = scenes(t, 240 * 60_000)
    const min = activity === 'quiet' ? 360_000 : activity === 'lively' ? 90_000 : 120_000
    for (const [i, scene] of seen.entries()) {
      const gap = scene.at - (seen[i - 1]?.at ?? 0)
      expect(gap).toBeGreaterThanOrEqual(min)
      expect(gap).toBeLessThanOrEqual(2 * min + 11_000)
    }
    t.state.calm = true
    expect(scenes(t, 30 * 60_000)).toEqual([])
    return seen
  }
  const normal = run('normal')
  expect(run()).toEqual(normal)
  expect(run('quiet').length).toBeLessThan(normal.length / 2)
  expect(run('lively').length).toBeGreaterThan(normal.length)
})

it('defers extra scenes through typing, meetings and full screen', () => {
  const t = setup()
  t.director.setActivity('lively')
  t.director.start()
  expect(scenes(t, 300_000)).toEqual([])
  t.state.idle.seconds = 3
  for (const key of ['meeting', 'fullscreen'] as const) {
    t.state[key] = true
    expect(scenes(t, 300_000)).toEqual([])
    t.state[key] = false
  }
  expect(scenes(t, 2000)).toHaveLength(1)
})

it('retimes an unsuccessful scene pick even during its retry without extending the original plan', () => {
  const t = setup({ random: () => 0 })
  vi.mocked(pickScene).mockClear().mockReturnValueOnce(undefined)
  t.director.start()
  t.clock.advance(125_000)
  expect(pickScene).toHaveBeenCalledOnce()
  for (let i = 0; i < 23; i++) {
    t.director.setActivity('normal')
    t.director.setActivity('quiet')
    t.clock.advance(10_000)
  }
  expect(pickScene).toHaveBeenCalledOnce()
  expect(scenes(t, 6000)).toHaveLength(1)
})

it('keeps the retry floor when a faster plan would already be due', () => {
  const t = setup({ random: () => 0 })
  t.state.idle.seconds = 3
  vi.mocked(pickScene).mockClear().mockReturnValueOnce(undefined)
  t.director.start()
  t.clock.advance(125_000)
  t.director.setActivity('lively')
  expect(scenes(t, 24_000)).toEqual([])
  expect(pickScene).toHaveBeenCalledOnce()
  expect(scenes(t, 2000)).toHaveLength(1)
})
