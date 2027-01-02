import type { TriggerName } from '../shared'
import type { DirectorStage } from './director'
import type { Performance } from './triggers'

import { describe, expect, it } from 'vitest'

import { ACTION_NAMES, FACE_NAMES, TRIGGER_NAMES } from '../shared'
import { AFTER_HEAVY_MS, Director, THROW_WINDOW_MS } from './director'
import { RubDetector, ShakeDetector } from './gestures'
import { FADE_WINDOW_MS } from './life/fading'
import { Petting } from './life/petting'
import { FakeClock } from './test-support'
import { IDLE_BLINKS, PRIORITY, TRIGGERS } from './triggers'

function setup(options: { random?: () => number, hour?: number, travelling?: boolean, rubbed?: () => void } = {}) {
  const clock = new FakeClock()
  const sent: Array<Record<string, unknown>> = []
  const calm = { on: false }
  const stage: DirectorStage = {
    face: (name, extra) => sent.push({ face: name, ...extra }),
    action: (name, idle) => sent.push({ action: name, ...(idle ? { idle } : {}) }),
    gaze: (x, y) => sent.push({ gaze: [x, y] }),
    facing: degrees => sent.push({ facing: degrees }),
    mark: name => sent.push({ mark: name }),
    stop: () => sent.push({ stop: true }),
  }
  const director = new Director({
    clock,
    stage,
    calm: () => calm.on,
    random: options.random ?? (() => 0),
    hour: () => options.hour ?? 14,
    cursor: () => ({ x: 0.5, y: 0 }),
    // On her way somewhere she begins no scene of her own, so only her blinks and looks are left.
    travelling: () => options.travelling ?? false,
    rubbed: options.rubbed,
  })
  /** What was sent since the last call. */
  const take = () => sent.splice(0)
  return { clock, director, sent, calm, take }
}

const faces = (sent: Array<Record<string, unknown>>) => sent.flatMap(item => (item.face === undefined ? [] : [item.face]))
const actions = (sent: Array<Record<string, unknown>>) => sent.flatMap(item => (item.action === undefined ? [] : [item.action]))

