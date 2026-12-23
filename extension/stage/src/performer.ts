/**
 * Plays the faces and actions of `performance-data.ts` over a model: the fades, the change from one to
 * another without a jump, the gaze, the small movement while she speaks, and what a direction that
 * lacks a parameter does instead. It does not touch Live2D, so a test can run it. The scene asks for
 * one frame and writes it with `writePerformance`.
 *
 * The write must happen before the physics of the model and after the library saved the parameters:
 * then the hair and the skirt follow the head and the body, and nothing adds up from frame to frame.
 */

import type { ActionName, FaceName } from '../../shared/performances'
import type { Channel, ChannelValues, Track } from './performance-data'

import { BLINK_ACTIONS, FACE_HOLD_DEFAULT_MS } from '../../shared/performances'
import { ACTIONS, CHANNEL_PARAMETERS, FACES, FALLBACKS, MOTION_CHANNELS, SCALED_CHANNELS, SPEECH_CHANNELS } from './performance-data'

/** The time constant of the fade of a face. It is 95 % in three times this. */
const FACE_TAU_MS = 130
/** The time constant of what is left of an action that another one stopped. */
const RESIDUAL_TAU_MS = 130
const GAZE_TAU_MS = 160
/** With reduced motion, the head, the body, and the gaze move this much of the way. */
const REDUCED_MOTION_SCALE = 0.35
/** Below this, a value is no offset. A model at rest gets no write at all. */
const MIN_OFFSET = 0.002

function clamp(value: number, low = -1, high = 1): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

/** The value of a track at `t` from 0 to 1, with a smooth start and end of each step. */
export function sampleTrack(track: Track, t: number): number {
  const first = track[0]
  if (!first || t <= first[0])
    return first?.[1] ?? 0
  for (let index = 1; index < track.length; index += 1) {
    const [to, value] = track[index]!
    if (t <= to) {
      const [from, before] = track[index - 1]!
      const u = to > from ? (t - from) / (to - from) : 1
      return before + (value - before) * u * u * (3 - 2 * u)
    }
  }
  return track.at(-1)![1]
}

function addInto(target: ChannelValues, source: ChannelValues, weight = 1): void {
  for (const [channel, value] of Object.entries(source) as Array<[Channel, number]>)
    target[channel] = (target[channel] ?? 0) + value * weight
}

/** The values of an action at `elapsedMs` after its start. */
export function sampleAction(name: ActionName, elapsedMs: number): ChannelValues {
  const definition = ACTIONS[name]
  const t = clamp(elapsedMs / definition.durationMs, 0, 1)
  const values: ChannelValues = {}
  for (const [channel, track] of Object.entries(definition.tracks) as Array<[Channel, Track]>)
    values[channel] = sampleTrack(track, t)
  return values
}

function yawOf(name: ActionName, elapsedMs: number): number | undefined {
  const definition = ACTIONS[name]
  const t = elapsedMs / definition.durationMs
  let yaw: number | undefined
  for (const [from, degrees] of definition.yaw ?? []) {
    if (t >= from)
      yaw = degrees === 0 ? undefined : degrees
  }
  return yaw
}

export interface PerformanceFrame {
  values: ChannelValues
  /** The direction that an action asks for, or `undefined` for the direction she has. */
  yaw: number | undefined
  /** `full` while something of a reaction moves, `idle` while only a small idle action moves, else `none`. */
  busy: 'full' | 'idle' | 'none'
}

export interface PerformerOptions {
  /** The system asks for reduced motion: the head, the body, and the gaze move less, and she does not turn. */
  reducedMotion?: boolean
}

interface FaceLayer {
  name: FaceName
  weight: number
  target: number
  /** When the face starts to go, in the clock of the frames. */
  until: number
  idle: boolean
}

interface Playing {
  name: ActionName
  startedAt: number
  idle: boolean
}

