import type { ActionName } from '../../shared/performances'
import type { HandoverCore } from './handover'
import type { MotionState } from './pose-motion'

import { HAND_PARAMETERS } from '../../shared/performances'
import tracks from './standing-hand-keys.json'
import { smooth } from './tempo'

type Name = keyof typeof tracks

// Start, arrive, leave and rest, as shares of the action clock. The first downward
// beat of the fists lands at 0.43. The three hiccups share one long cover.
const beats: Record<Name, [number, number, number, number]> = {
  lookAround: [0, 44 / 168, 124 / 168, 1],
  hairFlick: [0, 36 / 108, 64 / 108, 1],
  squirm: [0, 42 / 204, 151 / 204, 1],
  puffChest: [0, 32 / 168, 120 / 168, 1],
  // Match the two peaks and five footfalls after the body springs have followed.
  hopTwice: [0, 0.202, 0.66, 1],
  stepDance: [0, 0.154, 0.782, 1],
  yawning: [0, 0.24, 0.76, 1],
  sneeze: [0.31, 0.48, 0.63, 0.84],
  hiccup: [0, 0.13, 0.76, 0.94],
  huffStomp: [0.04, 0.26, 0.6, 0.85],
  starryEyes: [0, 0.25, 0.69, 0.96],
  recoil: [0, 0.26, 0.56, 0.94],
  jumpBack: [0.02, 0.22, 0.56, 0.84],
}

export function standingTrack(name: ActionName): Name | undefined {
  return Object.hasOwn(tracks, name) ? name as Name : undefined
}

export function canRaiseHands(state: MotionState, yaw: number | undefined, front: boolean, turning: boolean): boolean {
  return state === 'standing' && yaw === 0 && front && !turning
}

// Each 60 Hz row starts with the frame number. Both arms use right then left.
// New tracks append reach and bank per side. Linear interpolation error is
// below 0.0005 per axis. The fists have a wider shoulder arc to clear the bow.
const right = ['ParamArmRShoulder', 'ParamArmRElbow', ...HAND_PARAMETERS.R]
const both = [...right, 'ParamArmLShoulder', 'ParamArmLElbow', ...HAND_PARAMETERS.L]
const wideRight = [...right, 'ParamArmRReach', 'ParamHandRBank']
const wideLeft = ['ParamArmLShoulder', 'ParamArmLElbow', ...HAND_PARAMETERS.L, 'ParamArmLReach', 'ParamHandLBank']
const wideBoth = [...wideRight, ...wideLeft]

function axes(name: Name) {
  switch (name) {
    case 'hairFlick': return wideLeft
    case 'lookAround':
    case 'puffChest': return wideRight
    case 'hopTwice':
    case 'stepDance':
    case 'squirm': return wideBoth
    default: return tracks[name].keys[0].length === right.length + 1 ? right : both
  }
}

const unit = (x: number): number => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

export interface StandingHands {
  name: Name
  /** 0 to 1 lifts, 1 to 2 holds, 2 to 3 lowers. */
  phase: number
  settle?: number
  mirrored?: boolean
  /** Signed beat phase at the low, open dance pose. */
  side?: number
}

export function handsAt(name: Name, t: number, mirrored = false): StandingHands | undefined {
  const [start, up, down, end] = beats[name]
  if (t <= start || t >= end)
    return undefined
  const phase = t < up ? (t - start) / (up - start) : t < down ? 1 + (t - up) / (down - up) : 2 + (t - down) / (end - down)
  // Only the dance alternates. Keep the touching fingertips paired and the
  // single-hand tracks on their authored side, even when the torso turns.
  return { name, phase, mirrored: name === 'stepDance' && mirrored }
}

