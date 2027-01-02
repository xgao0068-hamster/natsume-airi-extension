/**
 * The scenes that she plays by herself, as data. A scene is a row of steps, made of the faces and actions that
 * she has already. `runner.ts` plays it, `selector.ts` picks a daily one, and the preview of the stage plays
 * each one by its name.
 */

import type { ActionName, FaceName, SymbolName } from '../../shared'

import { ACTION_MS } from '../../shared/performances'
import { DRAWN_SCENES } from '../drawn-face-triggers'

/** One step. Its parts start together, and the next step comes `ms` later. */
export interface Step {
  ms: number
  face?: FaceName
  intensity?: number
  action?: ActionName
  mark?: SymbolName
  /** Where she looks: a place from -1 to 1 with `y` up, toward the pointer, or away from it. */
  look?: readonly [number, number] | 'pointer' | 'away'
  eyesOnly?: boolean
  /** The direction of her body, in degrees. 0 is the front, 180 the back, and above 0 is to the right. */
  facing?: number
}

export interface Scene {
  name: string
  /** The name that the preview shows. */
  label: string
  steps: readonly Step[]
}

export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night'

export function dayPart(hour: number): DayPart {
  if (hour >= 6 && hour < 12)
    return 'morning'
  if (hour >= 12 && hour < 18)
    return 'afternoon'
  return hour >= 18 && hour < 23 ? 'evening' : 'night'
}

export interface DailyScene extends Scene {
  weight: number
  cooldownMs: number
  /** How much more often it comes in a part of the day. */
  prefers?: Partial<Record<DayPart, number>>
  /** A lively one comes less when she is tired, and a sleepy one more. */
  energy?: 'lively' | 'sleepy'
  /** A quiet one of her own, with nobody in it: it comes more the longer she is left alone. */
  solo?: boolean
  /** It can be played while she sits: it needs no turn and no whole-body step back. */
  sitting?: boolean
  /** The most times in one day. */
  perDay?: number
  /** It comes in this part of the day only. */
  only?: DayPart
}

const MINUTE = 60_000

