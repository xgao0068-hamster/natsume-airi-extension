import type { ActionName } from '../../shared/performances'
import type { ActionCue, Channel } from './performance-data'

import { describe, expect, it } from 'vitest'

import { TRIGGERS } from '../../main/triggers'
import { DAILY_SCENES, WAKE_SCENE } from '../../main/life/scenes'
import { pickScene } from '../../main/life/selector'
import { ACTION_MS } from '../../shared/performances'
import { deformSpecOf, createDeform, figureTransform, keepInWindow, pivotOf, transformedBounds } from './figure-motion'
import { ACTIONS, CHANNEL_GROUPS } from './performance-data'
import { createPerformer, sampleAction, sampleBody } from './performer'

/** The actions of PRO-1247, one for each line of the card. */
const ACTS: readonly ActionName[] = ['hop', 'hopTwice', 'spin', 'stepDance', 'fidget', 'huffStomp', 'sneeze', 'hiccup', 'popUp', 'halfHide', 'nodOff', 'starryEyes', 'puffChest', 'squirm', 'jumpBack']

/** The face of an action at one moment: the channels that do not move the head or the body. */
function faceAt(name: ActionName, at: number): Partial<Record<Channel, number>> {
  return Object.fromEntries(Object.entries(sampleAction(name, at)).filter(([channel]) => !CHANNEL_GROUPS[channel as Channel]))
}

function apart(a: Partial<Record<Channel, number>>, b: Partial<Record<Channel, number>>): number {
  const channels = new Set([...Object.keys(a), ...Object.keys(b)] as Channel[])
  return [...channels].reduce((sum, channel) => sum + Math.abs((a[channel] ?? 0) - (b[channel] ?? 0)), 0)
}

/** Plays one action to its end through the performer, with its springs. */
function play(name: ActionName, random: number, idle = false) {
  const performer = createPerformer({ random: () => random })
  performer.step(0)
  performer.play(name, 0, idle)
  const frames = []
  for (let at = 16; at <= ACTION_MS[name] * 1.2; at += 16)
    frames.push(performer.step(at))
  return frames
}

