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

// Each row has a 60 Hz frame number followed by the right arm and hand, then
// the left if used. Linear interpolation differs from the originals by < 0.0005.
const right = ['ParamArmRShoulder', 'ParamArmRElbow', ...HAND_PARAMETERS.R]
const both = [...right, 'ParamArmLShoulder', 'ParamArmLElbow', ...HAND_PARAMETERS.L]
const unit = (x: number): number => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

export interface StandingHands {
  name: Name
  /** 0 to 1 lifts, 1 to 2 holds, 2 to 3 lowers. */
  phase: number
  settle?: number
}

export function handsAt(name: Name, t: number): StandingHands | undefined {
  const [start, up, down, end] = beats[name]
  if (t <= start || t >= end)
    return undefined
  const phase = t < up ? (t - start) / (up - start) : t < down ? 1 + (t - up) / (down - up) : 2 + (t - down) / (end - down)
  return { name, phase }
}

// Retrace the lift, never blend two different grips. Finish a descent already
// under way. Ease any small wrist accent back to the start of the hold first.
export function lowerHands({ name, phase }: StandingHands, since: number) {
  const holding = phase >= 1 && phase <= 2
  return (now: number): StandingHands | undefined => {
    const elapsed = now - since
    if (holding && elapsed < 40)
      return { name, phase, settle: smooth(elapsed / 40) }
    const step = (elapsed - (holding ? 40 : 0)) / 220
    const next = phase > 2 ? phase + step : Math.min(phase, 1) - step
    return next > 0 && next < 3 ? { name, phase: next } : undefined
  }
}

export function coverLimits({ name, phase }: StandingHands) {
  if (tracks[name].keys[0].length !== right.length + 1)
    return undefined
  const free = 1 - smooth(unit(Math.min(phase, 3 - phase) / 0.65))
  return {
    ParamAngleX: 3 + 12 * free, ParamAngleY: 3 + 9 * free, ParamAngleZ: 3 + 9 * free,
    ParamBodyAngleX: 30 * free, ParamBodyAngleY: 30 * free, ParamBodyAngleZ: 30 * free, ParamBodyLean: free,
  }
}

export function writeStandingHands(core: HandoverCore, { name, phase, settle }: StandingHands): void {
  const { hold: [up, down], keys } = tracks[name]
  const ids = keys[0].length === right.length + 1 ? right : both
  // Give the old swing the first and last part of the move to hand over at zero.
  const edge = 0.12
  const swing = 1 - smooth(unit(Math.min(phase, 3 - phase) / edge))
  for (const id of ids === right ? ['ParamArmRSwing'] : ['ParamArmRSwing', 'ParamArmLSwing'])
    core.setParameterValueById(id, core.getParameterValueById(id) * swing)
  const frame = phase < 1 ? up * unit((phase - edge) / (1 - edge))
    : phase < 2 ? mix(up, down, phase - 1) : mix(down, keys.at(-1)![0], unit((phase - 2) / (1 - edge)))
  const index = Math.max(1, keys.findIndex(row => row[0] >= frame))
  const a = keys[index - 1]
  const b = keys[index]
  const u = (frame - a[0]) / (b[0] - a[0])
  const rest = settle === undefined ? undefined : keys.find(row => row[0] === up)
  ids.forEach((id, i) => {
    const value = mix(a[i + 1], b[i + 1], u)
    core.setParameterValueById(id, rest ? mix(value, rest[i + 1], settle!) : value)
  })
}
