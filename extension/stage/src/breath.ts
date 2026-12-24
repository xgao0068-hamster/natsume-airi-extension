/**
 * How she breathes, and how she moves her weight now and then while she stands.
 *
 * The breath goes to the breath parameter of the art, the chest, and a very little to the body and the head,
 * before the physics, so that the hair follows it. How fast and how deep depends on her state. The stage
 * knows her state by the face that she shows only, so that is what it reads. It does not touch Live2D, so a
 * test can run it.
 */

import type { FaceName } from '../../shared/performances'

export type BreathMood = 'calm' | 'happy' | 'tense' | 'tired' | 'doze'

export const BREATHS: Readonly<Record<BreathMood, { periodMs: number, depth: number }>> = Object.freeze({
  calm: { periodMs: 3600, depth: 1 },
  happy: { periodMs: 2800, depth: 1.15 },
  tense: { periodMs: 1900, depth: 0.7 },
  tired: { periodMs: 4600, depth: 1.35 },
  doze: { periodMs: 5600, depth: 1.6 },
})

const FACE_MOODS: Readonly<Partial<Record<FaceName, BreathMood>>> = Object.freeze({
  smile: 'happy',
  bliss: 'happy',
  expectant: 'happy',
  smug: 'happy',
  mischief: 'happy',
  wink: 'happy',
  worried: 'tense',
  startled: 'tense',
  awkward: 'tense',
  aggrieved: 'tense',
  brace: 'tense',
  sleepy: 'tired',
  yawn: 'tired',
  catSmile: 'happy',
  catSmug: 'happy',
  catGiggle: 'happy',
  tongueOut: 'happy',
  starEyes: 'happy',
  heartEyes: 'happy',
  teary: 'tense',
  flustered: 'tense',
  snooze: 'tired',
})

/**
 * A calm breath is not the same one over and over (PRO-1285): every few breaths, as one goes out, its time
 * and its depth change by up to half of these.
 */
export const CALM_SPREAD = { periodMs: 360, depth: 0.1 }
const BREATHS_PER_CHANGE = { least: 3, spread: 3 }
/** As her weight goes over, her waist goes with it this much, and comes back as she breathes out. */
export const WAIST_SWAY = 0.045
const WAIST_MS = 2400
/** Her weight does not start to move this soon after her eyes did. */
export const SHIFT_CLEAR_MS = 500
/** Sleepy for this long is dozing. */
export const DOZE_AFTER_MS = 8000
/** A new rhythm comes over in about this long. */
const CHANGE_TAU_MS = 1200
/** The share of a breath that goes in. Out is slower. */
const INHALE = 0.4
export const SHIFT_MIN_MS = 14_000
export const SHIFT_SPREAD_MS = 16_000
export const SHIFT_MS = 1200
const REDUCED_SCALE = 0.3

function smooth(u: number): number {
  const t = Math.max(0, Math.min(1, u))
  return t * t * (3 - 2 * t)
}

/** The chest from 0 (out) to 1 (in) at a place in one breath, from 0 to 1. */
export function breathShape(phase: number): number {
  return phase < INHALE ? smooth(phase / INHALE) : 1 - smooth((phase - INHALE) / (1 - INHALE))
}

export interface BreathFrame {
  /** The breath parameter, from 0 to 1. */
  breath: number
  /** Shares of the range of a parameter, to add to it. */
  bust: number
  bodyY: number
  headY: number
  bodyZ: number
  headZ: number
  /** `ParamWeightShift`, from -1 to 1. A model that has it takes it, and no `bodyZ` and `headZ`. */
  weight?: number
  /** A sway of the waist while her weight goes over, for `ParamBodyAngleZ` of every model. */
  waist?: number
}

export const NO_BREATH: Readonly<BreathFrame> = Object.freeze({ breath: 0, bust: 0, bodyY: 0, headY: 0, bodyZ: 0, headZ: 0 })

export interface BreathInput {
  /** The face that shows the most, if any. */
  face: FaceName | undefined
  /** She stands and may move: her weight can go from one foot to the other. */
  mayShift: boolean
  /** When her eyes last did something of their own: a blink or a look. */
  eyesAt?: number
}

