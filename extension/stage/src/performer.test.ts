import type { ActionName, FaceName } from '../../shared/performances'
import type { Channel, ChannelValues } from './performance-data'
import type { PerformanceCore } from './performer'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { ACTION_MS, ACTION_NAMES, BLINK_ACTIONS, FACE_NAMES, isCute } from '../../shared/performances'
import { MAX_BEND, MAX_DIP, MAX_RISE } from './figure-motion'
import { ACTIONS, CHANNEL_PARAMETERS, FACES, SPEECH_CHANNELS } from './performance-data'
import { createPerformer, resolveChannels, sampleAction, sampleBody, writePerformance } from './performer'

/** The middle of the variation: each play is as large and as fast as the table says, and not mirrored. */
const FIXED = { random: () => 0.5 }

const models = join(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'natsume')

interface Parameter { min: number, max: number, rest: number }

/**
 * The parameters of a model with their real ranges, read from the moc file. Section 50 of the offset
 * table holds the 64-byte ids, and the three after it the maximums, the minimums, and the defaults.
 */
function mocParameters(directory: string, prefix: string): Map<string, Parameter> {
  const moc = readFileSync(join(models, directory, `${prefix}.moc3`))
  const count = JSON.parse(readFileSync(join(models, directory, `${prefix}.cdi3.json`), 'utf8')).Parameters.length as number
  const offset = (section: number) => moc.readUInt32LE(64 + section * 4)
  return new Map(Array.from({ length: count }, (_, index) => {
    const start = offset(50) + index * 64
    const id = moc.subarray(start, start + 64).toString('utf8').replace(/\0.*$/s, '')
    const read = (section: number) => moc.readFloatLE(offset(section) + index * 4)
    return [id, { max: read(51), min: read(52), rest: read(53) }]
  }))
}

/** Every direction of every pose. */
const DIRECTIONS = [
  ['front', 'standing/00_front', 'natsume_front'],
  ['left 3/4', 'standing/01_left_34', 'natsume_l34'],
  ['left side', 'standing/02_left_side', 'natsume_lside'],
  ['back', 'standing/03_back', 'natsume_back'],
  ['right side', 'standing/04_right_side', 'natsume_rside'],
  ['right 3/4', 'standing/05_right_34', 'natsume_r34'],
  ['carried', 'carry/00_front', 'natsume_carry'],
  ['sitting', 'sit/00_front', 'natsume_sit'],
].map(([name, directory, prefix]) => ({ name: name!, parameters: mocParameters(directory!, prefix!) }))

const front = DIRECTIONS[0]!.parameters

/** A core model over the real parameter table. It does not clamp, so a value out of range shows. */
function fakeCore(parameters: Map<string, Parameter>) {
  const ids = [...parameters.keys()]
  const indices = new Map(ids.map((id, index) => [id, index]))
  const values = new Map(ids.map(id => [id, parameters.get(id)!.rest]))
  const writes: string[] = []
  const known = (id: string): string => {
    if (!parameters.has(id))
      throw new Error(`no parameter ${id}`)
    return id
  }
  const core: PerformanceCore = {
    getParameterIndex: id => indices.get(id) ?? ids.length + 1,
    getParameterCount: () => ids.length,
    getParameterMinimumValue: index => parameters.get(ids[index]!)!.min,
    getParameterMaximumValue: index => parameters.get(ids[index]!)!.max,
    getParameterDefaultValue: index => parameters.get(ids[index]!)!.rest,
    getParameterValueById: id => values.get(known(id))!,
    setParameterValueById: (id, value) => {
      writes.push(known(id))
      values.set(id, value)
    },
    addParameterValueById: (id, value) => {
      writes.push(known(id))
      values.set(id, values.get(id)! + value)
    },
  }
  return { core, values, writes }
}

function expectInRange(parameters: Map<string, Parameter>, values: Map<string, number>, note: string): void {
  for (const [id, value] of values) {
    const { min, max } = parameters.get(id)!
    expect(value, `${note} ${id}`).toBeGreaterThanOrEqual(min - 1e-6)
    expect(value, `${note} ${id}`).toBeLessThanOrEqual(max + 1e-6)
  }
}

/**
 * One core for each direction, for a walk over many frames. A core is costly to build, and `expect` is costly
 * to call for each parameter of each frame, so a walk builds them once and only notes what is wrong.
 */