export function createPerformer(options: PerformerOptions = {}) {
  let faces: FaceLayer[] = []
  let playing: Playing | undefined
  let blinking: Playing | undefined
  /** What is left of an action that another one stopped. It goes to zero. */
  let residual: ChannelValues = {}
  let gaze = { x: 0, y: 0, until: 0 }
  let gazeNow = { x: 0, y: 0 }
  let speaking = false
  let speechWeight = 0
  let lastAt: number | undefined

  function actionValues(current: Playing | undefined, nowMs: number): ChannelValues {
    return current ? sampleAction(current.name, nowMs - current.startedAt) : {}
  }

  /** The action that runs goes on as a residual, so that what comes next starts where she is. */
  function release(nowMs: number): void {
    if (playing)
      addInto(residual, actionValues(playing, nowMs))
    playing = undefined
  }

  return {
    /** The faces that are on or going, the strongest last. */
    get faces(): ReadonlyArray<{ name: FaceName, weight: number }> {
      return faces.map(layer => ({ name: layer.name, weight: layer.weight }))
    },

    /** Shows a face, or ends the face with `undefined`. The one that is on fades out while the new one fades in. */
    setFace(name: FaceName | undefined, nowMs: number, show: { intensity?: number, holdMs?: number, idle?: boolean } = {}): void {
      const { intensity = 1, holdMs = FACE_HOLD_DEFAULT_MS, idle = false } = show
      for (const layer of faces) {
        layer.target = 0
        layer.until = Number.POSITIVE_INFINITY
        layer.idle = idle
      }
      if (name === undefined)
        return
      let layer = faces.find(item => item.name === name)
      if (!layer) {
        layer = { name, weight: 0, target: 0, until: 0, idle }
        faces.push(layer)
      }
      layer.target = clamp(intensity, 0, 1)
      layer.until = nowMs + holdMs
      layer.idle = idle
    },

    play(name: ActionName, nowMs: number, idle = false): void {
      if (BLINK_ACTIONS.includes(name)) {
        blinking = { name, startedAt: nowMs, idle }
        return
      }
      release(nowMs)
      playing = { name, startedAt: nowMs, idle }
    },

    /** She looks to a side for a while. `x` is to the right and `y` up, from -1 to 1. */
    look(x: number, y: number, nowMs: number, durationMs: number): void {
      gaze = { x: clamp(x), y: clamp(y), until: nowMs + durationMs }
    },

    setSpeaking(value: boolean): void {
      speaking = value
    },

    /** The face and the action end, smoothly. */
    stop(nowMs: number): void {
      for (const layer of faces)
        layer.target = 0
      release(nowMs)
      blinking = undefined
      gaze.until = 0
    },

    step(nowMs: number): PerformanceFrame {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      const values: ChannelValues = {}
      let busy: PerformanceFrame['busy'] = 'none'

      const faceStep = 1 - Math.exp(-dt / FACE_TAU_MS)
      for (const layer of faces) {
        if (nowMs >= layer.until)
          layer.target = 0
        layer.weight += (layer.target - layer.weight) * faceStep
        const definition = FACES[layer.name]
        addInto(values, definition.channels, layer.weight)
        for (const wobble of definition.wobble ?? []) {
          const offset = wobble.amp * Math.sin(2 * Math.PI * (nowMs / wobble.periodMs + wobble.phase))
          values[wobble.channel] = (values[wobble.channel] ?? 0) + offset * layer.weight
        }
        if (Math.abs(layer.target - layer.weight) > 0.01 || definition.wobble)
          busy = busy === 'full' || !layer.idle ? 'full' : 'idle'
      }
      faces = faces.filter(layer => layer.target > 0 || layer.weight > MIN_OFFSET)

      if (playing && nowMs - playing.startedAt >= ACTIONS[playing.name].durationMs)
        playing = undefined
      if (blinking && nowMs - blinking.startedAt >= ACTIONS[blinking.name].durationMs)
        blinking = undefined
      addInto(values, actionValues(playing, nowMs))
      addInto(values, actionValues(blinking, nowMs))
      const yaw = playing && !options.reducedMotion ? yawOf(playing.name, nowMs - playing.startedAt) : undefined

      const decay = Math.exp(-dt / RESIDUAL_TAU_MS)
      let left = false
      for (const [channel, value] of Object.entries(residual) as Array<[Channel, number]>) {
        const next = value * decay
        if (Math.abs(next) < MIN_OFFSET) {
          delete residual[channel]
          continue
        }
        residual[channel] = next
        left = true
      }
      addInto(values, residual)

      const looking = nowMs < gaze.until
      const gazeStep = 1 - Math.exp(-dt / GAZE_TAU_MS)
      gazeNow = {
        x: gazeNow.x + ((looking ? gaze.x : 0) - gazeNow.x) * gazeStep,
        y: gazeNow.y + ((looking ? gaze.y : 0) - gazeNow.y) * gazeStep,
      }
      const gazing = Math.abs(gazeNow.x) > MIN_OFFSET || Math.abs(gazeNow.y) > MIN_OFFSET
      if (gazing)
        addInto(values, { gazeX: gazeNow.x * 0.9, gazeY: gazeNow.y * 0.7, headX: gazeNow.x * 0.2, headY: gazeNow.y * 0.15 })

      speechWeight += ((speaking ? 1 : 0) - speechWeight) * faceStep
      if (speechWeight > MIN_OFFSET) {
        // Small movements of the head and the body while she talks. The periods differ, so it does not look like a loop.
        addInto(values, {
          headX: 0.08 * Math.sin(nowMs / 430),
          headY: 0.06 * Math.sin(nowMs / 270),
          bodyZ: 0.06 * Math.sin(nowMs / 610),
        }, speechWeight)
      }

      if ((playing && !playing.idle) || (blinking && !blinking.idle) || left || speaking)
        busy = 'full'
      else if (busy === 'none' && (playing || blinking || gazing))
        busy = 'idle'

      for (const channel of Object.keys(values) as Channel[]) {
        const scale = options.reducedMotion && MOTION_CHANNELS.has(channel) ? REDUCED_MOTION_SCALE : 1
        values[channel] = clamp(values[channel]! * scale)
      }
      return { values, yaw, busy }
    },
  }
}