/** The rows of the card: what happens, and the faces and actions that a candidate may use. */
const ROWS: Array<[TriggerName, string[]]> = [
  ['tapHead', ['shy', 'smile', 'tiltLeft', 'tiltRight']],
  ['tapStreak3', ['speechless', 'lookUp']],
  ['tapStreak5', ['disgust', 'recoil', 'shake', 'puffed', 'hips', 'huffStomp']],
  ['tapBody', ['puzzled', 'smile', 'tiltLeft', 'leanIn']],
  ['rub', ['bliss', 'shy', 'smile', 'sway']],
  ['lifted', ['startled', 'surprised']],
  ['liftedAgain', ['puffed', 'speechless']],
  ['shaken', ['dizzy', 'dizzySway', 'sway']],
  ['stillDizzy', ['dizzy', 'dizzySway', 'sway']],
  ['airRise', ['surprised', 'startled']],
  ['airFall', ['worried', 'brace']],
  ['bump', ['brace', 'squeeze']],
  ['landLight', ['surprised', 'blank']],
  ['landHeavy', ['blank', 'dizzy']],
  ['thrownLight', ['smug', 'relieved', 'smile']],
  ['thrownHeavy', ['puffed', 'angry', 'hips']],
  ['thrownAgain', ['dizzy', 'puffed', 'dizzySway', 'shake']],
  ['sitDown', ['relieved', 'smile', 'deepBreath']],
  ['windowClosed', ['surprised', 'startled', 'flinch', 'recoil', 'jumpBack']],
  ['shakenOff', ['angry', 'puffed', 'shake', 'hips']],
  ['success', ['smile', 'serious', 'nod', 'tiltRight', 'giggle']],
  ['failure', ['worried', 'puzzled', 'serious', 'lookDown', 'tiltRight']],
  ['unclear', ['puzzled', 'tiltLeft', 'tiltRight']],
  ['praise', ['shy', 'smile', 'tiltRight', 'tiptoe', 'squirm', 'puffChest', 'giggle']],
  ['listen', ['serious', 'expectant', 'leanIn']],
  ['think', ['thinking', 'lookUp', 'tiltRight', 'chin']],
  ['waiting', ['thinking', 'tiltLeft', 'chin', 'fidget']],
  ['copied', ['glanceLeft', 'glanceRight', 'nod']],
  ['pasted', ['glanceLeft', 'glanceRight', 'nod']],
  ['saved', ['smile', 'nod']],
  ['undo', ['awkward', 'mischief', 'smile', 'peek']],
  ['greet', ['smile', 'wink', 'leanIn', 'nod', 'tiltRight', 'wave']],
  ['schedule', ['smile', 'readPaper']],
  ['meeting', ['serious', 'smile', 'bow']],
  ['meal', ['smile', 'sway', 'leanIn', 'starryEyes']],
  ['bedtime', ['sleepy', 'yawn', 'yawning', 'doze', 'nodOff', 'rubEye']],
  ['sit', ['smile', 'bigStretch']],
  ['tea', ['smile', 'holdTea']],
  ['focus', ['serious', 'nod', 'leanIn']],
  ['focusDone', ['smile', 'bliss', 'cheer']],
  ['chargingLow', ['relieved', 'worried', 'deepBreath', 'nod']],
  ['charging', ['smile', 'relieved', 'nod']],
  ['netDown', ['worried', 'puzzled', 'lookAround', 'tiltLeft']],
  ['netUp', ['relieved', 'smile', 'nod']],
  ['download', ['smile', 'peek', 'nod', 'starryEyes']],
  ['screenshot', ['wink', 'surprised', 'tiltRight', 'flinch']],
  ['readPaper', ['smile', 'readPaper']],
  ['commandSucceeded', ['smile', 'serious', 'nod', 'nodTwice', 'giggle']],
  ['commandFailed', ['serious', 'puzzled', 'awkward', 'lookDown', 'tiltLeft']],
  ['volume', ['nod', 'tiltRight']],
  ['unmute', ['smile', 'expectant', 'leanIn']],
  ['music', ['bliss', 'smile', 'sway', 'nodTwice', 'stepDance']],
  ['screenDim', ['puzzled', 'sleepy', 'leanIn']],
  ['screenBright', ['squeeze', 'surprised', 'flinch', 'recoil', 'jumpBack']],
  ['appeared', ['smile', 'tiptoe', 'peek', 'wave', 'hop']],
  ['resized', ['surprised', 'puzzled', 'tiptoe', 'lookDown']],
  ['moved', ['smile', 'nod', 'sway']],
  ['hushed', ['wink', 'serious', 'shush']],
  ['unhushed', ['smile', 'expectant', 'tiptoe', 'leanIn']],
]

/** The faces whose features are drawn by code, and what else came into a row with them. */
const DRAWN_ROWS: Partial<Record<TriggerName, string[]>> = {
  tapHead: ['catSmile', 'heartEyes'],
  tapBody: ['scrunch', 'tongueOut', 'tiltRight'],
  rub: ['catSmile'],
  thrownLight: ['catSmug'],
  unclear: ['beanStare'],
  praise: ['catSmile', 'heartEyes'],
  waiting: ['catPlead', 'beanStare'],
  undo: ['tongueOut', 'catGiggle'],
  greet: ['catSmile'],
  meal: ['drool', 'starEyes'],
  bedtime: ['snooze'],
  chargingLow: ['catPlead'],
  netDown: ['flustered'],
  download: ['starEyes'],
}