// Retrace the lift, never blend two different grips. Finish a descent already
// under way. Ease any small wrist accent back to the start of the hold first.
export function lowerHands(hands: StandingHands, since: number) {
  const { phase } = hands
  const holding = phase >= 1 && phase <= 2
  // Leave the head time to center at its normal speed before the hand crosses the eyes.
  const settleMs = hands.name === 'lookAround' || hands.name === 'hairFlick' ? 120 : 40
  return (now: number): StandingHands | undefined => {
    const elapsed = now - since
    if (holding && elapsed < settleMs)
      return { ...hands, settle: smooth(elapsed / settleMs) }
    const step = (elapsed - (holding ? settleMs : 0)) / 220
    const next = phase > 2 ? phase + step : Math.min(phase, 1) - step
    return next > 0 && next < 3 ? { ...hands, phase: next } : undefined
  }
}

export function coverLimits({ name, phase, settle = 0 }: StandingHands) {
  if (name === 'lookAround' || name === 'hairFlick') {
    // Straight ahead as the hand crosses the eye line. Allow the small turn
    // only once the wrist is clear, and center again before lowering it.
    const edge = Math.min(phase, 3 - phase)
    const free = 1 - smooth(unit(edge / 0.55))
    const held = smooth(unit((edge - 1) / 0.24)) * (1 - settle)
    return {
      ParamAngleX: 15 * free + 6 * held, ParamAngleY: 12 * free + 3 * held, ParamAngleZ: 12 * free + 3 * held,
      ParamBodyAngleX: 30 * free, ParamBodyAngleY: 30 * free, ParamBodyAngleZ: 30 * free, ParamBodyLean: free,
    }
  }
  if (axes(name) !== right)
    return undefined
  const free = 1 - smooth(unit(Math.min(phase, 3 - phase) / 0.65))
  return {
    ParamAngleX: 6 + 9 * free, ParamAngleY: 6 + 6 * free, ParamAngleZ: 6 + 6 * free,
    ParamBodyAngleX: 30 * free, ParamBodyAngleY: 30 * free, ParamBodyAngleZ: 30 * free, ParamBodyLean: free,
  }
}

export function writeStandingHands(core: HandoverCore, { name, phase, settle, mirrored, side }: StandingHands): void {
  const { hold: [up, down], keys } = tracks[name]
  const ids = axes(name)
  // Give the old swing the first and last part of the move to hand over at zero.
  const edge = 0.12
  const swing = 1 - smooth(unit(Math.min(phase, 3 - phase) / edge))
  if (ids !== wideLeft)
    core.setParameterValueById('ParamArmRSwing', core.getParameterValueById('ParamArmRSwing') * swing)
  if (ids === wideLeft || ids === both || ids === wideBoth)
    core.setParameterValueById('ParamArmLSwing', core.getParameterValueById('ParamArmLSwing') * swing)
  const frame = phase < 1 ? up * unit((phase - edge) / (1 - edge))
    : phase < 2 ? mix(up, down, phase - 1) : mix(down, keys.at(-1)![0], unit((phase - 2) / (1 - edge)))
  const index = Math.max(1, keys.findIndex(row => row[0] >= frame))
  const a = keys[index - 1]
  const b = keys[index]
  const u = (frame - a[0]) / (b[0] - a[0])
  const rest = settle === undefined ? undefined : keys.find(row => row[0] === up)
  ids.forEach((id, i) => {
    const column = 1 + (mirrored ? (i + wideRight.length) % ids.length : i)
    const value = mix(a[column], b[column], u)
    const sign = mirrored && (id.endsWith('Wrist') || id.endsWith('Bank')) ? -1 : 1
    let target = sign * (rest ? mix(value, rest[column], settle!) : value)
    if (side !== undefined) {
      const beat = side * (1 - (settle ?? 0))
      if (id.endsWith('Bank'))
        target += 0.12 * beat
      if (id.endsWith('Shoulder'))
        target += (id === 'ParamArmRShoulder' ? 0.045 : -0.045) * beat
    }
    core.setParameterValueById(id, target)
  })
}
