import type { DirectorStage } from '../director'

import { describe, expect, it } from 'vitest'

import { AFTER_LIGHT_MS, Director } from '../director'
import { FakeClock } from '../test-support'
import { FADE_WINDOW_MS } from './fading'
import { Petting, PETTING } from './petting'
import { DAILY_SCENES } from './scenes'
import { Energy, pickScene, RECENT_SCENES, sceneWeight } from './selector'

type Sent = Record<string, unknown>

function setup(options: { hour?: number, random?: () => number } = {}) {
  const clock = new FakeClock()
  const sent: Sent[] = []
  const state = {
    hour: options.hour ?? 10,
    calm: false,
    fullscreen: false,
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
    gaze: (x, y, _durationMs, eyesOnly) => sent.push({ gaze: [x, y], ...(eyesOnly ? { eyesOnly } : {}) }),
    facing: degrees => sent.push({ facing: degrees }),
    mark: name => sent.push({ mark: name }),
    stop: () => sent.push({ stop: true }),
  }
  const director = new Director({
    clock,
    stage,
    calm: () => state.calm,
    random: options.random ?? (() => 0.5),
    hour: () => state.hour,
    wall: () => start + clock.now() + state.slept,
    pointer: () => state.pointer,
    idle: () => state.idle,
    fullscreen: () => state.fullscreen,
  })
  const take = () => sent.splice(0)
  const run = (ms: number) => {
    clock.advance(ms)
    return take()
  }
  return { clock, director, state, take, run }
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

  const context = { now: 0, hour: 10, energy: 80, sitting: false, recent: [], lastRun: new Map<string, number>(), random: () => 0 }

  it('wait out their cooldown, and none of the last four comes again', () => {
    const [first] = DAILY_SCENES
    expect(pickScene(DAILY_SCENES, context)?.name).toBe(first!.name)
    const lastRun = new Map([[first!.name, 0]])
    expect(pickScene(DAILY_SCENES, { ...context, now: first!.cooldownMs - 1, lastRun })?.name).not.toBe(first!.name)
    expect(pickScene(DAILY_SCENES, { ...context, now: first!.cooldownMs, lastRun })?.name).toBe(first!.name)
    const recent = DAILY_SCENES.slice(0, RECENT_SCENES).map(scene => scene.name)
    expect(pickScene(DAILY_SCENES, { ...context, recent })?.name).toBe(DAILY_SCENES[RECENT_SCENES]!.name)
    expect(pickScene(DAILY_SCENES.slice(0, RECENT_SCENES), { ...context, recent })).toBeUndefined()
  })

  it('come more in their part of the day, and by her energy', () => {
    const of = (name: string) => DAILY_SCENES.find(scene => scene.name === name)!
    expect(sceneWeight(of('stayAwake'), 1, 80)).toBeGreaterThan(sceneWeight(of('stayAwake'), 14, 80) * 3)
    expect(sceneWeight(of('stretch'), 8, 80)).toBeGreaterThan(sceneWeight(of('stretch'), 14, 80))
    expect(sceneWeight(of('daydream'), 14, 80)).toBeGreaterThan(sceneWeight(of('daydream'), 8, 80))
    expect(sceneWeight(of('tiptoe'), 14, 90)).toBeGreaterThan(sceneWeight(of('tiptoe'), 14, 10))
    expect(sceneWeight(of('stayAwake'), 14, 10)).toBeGreaterThan(sceneWeight(of('stayAwake'), 14, 90))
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
      expect(seen.slice(Math.max(0, i - RECENT_SCENES), i).map(item => item.name)).not.toContain(seen[i]!.name)
    }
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
    t.run(4000)
    t.state.calm = true
    t.director.stop()
    expect(facings(t.take())).toEqual([0])
    expect(t.run(20 * 60_000)).toEqual([])
  })

  it('and no turn come with a full-screen window in front: she only blinks and looks', () => {
    const t = setup({ random: seeded() })
    t.state.fullscreen = true
    t.state.pointer = { x: 200, y: 0 }
    t.director.start()
    const seen = t.run(20 * 60_000)
    expect(t.director.scene).toBeUndefined()
    expect(facings(seen)).toEqual([])
    expect(actions(seen)).toEqual([])
    expect(seen.some(item => item.gaze !== undefined)).toBe(true)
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
    expect(actions(t.run(5000))).toContain('deepBreath')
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

  it('does not nap or start awake with a full-screen window in front', () => {
    const t = setup()
    t.state.fullscreen = true
    t.director.start()
    t.state.idle = { seconds: 600, locked: false }
    t.run(2000)
    expect(t.director.scene).toBeUndefined()
    expect(faces(back(t))).toEqual([])

    const film = napping()
    film.state.fullscreen = true
    film.run(1000)
    expect(film.director.scene).toBeUndefined()
    expect(faces(back(film))).toEqual([])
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

  it('turns her back for ten seconds, glances, and turns round, every time', () => {
    const t = started()
    for (let i = 0; i < 2; i += 1) {
      thrown(t)
      // First the reaction of the landing, on her face.
      expect(facings(t.run(AFTER_LIGHT_MS + 500))).toEqual([])
      const seen = t.run(5000)
      expect(facings(seen)).toEqual([90, 180])
      expect(facings(t.run(6000))).toEqual([])
      expect(facings(t.run(10_000))).toEqual([45, 0])
      t.run(30_000)
    }
  })

  it('turns round at once for a hand on her head, and is shy', () => {
    for (const wait of [200, 8000]) {
      const t = started()
      thrown(t)
      t.run(wait)
      t.director.pet('head')
      const seen = t.take()
      expect(faces(seen)).toEqual(['shy'])
      expect(facings(seen)).toEqual(wait > 5000 ? [0] : [])
      const after = t.run(30_000)
      expect(facings(after)).toEqual([])
      // The reaction that was to follow the landing does not cover the shy face.
      expect(faces(after)).toEqual([])
    }
  })

  it('faces the front again when she is picked up', () => {
    const t = started()
    thrown(t)
    t.run(8000)
    t.director.motion('held')
    expect(facings(t.take())).toEqual([0])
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
    t.clock.advance(FADE_WINDOW_MS)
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