describe('the cute actions (PRO-1247)', () => {
  it.each(ACTS)('%s: shows at least two faces of its own, one after the other', (name) => {
    const seen: Array<Partial<Record<Channel, number>>> = []
    for (let at = 120; at < ACTION_MS[name] - 260; at += 40) {
      const now = faceAt(name, at)
      if (apart(now, {}) > 0.5 && seen.every(face => apart(face, now) > 1))
        seen.push(now)
    }
    expect(seen.length).toBeGreaterThanOrEqual(2)
  })

  it.each(ACTS)('%s: goes to both sides of its rest, as a wind-up and a bounce do', (name) => {
    const tracks = [...Object.values(ACTIONS[name].body ?? {}), ACTIONS[name].tracks.headY ?? [], ACTIONS[name].tracks.headZ ?? []]
    expect(tracks.some(track => track.some(([, value]) => value > 0) && track.some(([, value]) => value < 0))).toBe(true)
  })

  it.each(ACTS)('%s: plays in full also in a scene of her own', (name) => {
    expect(play(name, 0.5, true)[10]!.busy).toBe('full')
  })

  it.each(ACTS)('%s: never has her head cut at the top, at the largest and the smallest play', (name) => {
    // Her body takes 0.82 of the height of the window, at two sizes of it.
    for (const window of [{ width: 216, height: 312 }, { width: 360, height: 520 }]) {
      const height = window.height * 0.82
      const body = { x: window.width * 0.2, y: window.height - 2 - height, width: window.width * 0.6, height }
      const pivot = pivotOf('feet', body, undefined)
      const spec = deformSpecOf('feet', body, undefined)
      for (const random of [0, 0.999]) {
        for (const frame of play(name, random)) {
          const transform = keepInWindow(figureTransform(frame.body, window.height, 'feet', body.width, body.height), pivot, body, window, { spec })
          const bounds = transformedBounds(transform, pivot, body, createDeform(spec, transform.bend, transform.dip))
          expect(bounds.y).toBeGreaterThanOrEqual(-0.5)
        }
      }
    }
  })

  it.each(['hop', 'hopTwice', 'jumpBack', 'huffStomp', 'nodOff', 'sneeze'] as const)('%s: cushions the impact with a short knee dip (PRO-1493)', (name) => {
    for (const random of [0, 0.999]) {
      const depth = Math.max(...play(name, random).map(frame => frame.body.dip ?? 0))
      expect(depth).toBeGreaterThan(0.025)
      expect(depth).toBeLessThan(0.046)
    }
  })

  it('leaves the ground in a hop, by a share of her height', () => {
    const rise = (height: number) => Math.min(...play('hop', 0.5).map(frame => figureTransform(frame.body, height / 0.82, 'feet', 100, height).y))
    expect(rise(256)).toBeLessThan(-12)
    expect(rise(512) / rise(256)).toBeCloseTo(2, 5)
  })

  it('goes down behind the edge and comes up again, and keeps a little of her to take hold of', () => {
    const sinks = play('popUp', 0.999).map(frame => frame.body.sink ?? 0)
    expect(Math.max(...sinks)).toBeGreaterThan(0.6)
    for (let at = 0; at <= ACTION_MS.popUp; at += 16)
      expect(sampleBody('popUp', at).sink ?? 0).toBeLessThanOrEqual(0.9)
    expect(sinks.at(-1)).toBe(0)
  })

  it('does not lift or sink a body that sits or is carried', () => {
    for (const support of ['seat', 'grip', 'air'] as const)
      expect(figureTransform({ lift: 0.1, sink: 0.5 }, 312, support, 100, 256).y).toBe(0)
  })

  it('turns through all six directions in a spin', () => {
    const yaws = play('spin', 0.5).map(frame => frame.yaw ?? 0).filter((yaw, index, all) => yaw !== all[index - 1])
    expect(yaws).toEqual([0, 45, 90, 180, -90, -45, 0])
  })

  it('gives each cue one time, and none after she is picked up', () => {
    const cues: ActionCue[] = play('sneeze', 0.5).flatMap(frame => frame.cues ?? [])
    expect(cues).toEqual(ACTIONS.sneeze.cues!.map(([, cue]) => cue))
    const performer = createPerformer({ random: () => 0.5 })
    performer.step(0)
    performer.play('sneeze', 0)
    performer.step(16)
    performer.setStance('carry')
    for (let at = 32; at <= 4000; at += 16)
      expect(performer.step(at).cues).toBeUndefined()
  })

  it('are all used by a trigger or a scene', () => {
    const used = new Set([
      ...Object.values(TRIGGERS).flatMap(trigger => trigger.candidates.map(candidate => candidate.action)),
      ...[...DAILY_SCENES, WAKE_SCENE].flatMap(scene => scene.steps.map(step => step.action)),
    ])
    for (const name of ACTS)
      expect(used, name).toContain(name)
  })

  it('keeps the sneeze, the hiccups, the spin, and the hiding to the scenes, which limit them', () => {
    const triggered = Object.values(TRIGGERS).flatMap(trigger => trigger.candidates.map(candidate => candidate.action))
    for (const name of ['sneeze', 'hiccup', 'spin', 'popUp'] as const) {
      expect(triggered).not.toContain(name)
      const scene = DAILY_SCENES.find(item => item.steps.some(step => step.action === name))!
      expect(scene.cooldownMs).toBeGreaterThanOrEqual(60 * 60_000)
    }
    for (const name of ['sneeze', 'hiccups']) {
      const scene = DAILY_SCENES.find(item => item.name === name)!
      const context = { now: 0, hour: 10, energy: 80, ignoredMs: 0, sitting: false, recent: [], lastRun: new Map<string, number>(), random: () => 0 }
      expect(scene.perDay).toBe(2)
      expect(pickScene([scene], { ...context, today: new Map([[name, 1]]) })?.name).toBe(name)
      expect(pickScene([scene], { ...context, today: new Map([[name, 2]]) })).toBeUndefined()
    }
  })
})