describe('the trigger table', () => {
  it('has a row for every trigger, and this test names every row', () => {
    expect(Object.keys(TRIGGERS).sort()).toEqual([...TRIGGER_NAMES].sort())
    expect(ROWS.map(row => row[0]).sort()).toEqual([...TRIGGER_NAMES].sort())
  })

  it.each(ROWS)('%s picks from its own faces and actions', (name, allowed) => {
    const { candidates } = TRIGGERS[name]
    expect(candidates.length).toBeGreaterThanOrEqual(2)
    expect(new Set(candidates.map(candidate => `${candidate.face}/${candidate.action}`)).size).toBe(candidates.length)
    for (const { face, action } of candidates) {
      expect(face ?? action).toBeDefined()
      for (const used of [face, action].filter(Boolean))
        expect([...allowed, ...DRAWN_ROWS[name] ?? []]).toContain(used)
      if (face)
        expect(FACE_NAMES).toContain(face)
      if (action)
        expect(ACTION_NAMES).toContain(action)
    }
  })

  it.each(['success', 'commandSucceeded'] as const)('%s keeps the serious nod brief', (name) => {
    const nod = TRIGGERS[name].candidates.find(item => item.face === 'serious')
    expect(nod).toMatchObject({ action: 'nod', plain: true, holdMs: 2500 })
  })

  it.each(['failure', 'commandFailed'] as const)('%s shows a brief face without comic marks', (name) => {
    for (const item of TRIGGERS[name].candidates) {
      expect(item.face).toBeDefined()
      expect(item.plain).toBe(true)
      expect(item.mark).toBeUndefined()
      expect(item.holdMs).toBeLessThanOrEqual(3000)
    }
  })

  it.each([0, 0.5, 0.999999])('gives no candidate two times in a row, five times over (random %d)', (value) => {
    for (const name of TRIGGER_NAMES) {
      const t = setup({ random: () => value })
      const seen: string[] = []
      for (let i = 0; i < 5; i += 1) {
        // Past the fade of a desktop event, or the same one would get smaller.
        t.clock.advance(FADE_WINDOW_MS + 1000)
        expect(t.director.trigger(name), name).toBe(true)
        seen.push(JSON.stringify(t.take()))
      }
      expect(new Set(seen).size, name).toBeGreaterThan(1)
      for (let i = 1; i < seen.length; i += 1)
        expect(seen[i], name).not.toBe(seen[i - 1])
    }
  })

  it('has each face of a row of drawn faces in that row', () => {
    for (const [name, listed] of Object.entries(DRAWN_ROWS)) {
      const used = TRIGGERS[name as TriggerName].candidates.map(candidate => candidate.face)
      for (const face of listed!.filter(item => (FACE_NAMES as readonly string[]).includes(item)))
        expect(used, name).toContain(face)
    }
  })

  it('does not show the same drawn face for one trigger and then for the next', () => {
    // The last candidate of both rows is the heart eyes.
    const t = setup({ random: () => 0.999999 })
    t.director.trigger('tapHead')
    t.clock.advance(30_000)
    t.director.trigger('praise')
    expect(faces(t.take())).toEqual(['heartEyes', 'catSmile'])
  })

  it('does not show the same drawn face for a row and then for a hand on her', () => {
    const last = () => 0.999999
    expect(new Petting().next('head', 0, last).face).toBe('catSmile')
    expect(new Petting().next('head', 0, last, 'catSmile').face).toBe('smile')

    // The last of both is the tongue: the hand gets the one before it.
    const t = setup({ random: last })
    t.director.trigger('tapBody')
    t.clock.advance(30_000)
    t.director.pet('body')
    expect(faces(t.take())).toEqual(['tongueOut', 'scrunch'])
  })

  it('takes the fall from a window and its line as one', () => {
    const t = setup()
    expect(t.director.trigger('windowClosed')).toBe(true)
    t.clock.advance(300)
    expect(t.director.trigger('windowClosed')).toBe(false)
  })

  it('takes a desktop event that comes by two ways as one', () => {
    const t = setup()
    expect(t.director.trigger('success')).toBe(true)
    expect(t.director.trigger('success')).toBe(false)
    t.clock.advance(1000)
    expect(t.director.trigger('success')).toBe(true)
  })
})