export type Performer = ReturnType<typeof createPerformer>

/** What the writer needs from the core model of one direction. */
export interface PerformanceCore {
  /** The library gives an index beyond `getParameterCount` for an id that the model does not have. */
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterMinimumValue: (index: number) => number
  getParameterMaximumValue: (index: number) => number
  getParameterDefaultValue: (index: number) => number
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
  addParameterValueById: (id: string, value: number) => void
}

function indexOf(core: PerformanceCore, id: string): number | undefined {
  const index = core.getParameterIndex(id)
  return index >= 0 && index < core.getParameterCount() ? index : undefined
}

/**
 * Turns the values of a frame into what one direction can show: a channel that it lacks goes to its
 * fallbacks. While she speaks, the mouth channels are left out.
 */
export function resolveChannels(core: PerformanceCore, values: Readonly<ChannelValues>, speaking: boolean): ChannelValues {
  const resolved: ChannelValues = {}
  const has = (channel: Channel): boolean => CHANNEL_PARAMETERS[channel].some(id => indexOf(core, id) !== undefined)
  for (const [channel, value] of Object.entries(values) as Array<[Channel, number]>) {
    if (speaking && SPEECH_CHANNELS.has(channel))
      continue
    if (has(channel)) {
      resolved[channel] = (resolved[channel] ?? 0) + value
      continue
    }
    for (const { to, scale } of FALLBACKS[channel] ?? []) {
      if (has(to) && !(speaking && SPEECH_CHANNELS.has(to)))
        resolved[to] = (resolved[to] ?? 0) + value * scale
    }
  }
  return resolved
}

/** Lays a frame over a model, on top of what its motion and expression wrote already. */
export function writePerformance(core: PerformanceCore, values: Readonly<ChannelValues>, speaking: boolean): void {
  for (const [channel, value] of Object.entries(resolveChannels(core, values, speaking)) as Array<[Channel, number]>) {
    const norm = clamp(value)
    if (Math.abs(norm) < MIN_OFFSET)
      continue
    for (const id of CHANNEL_PARAMETERS[channel]) {
      const index = indexOf(core, id)
      if (index === undefined)
        continue
      const low = core.getParameterMinimumValue(index)
      const high = core.getParameterMaximumValue(index)
      if (SCALED_CHANNELS.has(channel)) {
        core.setParameterValueById(id, clamp(core.getParameterValueById(id) * (1 + norm), low, high))
      }
      else {
        const rest = core.getParameterDefaultValue(index)
        core.addParameterValueById(id, norm >= 0 ? norm * (high - rest) : norm * (rest - low))
      }
    }
  }
}