export const DAILY_SCENES: readonly DailyScene[] = Object.freeze([
  {
    name: 'noise',
    label: '听到动静',
    weight: 1,
    cooldownMs: 12 * MINUTE,
    prefers: { afternoon: 1.5, evening: 1.3 },
    sitting: true,
    steps: [
      { ms: 500, look: [-0.9, 0.1], face: 'surprised', intensity: 0.5 },
      { ms: 3000, action: 'lookAround', face: 'serious', intensity: 0.6 },
      { ms: 900, look: [0, 0] },
      { ms: 2000, face: 'relieved', action: 'nod' },
    ],
  },
  {
    name: 'idea',
    solo: true,
    label: '想事情，灯泡亮了又灭',
    weight: 1,
    cooldownMs: 15 * MINUTE,
    prefers: { afternoon: 2 },
    sitting: true,
    steps: [
      { ms: 2400, face: 'thinking', look: [-0.6, 0.8], action: 'chin' },
      { ms: 600, face: 'thinking' },
      { ms: 1800, face: 'expectant', mark: 'bulb', action: 'lookUp' },
      { ms: 1600, face: 'puzzled', action: 'shake' },
      { ms: 1400, face: 'blank', mark: 'sigh' },
    ],
  },
  {
    name: 'stayAwake',
    solo: true,
    label: '硬撑着不睡',
    weight: 0.5,
    cooldownMs: 12 * MINUTE,
    prefers: { night: 6, evening: 2 },
    energy: 'sleepy',
    sitting: true,
    steps: [
      { ms: 1800, face: 'sleepy', action: 'nod' },
      { ms: 2600, face: 'sleepy', action: 'doze' },
      { ms: 900, face: 'startled', action: 'flinch' },
      { ms: 3000, face: 'awkward', action: 'lookAround' },
      { ms: 1600, face: 'serious', action: 'deepBreath' },
    ],
  },
  {
    name: 'tiptoe',
    label: '踮脚往屏幕外看',
    weight: 1,
    cooldownMs: 15 * MINUTE,
    prefers: { morning: 1.5, afternoon: 1.3 },
    energy: 'lively',
    steps: [
      { ms: 400, look: [1, 0.3] },
      { ms: 1400, action: 'tiptoe', face: 'expectant', intensity: 0.6 },
      { ms: 1500, action: 'tiptoe', look: [1, 0.3] },
      { ms: 500 },
      { ms: 1800, action: 'recoil', face: 'awkward' },
      { ms: 600, look: [0, 0] },
    ],
  },
  {
    name: 'tidy',
    solo: true,
    label: '理一下站姿，打量旁边的窗口',
    weight: 1,
    cooldownMs: 12 * MINUTE,
    prefers: { morning: 2 },
    steps: [
      { ms: 1200, action: 'hairFlick' },
      { ms: 2200, action: 'deepBreath', face: 'relieved', intensity: 0.5 },
      { ms: 300, look: [1, -0.1] },
      { ms: 2200, facing: 45, face: 'puzzled', intensity: 0.7, action: 'tiltRight' },
      { ms: 300, look: [0, 0], action: 'blink' },
      { ms: 800, facing: 0 },
    ],
  },
  {
    name: 'hum',
    label: '哼歌，发现有人在看',
    weight: 1,
    cooldownMs: 15 * MINUTE,
    prefers: { afternoon: 1.3, evening: 1.5 },
    energy: 'lively',
    sitting: true,
    steps: [
      { ms: 4100, face: 'bliss', mark: 'note', action: 'sway' },
      { ms: 500, look: 'pointer', eyesOnly: true },
      { ms: 900, face: 'startled', intensity: 0.6, look: 'pointer' },
      { ms: 1800, face: 'awkward', look: 'away' },
    ],
  },
  {
    name: 'peekAtYou',
    label: '偷看一眼，装作没看',
    weight: 1,
    cooldownMs: 12 * MINUTE,
    sitting: true,
    steps: [
      { ms: 1200, look: 'pointer', eyesOnly: true },
      { ms: 900, look: 'pointer', face: 'smile', intensity: 0.9 },
      { ms: 1800, look: 'away', face: 'pout', action: 'tiltLeft' },
      { ms: 700, look: 'pointer', eyesOnly: true },
      { ms: 1000, look: 'away' },
    ],
  },
  {
    name: 'stretch',
    solo: true,
    label: '伸懒腰打哈欠',
    weight: 0.8,
    cooldownMs: 15 * MINUTE,
    prefers: { morning: 3, night: 1.5 },
    sitting: true,
    steps: [
      { ms: ACTION_MS.bigStretch + 600, action: 'bigStretch' },
      { ms: 3000, action: 'yawning', face: 'yawn' },
      { ms: 1200, face: 'relieved' },
    ],
  },
  {
    name: 'daydream',
    solo: true,
    label: '走神',
    weight: 1,
    cooldownMs: 10 * MINUTE,
    prefers: { afternoon: 1.8, night: 1.3 },
    sitting: true,
    steps: [
      { ms: 3500, face: 'blank', look: [0.4, 0.6] },
      { ms: 2500, face: 'blank', action: 'chin' },
      { ms: 600, action: 'blinkDouble' },
      { ms: 1600, action: 'shake', face: 'awkward', intensity: 0.6 },
    ],
  },
  ...DRAWN_SCENES,
  {
    name: 'feet',
    solo: true,
    label: '看看脚下',
    weight: 0.8,
    cooldownMs: 12 * MINUTE,
    steps: [
      { ms: 400, look: [0, -1] },
      { ms: 2000, action: 'lookDown', face: 'puzzled' },
      { ms: 600 },
      { ms: 1800, action: 'tiltRight', face: 'thinking', intensity: 0.6 },
      { ms: 1200, face: 'relieved', look: [0, 0] },
    ],
  },
  {
    name: 'proud',
    label: '自己得意一下',
    weight: 0.8,
    cooldownMs: 15 * MINUTE,
    prefers: { morning: 1.3, afternoon: 1.5 },
    energy: 'lively',
    sitting: true,
    steps: [
      { ms: 1600, action: 'hairFlick', face: 'smug' },
      { ms: 1900, action: 'lookUp', face: 'smug' },
      { ms: 500 },
      { ms: 900, look: 'pointer', eyesOnly: true },
      { ms: 1200, face: 'awkward', intensity: 0.5, look: [0, 0] },
    ],
  },
  {
    name: 'chill',
    label: '打个寒颤',
    weight: 0.4,
    cooldownMs: 20 * MINUTE,
    prefers: { night: 3, evening: 2 },
    steps: [
      { ms: 1200, face: 'worried', action: 'shiver' },
      { ms: 1100, action: 'shiver' },
      { ms: 800, look: [-0.8, 0] },
      { ms: 3000, action: 'deepBreath', face: 'relieved' },
    ],
  },
  {
    name: 'hops',
    label: '开心连跳两下',
    weight: 0.8,
    cooldownMs: 15 * MINUTE,
    energy: 'lively',
    steps: [
      { ms: ACTION_MS.hopTwice, action: 'hopTwice' },
      { ms: 3000 },
    ],
  },
  {
    name: 'twirl',
    label: '自己转一圈',
    weight: 0.6,
    cooldownMs: 60 * MINUTE,
    energy: 'lively',
    steps: [
      { ms: ACTION_MS.spin, action: 'spin' },
      { ms: 3000 },
    ],
  },
  {
    name: 'dance',
    label: '踩着拍子小碎步',
    weight: 0.7,
    cooldownMs: 20 * MINUTE,
    energy: 'lively',
    solo: true,
    steps: [
      { ms: ACTION_MS.stepDance, action: 'stepDance' },
      { ms: 2500 },
    ],
  },
  {
    name: 'sneeze',
    label: '打个喷嚏',
    weight: 0.5,
    cooldownMs: 60 * MINUTE,
    perDay: 2,
    steps: [
      { ms: ACTION_MS.sneeze, action: 'sneeze' },
      { ms: 2500 },
    ],
  },
  {
    name: 'hiccups',
    label: '打嗝',
    weight: 0.4,
    cooldownMs: 60 * MINUTE,
    perDay: 2,
    steps: [
      { ms: ACTION_MS.hiccup, action: 'hiccup' },
      { ms: 2500 },
    ],
  },
  {
    name: 'popUp',
    label: '沉下去再冒出来',
    weight: 0.6,
    cooldownMs: 60 * MINUTE,
    steps: [
      { ms: ACTION_MS.popUp, action: 'popUp' },
      { ms: 2500 },
    ],
  },
  {
    name: 'hideAndPeek',
    label: '躲一半探头看你',
    weight: 0.7,
    cooldownMs: 30 * MINUTE,
    steps: [
      { ms: ACTION_MS.halfHide, action: 'halfHide' },
      { ms: 2500 },
    ],
  },
  {
    name: 'nodOff',
    label: '困得直打晃',
    weight: 0.5,
    cooldownMs: 20 * MINUTE,
    energy: 'sleepy',
    solo: true,
    prefers: { night: 4, evening: 2 },
    steps: [
      { ms: ACTION_MS.nodOff, action: 'nodOff' },
      { ms: 2500 },
    ],
  },
  {
    name: 'showOff',
    label: '得意地挺胸',
    weight: 0.6,
    cooldownMs: 20 * MINUTE,
    energy: 'lively',
    steps: [
      { ms: ACTION_MS.puffChest, action: 'puffChest' },
      { ms: 2500 },
    ],
  },
  {
    name: 'wiggle',
    label: '自己害羞起来',
    weight: 0.5,
    cooldownMs: 20 * MINUTE,
    steps: [
      { ms: ACTION_MS.squirm, action: 'squirm' },
      { ms: 2500 },
    ],
  },
  {
    name: 'readAlong',
    label: '陪着看几页纸',
    weight: 0.8,
    cooldownMs: 20 * MINUTE,
    prefers: { morning: 1.5, afternoon: 1.5 },
    solo: true,
    steps: [
      { ms: ACTION_MS.readPaper + 600, action: 'readPaper' },
      { ms: 1500, look: 'pointer', eyesOnly: true },
    ],
  },
  {
    name: 'cupCheeks',
    label: '捧着脸看你',
    weight: 0.5,
    cooldownMs: 45 * MINUTE,
    perDay: 3,
    steps: [
      { ms: 600, look: 'pointer', eyesOnly: true },
      { ms: ACTION_MS.cheeks + 600, action: 'cheeks', look: 'pointer' },
      { ms: 1800, face: 'smile', look: 'pointer', eyesOnly: true },
    ],
  },
  {
    name: 'sleepyEyes',
    label: '困得揉眼睛',
    weight: 1,
    cooldownMs: 40 * MINUTE,
    energy: 'sleepy',
    only: 'night',
    perDay: 4,
    steps: [
      { ms: 900, face: 'sleepy' },
      { ms: ACTION_MS.rubEye + 400, action: 'rubEye' },
      { ms: 2500, face: 'sleepy', action: 'blinkSlow' },
    ],
  },
  {
    name: 'teaBreak',
    label: '自己捧杯茶',
    weight: 0.3,
    cooldownMs: 45 * MINUTE,
    prefers: { afternoon: 4 },
    perDay: 3,
    steps: [
      { ms: ACTION_MS.holdTea + 600, action: 'holdTea' },
      { ms: 1500, face: 'relieved' },
    ],
  },
])