describe('priority', () => {
  it('lets a higher one stop a lower one, and not the other way round', () => {
    const t = setup()
    t.director.trigger('meeting')
    t.director.tapHead()
    expect(faces(t.take())).toEqual(['serious', 'shy'])
    t.director.trigger('success')
    expect(t.take()).toEqual([])
    t.clock.advance(3000)
    expect(t.director.trigger('success')).toBe(true)
  })

  it('keeps everything lower away while she is held or in the air', () => {
    const t = setup()
    t.director.motion('held')
    t.take()
    t.clock.advance(30_000)
    expect(t.director.trigger('success')).toBe(false)
    t.director.tapBody()
    t.director.motion('air', 0, 100)
    expect(t.director.play({ face: 'smile' }, PRIORITY.user)).toBe(false)
    t.director.motion('standing')
    t.clock.advance(3000)
    expect(t.director.trigger('success')).toBe(true)
  })
})

describe('the goodbye before a quiet time', () => {
  it('asks for a face without a comic mark', () => {
    const t = setup()
    t.director.trigger('hushed')
    expect(t.take()[0]).toMatchObject({ face: 'wink', symbols: false })
  })
})

describe('quiet, a game, do-not-disturb, and hidden', () => {
  it('does nothing: no reaction, no small action, no blink, no look', () => {
    const t = setup()
    t.calm.on = true
    t.director.start()
    t.director.tapHead()
    t.director.trigger('success')
    t.director.motion('held')
    t.director.motion('standing')
    t.clock.advance(600_000)
    expect(t.take()).toEqual([])
  })

  it('ends what runs', () => {
    const t = setup()
    t.director.trigger('success')
    t.take()
    t.director.stop()
    expect(t.take()).toEqual([{ stop: true }])
  })
})

describe('your hand', () => {
  it('counts taps on the head in a row: shy, then she enjoys it, then it embarrasses her', () => {
    const t = setup()
    const seen: unknown[][] = []
    for (let i = 0; i < 5; i += 1) {
      t.clock.advance(800)
      t.director.tapHead()
      seen.push(faces(t.take()))
    }
    expect(seen.map(item => item[0])).toEqual(['shy', 'shy', 'smile', 'bliss', 'awkward'])
    t.clock.advance(7000)
    t.director.tapHead()
    expect(faces(t.take())).toEqual(['shy'])
  })

  it('takes a rub over her head, keeps the face while it goes on, and lets it fade after', () => {
    const t = setup()
    for (let i = 0; i < 40; i += 1) {
      t.clock.advance(100)
      t.director.pointer({ x: i % 2 ? 130 : 100, y: 50 }, true)
    }
    const sent = t.take()
    expect(sent[0]).toEqual({ face: 'bliss', holdMs: 2500 })
    expect(sent.length).toBeGreaterThan(2)
    for (const item of sent)
      expect(item).toEqual({ face: 'bliss', holdMs: 2500 })
    t.clock.advance(5000)
    expect(t.take()).toEqual([])
  })

  it('tells of one rub once, however long it goes on, and of the next one after a pause (PRO-1639)', () => {
    let rubs = 0
    const t = setup({ rubbed: () => rubs++ })
    const rub = () => {
      for (let i = 0; i < 40; i += 1) {
        t.clock.advance(100)
        t.director.pointer({ x: i % 2 ? 130 : 100, y: 50 }, true)
      }
    }
    rub()
    expect(rubs).toBe(1)
    t.clock.advance(10_000)
    rub()
    expect(rubs).toBe(2)
  })

  it('does not take a pointer that only passes over her head, or one that rubs beside it', () => {
    const rubs = new RubDetector()
    for (let x = 0; x < 300; x += 20)
      expect(rubs.push({ x, y: 0 }, true, x)).toBe(false)
    for (let i = 0; i < 20; i += 1)
      expect(rubs.push({ x: i % 2 ? 40 : 0, y: 0 }, false, i)).toBe(false)
  })
})

