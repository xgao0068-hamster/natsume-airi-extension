/**
 * Picks the daily scene. Two things make her state: her energy, and how long nobody has touched her. A scene
 * has a weight and a cooldown, and the last few are not picked again. Everything here is pure.
 */

import type { DailyScene } from './scenes'

import { dayPart } from './scenes'

export const ENERGY_MAX = 100
export const ENERGY_START = 80
/** Energy for each minute. She tires on her feet, faster late at night, and rests while she sits or naps. */
export const ENERGY_STANDING = -1
export const ENERGY_NIGHT = -2
export const ENERGY_RESTING = 3
/** This many of the latest scenes are not picked again. */
export const RECENT_SCENES = 4
/** The time between two scenes. On average it is three minutes. */
export const SCENE_MIN_GAP_MS = 120_000
export const SCENE_GAP_SPREAD_MS = 120_000
/** With nothing to play, she only breathes and blinks, and looks again after this long. */
export const SCENE_RETRY_MS = 30_000

export class Energy {
  value = ENERGY_START
  private at: number | undefined

  update(now: number, resting: boolean, hour: number): void {
    const minutes = this.at === undefined ? 0 : (now - this.at) / 60_000
    this.at = now
    const rate = resting ? ENERGY_RESTING : dayPart(hour) === 'night' ? ENERGY_NIGHT : ENERGY_STANDING
    this.value = Math.max(0, Math.min(ENERGY_MAX, this.value + rate * minutes))
  }
}

export interface PickContext {
  now: number
  hour: number
  energy: number
  sitting: boolean
  /** The names of the scenes that played, the latest last. */
  recent: readonly string[]
  lastRun: ReadonlyMap<string, number>
  /** A number from 0 to 1. */
  random: () => number
}

export function sceneWeight(scene: DailyScene, hour: number, energy: number): number {
  const share = energy / ENERGY_MAX
  const tired = scene.energy === 'lively' ? 0.3 + share : scene.energy === 'sleepy' ? 2.5 - 2 * share : 1
  return scene.weight * (scene.prefers?.[dayPart(hour)] ?? 1) * tired
}

/** The next scene, or `undefined` when none fits. */
export function pickScene(scenes: readonly DailyScene[], context: PickContext): DailyScene | undefined {
  const recent = context.recent.slice(-RECENT_SCENES)
  const fits = scenes.filter((scene) => {
    const last = context.lastRun.get(scene.name)
    return (!context.sitting || scene.sitting === true)
      && !recent.includes(scene.name)
      && (last === undefined || context.now - last >= scene.cooldownMs)
  })
  const weights = fits.map(scene => sceneWeight(scene, context.hour, context.energy))
  let left = context.random() * weights.reduce((sum, weight) => sum + weight, 0)
  for (const [index, weight] of weights.entries()) {
    left -= weight
    if (left < 0)
      return fits[index]
  }
  return fits.at(-1)
}