/** Which way a turn goes: -1 to the left of the screen, and 1 to the right. */
export type Side = -1 | 1

/** The side is the pointer's. She turns the other way and looks back with just her eyes. */
export function sulkScene(side: Side): Scene {
  return {
    name: 'sulk',
    label: '被丢之后侧脸鼓腮',
    steps: [
      { ms: 700, facing: 0, face: 'blank', look: [0, 0], eyesOnly: true },
      // Only the front model has cheek puff. Let it show before the three-quarter mouth takes over.
      { ms: 500, face: 'puffed', intensity: 0.65, look: [-0.8, 0], eyesOnly: true },
      { ms: 2500, facing: -45 * side, face: 'puffed', intensity: 0.6, look: [-0.8, 0], eyesOnly: true },
      { ms: 1000, look: 'pointer', eyesOnly: true, face: 'puffed', intensity: 0.35 },
      { ms: 200, facing: 0, look: [0, 0], eyesOnly: true, action: 'blink' },
      { ms: 1650, facing: 0, action: 'hips' },
    ],
  }
}

/** The longest look of one `gaze.set` is 10 s, so a long one is renewed. */
const SKY_RENEW_MS = 8000

/** The evening sky: her back to you, the head a little up, and almost still. */
export function skyScene(side: Side, durationMs: number): Scene {
  const stays = Math.max(1, Math.round(durationMs / SKY_RENEW_MS))
  return {
    name: 'sky',
    label: '傍晚看天',
    steps: [
      { ms: 300, look: [0, 0.6] },
      { ms: 250, facing: 90 * side },
      ...Array.from({ length: stays }, (): Step => ({ ms: SKY_RENEW_MS, facing: 180, look: [0, 1] })),
      { ms: 400, look: [0, 0] },
      { ms: 250, facing: 90 * side },
      { ms: 600, facing: 0 },
    ],
  }
}