function rangeCheck() {
  const cores = DIRECTIONS.map(direction => ({ ...direction, ...fakeCore(direction.parameters) }))
  const outside = (parameters: Map<string, Parameter>, id: string, value: number): boolean =>
    !(value >= parameters.get(id)!.min - 1e-6 && value <= parameters.get(id)!.max + 1e-6)
  // Every parameter that a frame does not write stays at rest, so the rest is looked at once.
  const wrong = cores.flatMap(({ name, parameters }) => [...parameters]
    .filter(([id, parameter]) => outside(parameters, id, parameter.rest))
    .map(([id]) => `${name} ${id} at rest`))

  return {
    /** What was out of range so far. */
    wrong,
    /** Writes one frame on every direction, each from rest. */
    write(frame: Readonly<ChannelValues>, note: string): void {
      for (const { name, parameters, core, values, writes } of cores) {
        writePerformance(core, frame, false)
        for (const id of writes) {
          const value = values.get(id)!
          if (outside(parameters, id, value))
            wrong.push(`${note} ${name} ${id} = ${value}`)
        }
        for (const id of writes)
          values.set(id, parameters.get(id)!.rest)
        writes.length = 0
      }
    },
  }
}

/** The times that a walk over one action looks at: 30 in a second, and every point of its tracks. */
function walkTimes(name: ActionName): number[] {
  const times = new Set<number>()
  for (let at = 0; at <= ACTION_MS[name]; at += 1000 / 30)
    times.add(at)
  const { tracks, front } = ACTIONS[name]
  for (const track of [...Object.values(tracks), ...Object.values(front?.tracks ?? {})]) {
    for (const [t] of track)
      times.add(t * ACTION_MS[name])
  }
  return [...times].sort((a, b) => a - b)
}

/** Steps a performer at 60 frames a second from `from` to `to` and returns the last frame. */
function run(performer: ReturnType<typeof createPerformer>, from: number, to: number) {
  let frame = performer.step(from)
  for (let at = from + 16; at <= to; at += 16)
    frame = performer.step(at)
  return frame
}

function size(values: ChannelValues): number {
  return Object.values(values).reduce((sum, value) => sum + Math.abs(value), 0)
}

const HEAD_AND_BODY: readonly Channel[] = ['headX', 'headY', 'headZ', 'bodyX', 'bodyY', 'bodyZ', 'lean']

describe('the parameters of the channels', () => {
  it('are all in the front model, which has the face', () => {
    for (const ids of Object.values(CHANNEL_PARAMETERS)) {
      for (const id of ids)
        expect(front.has(id), id).toBe(true)
    }
  })
})