describe('her body', () => {
  it('is startled when picked up, and has had enough the third time within a minute', () => {
    const t = setup()
    const picked = () => {
      t.director.motion('held')
      const face = faces(t.take())[0]
      t.director.motion('standing')
      t.take()
      t.clock.advance(5000)
      return face
    }
    expect([picked(), picked(), picked()]).toEqual(['startled', 'surprised', 'puffed'])
    t.clock.advance(60_000)
    expect(['startled', 'surprised']).toContain(picked())
  })

  it('gets dizzy from a fast shake, and stays dizzy for a while after she is put down', () => {
    const t = setup()
    t.director.motion('held')
    t.take()
    for (let i = 0; i < 8; i += 1) {
      t.clock.advance(150)
      t.director.motion('held', i % 2 ? 1200 : -1200)
    }
    expect(faces(t.take())).toEqual(['dizzy'])
    t.director.motion('standing')
    expect(t.take()).toContainEqual({ face: 'dizzy', holdMs: 4000 })
  })

  it('is not shaken by a slow drag', () => {
    const shake = new ShakeDetector()
    for (let i = 0; i < 20; i += 1)
      expect(shake.push(i % 2 ? 300 : -300, i * 100)).toBe(false)
  })

  it('is surprised going up, worried in a long fall, and dazed at a hard landing', () => {
    const t = setup()
    t.director.motion('air', 0, -900)
    expect(t.take()).toEqual([{ face: 'surprised', holdMs: 60_000, symbols: false }])
    t.director.motion('air', 0, 2000)
    expect(t.take()).toEqual([{ face: 'worried', holdMs: 60_000, symbols: false }, { mark: 'speedLines' }])
    t.director.motion('landing')
    const sent = t.take()
    expect(faces(sent)).toEqual(['neutral', 'blank'])
    expect(sent).toContainEqual({ mark: 'dust' })
    // The stage moves her body. The director adds no action on top of it.
    expect(actions(sent)).toEqual([])
  })

  it('screws her eyes up at a hit on a side or on the top, with stars, and keeps that face over the fall for a moment', () => {
    for (const kind of ['wall', 'ceiling'] as const) {
      const t = setup()
      t.director.motion('air', 800, 100)
      t.take()
      t.director.motion('air', -300, 100, { kind, vx: 800, vy: 100 })
      expect(t.take(), kind).toEqual([{ face: 'brace', holdMs: 700, symbols: false }, { mark: 'stars' }])
      t.clock.advance(100)
      t.director.motion('air', -300, 1200)
      expect(t.take()).toEqual([])
      t.clock.advance(700)
      t.director.motion('air', -300, 1400)
      expect(faces(t.take())).toEqual(['worried'])
    }
  })

  it('reads a hard landing from the speed of the hit', () => {
    const t = setup()
    t.director.motion('landing', 0, 0, { kind: 'land', vx: 0, vy: 2200 })
    expect(t.take()).toContainEqual({ face: 'blank', holdMs: 1400 })
  })

  /** A throw to the side and up, and the landing after it, with what comes then. */
  function thrown(t: ReturnType<typeof setup>, speed: number) {
    t.director.motion('held')
    t.director.motion('air', 600, -600)
    t.director.motion('air', 300, speed)
    t.director.motion('landing', 0, 0, { kind: 'land', vx: 0, vy: speed })
    t.take()
    t.clock.advance(AFTER_HEAVY_MS)
    return faces(t.take())
  }

  it('is surprised by a throw to the side, which does not rise', () => {
    const t = setup()
    t.director.motion('held')
    t.take()
    t.director.motion('air', 900, 0)
    expect(faces(t.take())).toEqual(['neutral', 'surprised'])
  })

  it('is smug after a soft landing from a throw, and cross after a hard one', () => {
    const soft = setup()
    expect(thrown(soft, 800)).toEqual(['smug'])
    const hard = setup()
    expect(thrown(hard, 2200)).toEqual(['puffed'])
  })

  it('has had enough at the third throw in a short time', () => {
    const t = setup()
    for (const expected of ['smug', 'relieved', 'dizzy']) {
      expect(thrown(t, 800)).toEqual([expected])
      t.clock.advance(3000)
    }
    t.clock.advance(THROW_WINDOW_MS)
    expect(['smug', 'relieved']).toContain(thrown(t, 800)[0])
  })

  it('does not react to the landing when she is picked up again first, or when she was only put down', () => {
    const t = setup()
    t.director.motion('held')
    t.director.motion('air', 600, -600)
    t.director.motion('landing')
    t.director.motion('held')
    t.take()
    t.clock.advance(AFTER_HEAVY_MS)
    expect(faces(t.take())).toEqual([])

    const put = setup()
    put.director.motion('held')
    put.director.motion('landing')
    put.take()
    put.clock.advance(AFTER_HEAVY_MS)
    expect(faces(put.take())).toEqual([])
  })

  it('says nothing about a throw while she is calm', () => {
    const t = setup()
    t.calm.on = true
    expect(thrown(t, 2200)).toEqual([])
  })

  it('breathes out when she sits down, one time', () => {
    const t = setup()
    t.director.motion('sitting')
    t.director.motion('sitting')
    expect(faces(t.take())).toEqual(['relieved'])
  })
})