/** She dozes on her feet. It goes round until you are back. The head drops slowly, and `doze` jerks it up. */
export const NAP_SCENE: Scene = {
  name: 'nap',
  label: '站着打盹',
  steps: [
    { ms: 5000, face: 'sleepy', action: 'lookDown' },
    // A bubble grows at her nose once she is off. It pops when something wakes her.
    { ms: 4000, face: 'snooze' },
    { ms: 5000, face: 'snooze', action: 'lookDown' },
    { ms: 3000, face: 'snooze' },
    { ms: 5000, face: 'snooze', action: 'doze' },
  ],
}

/** You are back: she starts awake, looks round, and stands straight as if she had not slept. */
export const WAKE_SCENE: Scene = {
  name: 'wake',
  label: '惊醒',
  steps: [
    { ms: 900, face: 'startled', action: 'flinch', mark: 'exclaim' },
    { ms: 2900, face: 'surprised', intensity: 0.6, action: 'lookAround' },
    // She has slept: a good stretch.
    { ms: ACTION_MS.bigStretch + 200, action: 'bigStretch' },
    { ms: 1800, face: 'smile', look: 'pointer', action: 'wave' },
    // You are back: it shows before she can stop it.
    { ms: ACTION_MS.hopTwice, action: 'hopTwice' },
  ],
}

/** The first wake of a morning: she rubs her eyes before she looks round. */
export const MORNING_WAKE_SCENE: Scene = {
  name: 'wake',
  label: '早上惊醒',
  steps: WAKE_SCENE.steps.map((step): Step => step.action === 'lookAround' ? { ms: ACTION_MS.rubEye + 300, face: 'sleepy', action: 'rubEye' } : step),
}

/** After the full one has played enough for a day, she only lifts her head. */
export const WAKE_SHORT_SCENE: Scene = {
  name: 'wakeShort',
  label: '抬一下头',
  // The dazed face of one who just woke: the sleep, and a bubble at her nose, end with it.
  steps: [{ ms: 1800, face: 'blank', action: 'lookUp' }],
}

/** How long the preview of the sky lasts. */
const SKY_PREVIEW_MS = 16_000

/**
 * Every scene that she has, as the preview of the settings lists them. `key` tells them apart: the wake of the
 * morning goes by the name of the other wake.
 */
export const SCENE_CATALOG: ReadonlyArray<{ key: string, scene: Scene }> = Object.freeze([
  ...DAILY_SCENES.map(scene => ({ key: scene.name, scene })),
  { key: 'nap', scene: NAP_SCENE },
  { key: 'wake', scene: WAKE_SCENE },
  { key: 'wakeMorning', scene: MORNING_WAKE_SCENE },
  { key: 'wakeShort', scene: WAKE_SHORT_SCENE },
  { key: 'sulk', scene: sulkScene(1) },
  { key: 'sky', scene: skyScene(1, SKY_PREVIEW_MS) },
])