describe('the faces', () => {
  it('are at least 26: the six of the art and twenty more', () => {
    expect(FACE_NAMES.length).toBeGreaterThanOrEqual(26)
    expect(Object.keys(FACES).sort()).toEqual([...FACE_NAMES].sort())
    expect(new Set(Object.values(FACES).map(face => face.label)).size).toBe(FACE_NAMES.length)
  })

  it.each(FACE_NAMES)('%s: known channels, values in range, and it moves the head or the body', (name) => {
    for (const [channel, value] of Object.entries(FACES[name].channels)) {
      expect(Object.keys(CHANNEL_PARAMETERS), channel).toContain(channel)
      expect(Math.abs(value), channel).toBeLessThanOrEqual(1)
    }
    expect(HEAD_AND_BODY.some(channel => Math.abs(FACES[name].channels[channel] ?? 0) >= 0.1)).toBe(true)
  })

  it('differ enough from each other to be told apart', () => {
    for (const [index, first] of FACE_NAMES.entries()) {
      for (const second of FACE_NAMES.slice(index + 1)) {
        const a = FACES[first].channels
        const b = FACES[second].channels
        const channels = new Set([...Object.keys(a), ...Object.keys(b)] as Channel[])
        const distance = [...channels].reduce((sum, channel) => sum + Math.abs((a[channel] ?? 0) - (b[channel] ?? 0)), 0)
        expect(distance, `${first} ${second}`).toBeGreaterThan(1.2)
      }
    }
  })

  it.each(FACE_NAMES)('%s: fades in, stays in range on every direction, and leaves nothing behind', (name) => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace(name, 0, { holdMs: 1000 })
    const early = performer.step(16).values
    const full = run(performer, 32, 900).values
    expect(size(early)).toBeGreaterThan(0)
    expect(size(early)).toBeLessThan(size(full) / 2)
    for (const direction of DIRECTIONS) {
      const { core, values, writes } = fakeCore(direction.parameters)
      writePerformance(core, full, false)
      expect(writes.length, direction.name).toBeGreaterThan(0)
      expectInRange(direction.parameters, values, `${name} ${direction.name}`)
    }
    const after = run(performer, 916, 3000)
    expect(size(after.values)).toBe(0)
    expect(after.busy).toBe('none')
  })

  it.each([
    ['smile', 'smile'],
    ['sad', 'sad'],
    ['angry', 'angry'],
    ['surprised', 'surprised'],
    ['shy', 'shy'],
    ['sleepy', 'sleepy'],
  ] as const)('%s keeps the direction of every value of the expression file of the art', (name: FaceName, file: string) => {
    const expression = JSON.parse(readFileSync(join(models, 'standing/00_front', `natsume_front.${file}.exp3.json`), 'utf8')) as {
      Parameters: Array<{ Id: string, Value: number, Blend: string }>
    }
    const { core, values } = fakeCore(front)
    writePerformance(core, FACES[name].channels, false)
    for (const { Id, Value, Blend } of expression.Parameters) {
      const rest = front.get(Id)!.rest
      const wanted = Blend === 'Multiply' ? Value - 1 : Blend === 'Add' ? Value : Value - rest
      // An opening of 1 is the default of an eye. The table opens it a little wider.
      if (wanted !== 0)
        expect(Math.sign(values.get(Id)! - rest), `${name} ${Id}`).toBe(Math.sign(wanted))
    }
  })

  it('changes from one face to another without a jump', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    let previous: ChannelValues = {}
    const faces: Array<FaceName | undefined> = ['smile', 'angry', 'relieved', 'startled', 'smile', undefined]
    let now = 0
    for (const face of faces) {
      performer.setFace(face, now)
      for (let frame = 0; frame < 12; frame += 1) {
        now += 16
        const { values } = performer.step(now)
        for (const channel of new Set([...Object.keys(values), ...Object.keys(previous)] as Channel[]))
          expect(Math.abs((values[channel] ?? 0) - (previous[channel] ?? 0)), `${face} ${channel}`).toBeLessThan(0.3)
        previous = { ...values }
      }
    }
  })

  it('has a strength', () => {
    const measure = (intensity: number) => {
      const performer = createPerformer(FIXED)
      performer.step(0)
      performer.setFace('angry', 0, { intensity })
      return size(run(performer, 16, 900).values)
    }
    expect(measure(0.5)).toBeCloseTo(measure(1) / 2, 2)
  })

  it('leaves the mouth to the speech while she speaks', () => {
    for (const name of FACE_NAMES) {
      const { core, writes } = fakeCore(front)
      writePerformance(core, FACES[name].channels, true)
      for (const channel of SPEECH_CHANNELS) {
        for (const id of CHANNEL_PARAMETERS[channel])
          expect(writes, `${name} ${id}`).not.toContain(id)
      }
    }
  })
})

describe('a direction that lacks a parameter', () => {
  it('does something near: every face writes on every direction', () => {
    for (const direction of DIRECTIONS) {
      for (const name of FACE_NAMES) {
        const { core } = fakeCore(direction.parameters)
        expect(size(resolveChannels(core, FACES[name].channels, false)), `${direction.name} ${name}`).toBeGreaterThan(0.1)
      }
    }
  })

  it('closes the eyes a little for a smiling eye that it does not have, and tips the head for a blush on the back', () => {
    const side = fakeCore(DIRECTIONS[1]!.parameters)
    expect(resolveChannels(side.core, { eyeSmile: 1 }, false)).toEqual({ eyeOpenL: -0.35, eyeOpenR: -0.35 })
    const back = fakeCore(DIRECTIONS[3]!.parameters)
    expect(resolveChannels(back.core, { cheek: 1 }, false)).toEqual({ headY: -0.12 })
  })
})