describe('the idle time', () => {
  function watch(t: ReturnType<typeof setup>, ms: number) {
    const seen: Array<Record<string, unknown>> = []
    for (let at = 0; at < ms; at += 1000) {
      t.clock.advance(1000)
      seen.push(...t.take())
    }
    return seen
  }

  it('blinks and looks between her scenes, and everything small runs at the idle rate', () => {
    const t = setup()
    t.director.start()
    const seen = watch(t, 60_000)
    expect(actions(seen).every(name => String(name).startsWith('blink'))).toBe(true)
    expect(actions(seen).length).toBeGreaterThan(5)
    expect(seen.some(item => item.gaze !== undefined)).toBe(true)
    for (const item of seen.filter(item => item.action !== undefined))
      expect(item.idle).toBe(true)
  })

  it('picks her blinks 20, 3, and 2 in 25, and no double one twice in a row (PRO-1285)', () => {
    const shares = IDLE_BLINKS.reduce<Record<string, number>>((all, name) => ({ ...all, [name]: (all[name] ?? 0) + 1 }), {})
    expect(shares).toEqual({ blink: 20, blinkSlow: 3, blinkDouble: 2 })
    // This number picks the double blink every time.
    const t = setup({ random: () => 0.999999, travelling: true })
    t.director.start()
    const blinks = actions(watch(t, 60_000))
    expect(blinks.slice(0, 4)).toEqual(['blinkDouble', 'blink', 'blinkDouble', 'blink'])
  })

  it.each([0, 0.4, 0.999999])('looks several ways, none of the last two again (random %d) (PRO-1285)', (value) => {
    const t = setup({ random: () => value, travelling: true })
    t.director.start()
    const looks = watch(t, 600_000).flatMap(item => (item.gaze ? [String(item.gaze)] : []))
    expect(looks.length).toBeGreaterThan(8)
    for (let index = 2; index < looks.length; index += 1)
      expect([looks[index - 1], looks[index - 2]]).not.toContain(looks[index])
  })

  it('waits while she speaks and stops with dispose', () => {
    const t = setup()
    t.director.start()
    t.director.setSpeaking(true)
    expect(watch(t, 600_000).filter(item => !String(item.action).startsWith('blink'))).toEqual([])
    t.director.setSpeaking(false)
    t.director.dispose()
    expect(watch(t, 600_000)).toEqual([])
  })
})

describe('director: a jump of her own', () => {
  const impact = { kind: 'land' as const, vx: 300, vy: 1500 }

  function jump(own: boolean) {
    const t = setup()
    const before = t.director.lastAttended
    t.director.motion('air', 400, -900, undefined, own)
    t.clock.advance(300)
    t.director.motion('landing', 0, 0, impact, own)
    t.clock.advance(3000)
    return { ...t, before }
  }

  it('draws no reaction, and does not count as time with her', () => {
    const t = jump(true)
    expect(faces(t.sent)).toEqual([])
    expect(actions(t.sent)).toEqual([])
    expect(t.director.lastAttended).toBe(t.before)
  })

  it('differs from a throw, which does draw reactions', () => {
    expect(faces(jump(false).sent)).not.toEqual([])
  })
})