export function createBreath(options: { reducedMotion?: boolean, random?: () => number } = {}) {
  const random = options.random ?? Math.random
  let lastAt: number | undefined
  let phase = 0
  let rhythm = { ...BREATHS.calm }
  let sleepySince: number | undefined
  let on = true
  const shift = { from: 0, to: 0, startedAt: Number.NEGATIVE_INFINITY }
  let nextShiftAt: number | undefined
  let side = 1
  const calm = { periodMs: BREATHS.calm.periodMs, depth: BREATHS.calm.depth }
  let breathsLeft = BREATHS_PER_CHANGE.least + 1

  const shiftAt = (nowMs: number): number => shift.from + (shift.to - shift.from) * smooth((nowMs - shift.startedAt) / SHIFT_MS)

  function moveTo(to: number, nowMs: number): void {
    shift.from = shiftAt(nowMs)
    shift.to = to
    shift.startedAt = nowMs
  }

  return {
    /** The preview turns the breath of the stage off, to compare with the breath of the motion of the art. */
    set enabled(value: boolean) {
      on = value
    },
    step(nowMs: number, input: BreathInput): Readonly<BreathFrame> | undefined {
      const dt = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      if (!on)
        return undefined

      let mood: BreathMood = (input.face && FACE_MOODS[input.face]) || 'calm'
      sleepySince = input.face === 'sleepy' ? sleepySince ?? nowMs : undefined
      if (sleepySince !== undefined && nowMs - sleepySince >= DOZE_AFTER_MS)
        mood = 'doze'
      const share = 1 - Math.exp(-dt / CHANGE_TAU_MS)
      const wanted = mood === 'calm' ? calm : BREATHS[mood]
      rhythm = {
        periodMs: rhythm.periodMs + (wanted.periodMs - rhythm.periodMs) * share,
        depth: rhythm.depth + (wanted.depth - rhythm.depth) * share,
      }
      // The phase goes on by the period of now, so that a change of the rhythm makes no jump.
      const was = phase
      phase = (phase + dt / rhythm.periodMs) % 1
      if (phase < was && --breathsLeft <= 0) {
        breathsLeft = BREATHS_PER_CHANGE.least + Math.floor(random() * BREATHS_PER_CHANGE.spread)
        calm.periodMs = BREATHS.calm.periodMs + (random() - 0.5) * CALM_SPREAD.periodMs
        calm.depth = BREATHS.calm.depth + (random() - 0.5) * CALM_SPREAD.depth
      }

      nextShiftAt ??= nowMs + SHIFT_MIN_MS + random() * SHIFT_SPREAD_MS
      if (!input.mayShift || options.reducedMotion) {
        if (shift.to !== 0)
          moveTo(0, nowMs)
      }
      else if (nowMs >= nextShiftAt && !(nowMs - (input.eyesAt ?? Number.NEGATIVE_INFINITY) < SHIFT_CLEAR_MS)) {
        side = -side
        moveTo(side, nowMs)
        nextShiftAt = nowMs + SHIFT_MIN_MS + random() * SHIFT_SPREAD_MS
      }

      const depth = rhythm.depth * (options.reducedMotion ? REDUCED_SCALE : 1)
      const chest = breathShape(phase)
      const weight = shiftAt(nowMs)
      const over = (nowMs - shift.startedAt) / WAIST_MS
      const waist = over < 1 ? WAIST_SWAY * Math.sign(shift.to - shift.from) * Math.sin(Math.PI * Math.max(0, over)) ** 2 : 0
      return {
        breath: Math.min(1, chest * depth * 0.7),
        bust: (chest - 0.5) * depth * 0.14,
        bodyY: (chest - 0.5) * depth * 0.05,
        headY: (chest - 0.5) * depth * 0.02,
        bodyZ: weight * 0.13,
        headZ: -weight * 0.05,
        weight,
        waist,
      }
    },
  }
}

export type Breath = ReturnType<typeof createBreath>

/** What the breath needs of the core model. */
export interface BreathCore {
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  getParameterMaximumValue: (index: number) => number
  setParameterValueById: (id: string, value: number) => void
  addParameterValueById: (id: string, value: number) => void
}

const ADDED = Object.freeze([
  ['ParamBustY', 'bust'],
  ['ParamBodyAngleY', 'bodyY'],
  ['ParamAngleY', 'headY'],
  ['ParamBodyAngleZ', 'bodyZ'],
  ['ParamAngleZ', 'headZ'],
] as const)

/** Writes a frame of the breath, over what the motions wrote. It goes before the physics. */
export function writeBreath(core: BreathCore, frame: Readonly<BreathFrame>): void {
  const indexOf = (id: string): number | undefined => {
    const index = core.getParameterIndex(id)
    return index >= 0 && index < core.getParameterCount() ? index : undefined
  }
  // The breath of the motion of the art is replaced, or two rhythms would run at once.
  if (indexOf('ParamBreath') !== undefined)
    core.setParameterValueById('ParamBreath', frame.breath)
  // Art with a parameter for the weight moves the hips, with both soles on the ground. Without it the body tilts.
  const shifts = frame.weight !== undefined && indexOf('ParamWeightShift') !== undefined
  if (shifts)
    core.setParameterValueById('ParamWeightShift', frame.weight!)
  const waistAt = indexOf('ParamBodyAngleZ')
  if (waistAt !== undefined && frame.waist)
    core.addParameterValueById('ParamBodyAngleZ', frame.waist * core.getParameterMaximumValue(waistAt))
  for (const [id, key] of ADDED) {
    const index = indexOf(id)
    if (shifts && (key === 'bodyZ' || key === 'headZ'))
      continue
    if (index !== undefined && frame[key] !== 0)
      core.addParameterValueById(id, frame[key] * core.getParameterMaximumValue(index))
  }
}