describe('the actions', () => {
  const moving = ACTION_NAMES.filter(name => !BLINK_ACTIONS.includes(name))

  it('are at least 20, besides the blinks', () => {
    expect(moving.length).toBeGreaterThanOrEqual(20)
    expect(Object.keys(ACTIONS).sort()).toEqual([...ACTION_NAMES].sort())
  })

  it.each(ACTION_NAMES)('%s: starts and ends where she was, and stays in range on every direction', (name: ActionName) => {
    for (const [channel, track] of Object.entries(ACTIONS[name].tracks)) {
      expect(Object.keys(CHANNEL_PARAMETERS), channel).toContain(channel)
      expect(track[0], channel).toEqual([0, 0])
      expect(track.at(-1), channel).toEqual([1, 0])
      const times = track.map(point => point[0])
      expect(times, channel).toEqual([...times].sort((a, b) => a - b))
      for (const [, value] of track)
        expect(Math.abs(value), channel).toBeLessThanOrEqual(1)
    }
    expect(size(sampleAction(name, 0))).toBe(0)
    expect(size(sampleAction(name, ACTION_MS[name]))).toBe(0)
    expect(sampleBody(name, 0).shift ?? 0).toBe(0)
    expect(sampleBody(name, ACTION_MS[name]).shift ?? 0).toBe(0)
    let moved = 0
    const range = rangeCheck()
    for (const at of walkTimes(name)) {
      const values = sampleAction(name, at)
      moved = Math.max(moved, size(values), Math.abs(sampleBody(name, at).shift ?? 0) / 6.5)
      range.write(values, `${name} at ${Math.round(at)}`)
    }
    expect(range.wrong).toEqual([])
    expect(moved).toBeGreaterThan(0.3)
  })

  it('moves on every direction, apart from the blinks on the back', () => {
    for (const direction of DIRECTIONS) {
      // A cute pose is a face only, and its art has the front: elsewhere its older action plays.
      for (const name of moving.filter(item => !isCute(item))) {
        const { core, writes } = fakeCore(direction.parameters)
        for (let at = 0; at <= ACTION_MS[name]; at += 100)
          writePerformance(core, sampleAction(name, at), false)
        if (name === 'sway') {
          // The figure moves on every view, including art with no roll parameter.
          const shifts = walkTimes(name).map(at => sampleBody(name, at).shift ?? 0)
          expect(Math.max(...shifts)).toBeGreaterThan(2)
          expect(Math.min(...shifts)).toBeLessThan(-2)
          expect(writes).toHaveLength(0)
        }
        else {
          expect(writes.length, `${direction.name} ${name}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('is stopped by another one without a jump, and ends at rest', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('deepCrouch', 0)
    let previous = run(performer, 16, 400).values
    performer.play('stretch', 416)
    for (let at = 416; at <= 4000; at += 16) {
      const { values } = performer.step(at)
      for (const channel of new Set([...Object.keys(values), ...Object.keys(previous)] as Channel[]))
        expect(Math.abs((values[channel] ?? 0) - (previous[channel] ?? 0)), channel).toBeLessThan(0.3)
      previous = { ...values }
    }
    expect(size(previous)).toBe(0)
  })

  it('blinks beside another action and does not stop it', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('nod', 0)
    performer.play('blink', 100)
    const { values } = run(performer, 16, 210)
    expect(values.headY).toBeLessThan(-0.3)
    expect(values.eyeOpenL).toBeLessThan(-0.5)
  })

  it('turns to a side direction for a while and comes back', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('turnLeft', 0)
    expect(run(performer, 16, 1000).yaw).toBe(-45)
    expect(run(performer, 1016, 2600).yaw).toBeUndefined()
  })

  it('keeps an idle action at the idle frame rate', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('sway', 0, true)
    expect(performer.step(100).busy).toBe('idle')
    performer.play('nod', 200)
    expect(performer.step(216).busy).toBe('full')
  })

  it('does not count a blink of the idle time as motion, and still draws it (PRO-1275)', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('blink', 0, true)
    const shut = performer.step(100)
    expect(shut.busy).toBe('none')
    expect(Object.keys(shut.values).length).toBeGreaterThan(0)
    performer.play('blink', 1000)
    expect(performer.step(1100).busy).toBe('full')
  })

  it('moves less, and does not turn, with reduced motion', () => {
    const measure = (reducedMotion: boolean) => {
      const performer = createPerformer({ ...FIXED, reducedMotion })
      performer.step(0)
      performer.play('turnLeft', 0)
      return run(performer, 16, 1000)
    }
    expect(measure(true).yaw).toBeUndefined()
    expect(size(measure(true).values)).toBeLessThan(size(measure(false).values) / 2)
  })

  it('looks to a side and back', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.look(1, 0, 0, 1000)
    expect(run(performer, 16, 800).values.gazeX).toBeGreaterThan(0.8)
    expect(size(run(performer, 816, 3000).values)).toBe(0)
  })

  it('starts a look of her own with the eyes, then the head, then the body, and brings the eyes back first', () => {
    // Reduced motion has no drift, so only the tracks move.
    const performer = createPerformer({ ...FIXED, reducedMotion: true })
    performer.step(0)
    performer.play('deepBreath', 0, true)
    const frames: Array<{ at: number, values: ChannelValues }> = []
    for (let at = 4; at <= 2724; at += 4)
      frames.push({ at, values: performer.step(at).values })
    const startOf = (channel: Channel) => frames.find(frame => Math.abs(frame.values[channel] ?? 0) > 0)!.at
    expect(startOf('gazeY')).toBeLessThanOrEqual(40)
    expect(startOf('headY')).toBeGreaterThanOrEqual(120)
    expect(startOf('headY')).toBeLessThanOrEqual(150)
    expect(startOf('lean')).toBeGreaterThanOrEqual(280)
    expect(startOf('lean')).toBeLessThanOrEqual(310)
    const last = frames.at(-1)!.values
    expect(Math.abs(last.gazeY ?? 0)).toBeLessThan(1e-9)
    expect(Math.abs(last.headY ?? 0)).toBeGreaterThan(0.005)
  })

  it('turns the head after the eyes to where she looks, and back after them', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.look(1, 0, 0, 1000)
    const early = run(performer, 4, 100).values
    expect(early.gazeX).toBeGreaterThan(0.2)
    expect(early.headX ?? 0).toBe(0)
    const held = run(performer, 104, 996).values
    expect(held.headX).toBeGreaterThan(0.15)
    const leaving = run(performer, 1000, 1100).values
    expect(leaving.gazeX!).toBeLessThan(held.gazeX! * 0.7)
    expect(leaving.headX!).toBeGreaterThanOrEqual(held.headX!)
  })

  it('keeps the head still for a look with the eyes only', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.look(1, 0, 0, 1000, true)
    for (let at = 16; at <= 1600; at += 16)
      expect(performer.step(at).values.headX ?? 0).toBe(0)
    performer.look(1, 0, 1600, 1000, true)
    expect(run(performer, 1616, 2400).values.gazeX).toBeGreaterThan(0.8)
  })

  it('counts a look as motion only while the eyes go: a held one is rest (PRO-1256)', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.look(0.6, 0.2, 0, 700)
    expect(performer.step(16).busy).toBe('idle')
    // The pointer rests, and the look is renewed again and again.
    let held = performer.step(32)
    for (let at = 48; at <= 4000; at += 16) {
      if (at % 512 === 0)
        performer.look(0.6, 0.2, at, 700)
      held = performer.step(at)
    }
    expect(held.busy).toBe('none')
    expect(held.values.gazeX).toBeGreaterThan(0.4)
    performer.look(-0.6, 0.2, 4016, 700)
    expect(performer.step(4032).busy).toBe('idle')
  })

  it('shakes a little as a surprise comes, and not by herself (PRO-1256)', () => {
    const shaken = (options: { idle?: boolean, reducedMotion?: boolean }) => {
      const performer = createPerformer({ ...FIXED, reducedMotion: options.reducedMotion })
      performer.step(0)
      performer.setFace('startled', 0, { idle: options.idle })
      let most = 0
      for (let at = 16; at <= 200; at += 16)
        most = Math.max(most, Math.abs(performer.step(at).body.x ?? 0))
      expect(run(performer, 232, 600).body.x ?? 0).toBe(0)
      return most
    }
    expect(shaken({})).toBeGreaterThan(1.5)
    expect(shaken({ idle: true })).toBe(0)
    expect(shaken({ reducedMotion: true })).toBe(0)
  })

  it('moves the head and the body a little while she speaks, and stops with stop()', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setSpeaking(true)
    const speaking = run(performer, 16, 1000).values
    expect(size(speaking)).toBeGreaterThan(0.02)
    expect(size(speaking)).toBeLessThan(0.3)
    performer.setSpeaking(false)
    performer.setFace('bliss', 1000)
    performer.play('stretch', 1000)
    run(performer, 1016, 1800)
    performer.stop(1800)
    expect(size(run(performer, 1816, 4000).values)).toBe(0)
  })
})

describe('the offsets of the whole character', () => {
  const still = (body: object) => Object.values(body).every(value => value === 0)

  it('come with an action and are gone after it, and a face alone has none', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('smile', 0)
    expect(run(performer, 16, 300).body).toEqual({})
    performer.play('deepCrouch', 316)
    // The lowest point is only a moment, so it is looked at there.
    expect(run(performer, 332, 660).body.dip).toBeGreaterThan(0.07)
    expect(run(performer, 616, 3000).body).toEqual({})
  })

  it('go back smoothly when the performance stops', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('deepCrouch', 0)
    let previous = run(performer, 16, 400).body.dip!
    expect(previous).toBeGreaterThan(0.05)
    performer.stop(416)
    for (let at = 416; at <= 1600; at += 16) {
      const now = performer.step(at).body.dip ?? 0
      expect(Math.abs(now - previous)).toBeLessThan(0.03)
      previous = now
    }
    expect(previous).toBe(0)
  })

  it('go at once when she is picked up, while the face and the head go on', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('nod', 0)
    performer.play('deepCrouch', 100)
    expect(still(run(performer, 16, 400).body)).toBe(false)
    performer.setStance('carry')
    const next = performer.step(416)
    expect(still(next.body)).toBe(true)
    expect(next.values.headY).toBeLessThan(-0.3)
    // An action that starts while she is carried moves her again.
    performer.play('dizzySway', 432)
    expect(still(run(performer, 448, 900).body)).toBe(false)
  })

  it('keep the dip of a landing that comes with the change back to standing', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setStance('carry')
    performer.play('crouch', 0)
    performer.setStance('standing')
    expect(run(performer, 16, 240).body.dip).toBeGreaterThan(0.045)
  })

  it('go three tenths of the way with reduced motion', () => {
    const depth = (reducedMotion: boolean) => {
      const performer = createPerformer({ ...FIXED, reducedMotion })
      performer.step(0)
      performer.play('crouch', 0)
      return run(performer, 16, 176).body.dip!
    }
    expect(depth(true)).toBeCloseTo(depth(false) * 0.3)
  })
})

describe('a turn in a pose that has the front only', () => {
  it.each([['turnLeft', -1], ['turnRight', 1]] as const)('%s turns the head and the body all the way and slides to the side', (name, side) => {
    for (const stance of ['sit', 'carry'] as const) {
      const performer = createPerformer(FIXED)
      performer.step(0)
      performer.setStance(stance)
      performer.play(name, 0)
      const frame = run(performer, 16, 1200)
      expect(frame.yaw).toBeUndefined()
      expect(frame.values.headX! * side).toBeGreaterThan(0.9)
      expect(frame.values.bodyX! * side).toBeGreaterThan(0.9)
      expect(frame.body.x! * side).toBeGreaterThan(7)
      expect(frame.body.bend! * side).toBeGreaterThan(5)
    }
  })
})

describe('a blink when a face appears', () => {
  const closed = (performer: ReturnType<typeof createPerformer>, at: number) => (performer.step(at).values.eyeOpenL ?? 0) < -0.5

  it('does not come in the first 0.8 seconds, and comes after them', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('surprised', 0)
    performer.play('blink', 300)
    expect(closed(performer, 410)).toBe(false)
    performer.play('blink', 900)
    expect(closed(performer, 1010)).toBe(true)
  })

  it('ends when the face appears in the middle of it', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('blinkSlow', 0)
    expect(closed(performer, 350)).toBe(true)
    performer.setFace('surprised', 350)
    expect(closed(performer, 800)).toBe(false)
  })

  it('is not held back by a face that only stays longer', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    expect(performer.setFace('surprised', 0, { holdMs: 2500 })).toBe(true)
    run(performer, 16, 1000)
    expect(performer.setFace('surprised', 1000, { holdMs: 2500 })).toBe(false)
    performer.play('blink', 1100)
    expect(closed(performer, 1210)).toBe(true)
    run(performer, 1216, 5000)
    expect(performer.setFace('surprised', 5000)).toBe(true)
  })

  it('opens an eye that the idle motion closes', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.setFace('surprised', 0)
    const early = performer.step(16)
    expect(early.eyesHeld).toBe(true)
    const { core, values } = fakeCore(front)
    values.set('ParamEyeLOpen', 0)
    writePerformance(core, early.values, false, early.eyesHeld)
    expect(values.get('ParamEyeLOpen')).toBeGreaterThanOrEqual(front.get('ParamEyeLOpen')!.rest)

    const late = run(performer, 32, 900)
    expect(late.eyesHeld).toBe(false)
    const after = fakeCore(front)
    after.values.set('ParamEyeLOpen', 0)
    writePerformance(after.core, late.values, false, late.eyesHeld)
    expect(after.values.get('ParamEyeLOpen')).toBe(0)
  })
})

/** The frames of one play, one every 4 ms, until well after its end. */
function record(name: ActionName, random: () => number, from = createPerformer({ random })) {
  from.step(0)
  from.play(name, 0)
  const frames = []
  for (let at = 4; at <= ACTION_MS[name] * 1.2 + 800; at += 4)
    frames.push({ at, ...from.step(at) })
  return frames
}

describe('the limits of the upper body (PRO-1345)', () => {
  it.each(ACTION_NAMES)('%s: turns and dips within them, at the smallest and the largest play', (name) => {
    for (const random of [() => 0, () => 0.999]) {
      for (const { body } of record(name, random)) {
        expect(Math.abs(body.bend ?? 0)).toBeLessThanOrEqual(MAX_BEND)
        expect(body.dip ?? 0).toBeLessThanOrEqual(MAX_DIP)
        expect(body.dip ?? 0).toBeGreaterThanOrEqual(-MAX_RISE)
      }
    }
  })

  it('does not jump when a gentle action stops a deep one', () => {
    const performer = createPerformer(FIXED)
    performer.step(0)
    performer.play('deepCrouch', 0)
    let previous = run(performer, 16, 320).body.dip!
    expect(previous).toBeGreaterThan(0.06)
    performer.play('nod', 336)
    for (let at = 336; at <= 900; at += 16) {
      const now = performer.step(at).body.dip ?? 0
      expect(Math.abs(now - previous)).toBeLessThan(0.03)
      previous = now
    }
  })
})

describe('the order and the springs (PRO-1235)', () => {
  /** When a channel first reaches half of what it has at `settled`. */
  function halfway(frames: ReturnType<typeof record>, channel: Channel, settled: number): number {
    const full = frames.find(frame => frame.at >= settled)!.values[channel]!
    return frames.find(frame => (frame.values[channel] ?? 0) / full >= 0.5)!.at
  }

  it('moves the head first, the body 60 to 90 ms later, and the arms after that', () => {
    // An action whose head and body go at the same times by their tracks.
    const peek = record('peek', () => 0.5)
    const lag = halfway(peek, 'bodyZ', 1200) - halfway(peek, 'headZ', 1200)
    expect(lag).toBeGreaterThanOrEqual(50)
    expect(lag).toBeLessThanOrEqual(100)
    const stretch = record('stretch', () => 0.5)
    expect(halfway(stretch, 'armL', 1800) - halfway(stretch, 'lean', 1800)).toBeGreaterThan(30)
  })

  it('goes a little past the place where it stops, and settles on it', () => {
    // The body, which has no drift that would hide it.
    const frames = record('tiltRight', () => 0.5)
    const coming = frames.filter(frame => frame.at >= 300 && frame.at <= 700).map(frame => frame.values.bodyZ ?? 0)
    const settled = frames.find(frame => frame.at >= 1000)!.values.bodyZ!
    expect(Math.max(...coming) - settled).toBeGreaterThan(0.015)
  })

  it('is not frozen while an action holds: the head drifts and the eyes move', () => {
    const held = record('lookUp', () => 0.5).filter(frame => frame.at >= 600 && frame.at <= 1100)
    for (const channel of ['headX', 'headZ'] as const) {
      const values = held.map(frame => frame.values[channel] ?? 0)
      expect(Math.max(...values) - Math.min(...values), channel).toBeGreaterThan(0.02)
    }
    expect(new Set(held.map(frame => (frame.values.gazeX ?? 0).toFixed(2))).size).toBeGreaterThan(1)
  })

  it('writes the arms after the physics, which would overwrite them', () => {
    const values: ChannelValues = { armL: 0.8, armR: -0.8, headX: 0.5 }
    const early = fakeCore(front)
    writePerformance(early.core, values, false, false, 'early')
    expect(early.writes).toContain('ParamAngleX')
    expect(early.writes).not.toContain('ParamArmLSwing')
    const late = fakeCore(front)
    writePerformance(late.core, values, false, false, 'late')
    expect(late.writes).toEqual(['ParamArmLSwing', 'ParamArmRSwing'])
  })
})

describe('no two plays alike (PRO-1235)', () => {
  const peak = (frames: ReturnType<typeof record>) => Math.max(...frames.map(frame => Math.abs(frame.values.bodyZ ?? 0)))
  const end = (frames: ReturnType<typeof record>) => [...frames].reverse().find(frame => (frame.values.bodyZ ?? 0) !== 0)!.at

  it('differs in size and in speed by about a tenth', () => {
    const small = record('tiltRight', () => 0)
    const usual = record('tiltRight', () => 0.5)
    const large = record('tiltRight', () => 0.999)
    expect(peak(small) / peak(usual)).toBeGreaterThan(0.85)
    expect(peak(small) / peak(usual)).toBeLessThan(0.95)
    expect(peak(large) / peak(usual)).toBeGreaterThan(1.05)
    expect(peak(large) / peak(usual)).toBeLessThan(1.15)
    expect(end(small)).toBeGreaterThan(end(usual))
    expect(end(large)).toBeLessThan(end(usual))
  })

  it('changes left and right of an action that may be, and of no other', () => {
    const first = (name: ActionName, random: () => number) => record(name, random).find(frame => Math.abs(frame.values.headX ?? 0) > 0.3)!.values.headX!
    expect(Math.sign(first('shake', () => 0.2))).toBe(-Math.sign(first('shake', () => 0.8)))
    expect(Math.sign(first('turnLeft', () => 0.2))).toBe(-1)
    expect(Math.sign(first('turnLeft', () => 0.8))).toBe(-1)
    for (const name of ['tiltLeft', 'tiltRight', 'glanceLeft', 'glanceRight', 'turnLeft', 'turnRight'] as const)
      expect(ACTIONS[name].mirror, name).toBeUndefined()
  })
})

it('keeps her waist still for the idle hands-on-hips pose after a throw', () => {
  const performer = createPerformer(FIXED)
  performer.play('hips', 0, true)
  for (let at = 0; at < 2000; at += 32) {
    const { values, body } = performer.step(at)
    expect([body.sway ?? 0, body.bend ?? 0, values.bodyZ ?? 0]).toEqual([0, 0, 0])
  }
})

it.each([-1, 1])('holds her weight and follows the glance on side %i instead of the default pout gaze', (side) => {
  const performer = createPerformer(FIXED)
  performer.setFace('puffed', 0, { idle: true, holdMs: 3000 })
  performer.look(-side, 0, 0, 1500, true)
  expect(performer.holdsWeight(500)).toBe(true)
  for (let at = 0; at < 1500; at += 32)
    performer.step(at)
  expect(performer.step(1499).values.gazeX! * side).toBeCloseTo(-0.9, 1)
  performer.look(side, 0, 1500, 1500, true)
  for (let at = 1500; at < 2900; at += 32)
    performer.step(at)
  expect(performer.step(2900).values.gazeX! * side).toBeCloseTo(0.9, 1)
  expect(performer.holdsWeight(3100)).toBe(false)
})

describe('a play of the preview of the settings (PRO-1633)', () => {
  /** When each cue of a sneeze comes, with what it says. */
  function cues(as?: { rate?: 0.5, preview?: boolean }) {
    const performer = createPerformer(FIXED)
    performer.play('sneeze', 0, false, true, false, as)
    const list: Array<{ at: number, say?: string, mark?: string }> = []
    for (let now = 16; now <= ACTION_MS.sneeze * 2; now += 16) {
      for (const cue of performer.step(now).cues ?? [])
        list.push({ at: now, say: cue.say, mark: cue.mark })
    }
    return list
  }

  it('says no word, and keeps its marks', () => {
    expect(cues().some(cue => cue.say !== undefined)).toBe(true)
    const shown = cues({ preview: true })
    expect(shown.filter(cue => cue.say !== undefined)).toEqual([])
    expect(shown.filter(cue => cue.mark !== undefined)).toEqual(cues().filter(cue => cue.mark !== undefined).map(cue => ({ ...cue, say: undefined })))
  })

  it('goes at the rate that was asked for', () => {
    const normal = cues()
    const slow = cues({ rate: 0.5 })
    expect(slow).toHaveLength(normal.length)
    for (const [index, cue] of slow.entries())
      expect(Math.abs(cue.at - normal[index]!.at * 2)).toBeLessThanOrEqual(32)
  })
})
