/**
 * The make-do poses for being held, being in the air, and landing.
 *
 * The art has no pose for them yet. The stage shows them with the parameters that every direction has:
 * the tilt of the body, the lean, the swing of the arms, and the bust. The skirt and the hair move by the
 * physics of the model. A real pose can replace this later. The numbers here are the "normalized" values
 * from -1 to 1. The scene maps them to the range of each parameter of the model.
 *
 * The signs of the tilt are in `SIGN` and nowhere else. The black-box test judges the look, and a wrong
 * sign is changed there.
 */

export type MotionState = 'standing' | 'held' | 'air' | 'landing'

/** How long the landing lasts, in milliseconds. She sinks and comes back up in this time. */
export const LANDING_MS = 150

/** The speed in the air that gives the full tilt, in points per second. */
export const FULL_TILT_SPEED = 1800
/** The speed of a fall that gives the full lean, in points per second. */
export const FULL_FALL_SPEED = 2600

/** The parameters that the poses write, with the sign that turns the motion into the right direction. */
export const SIGN = Object.freeze({
  tilt: 1,
  turn: 1,
  lean: 1,
  arms: 1,
  sink: 1,
})

export interface PoseValues {
  /** The turn of the body to the side, from the tilt of the flight. */
  bodyAngleX: number
  /** The nod of the body. It carries the sinking at the landing. */
  bodyAngleY: number
  /** The tilt of the body to the side. */
  bodyAngleZ: number
  /** The lean forward and back. */
  bodyLean: number
  armL: number
  armR: number
  bust: number
}

/** The Live2D parameter of each value. */
export const POSE_PARAMETERS: Readonly<Record<keyof PoseValues, string>> = Object.freeze({
  bodyAngleX: 'ParamBodyAngleX',
  bodyAngleY: 'ParamBodyAngleY',
  bodyAngleZ: 'ParamBodyAngleZ',
  bodyLean: 'ParamBodyLean',
  armL: 'ParamArmLSwing',
  armR: 'ParamArmRSwing',
  bust: 'ParamBustY',
})

export function neutralPose(): PoseValues {
  return { bodyAngleX: 0, bodyAngleY: 0, bodyAngleZ: 0, bodyLean: 0, armL: 0, armR: 0, bust: 0 }
}

function clamp(value: number, low = -1, high = 1): number {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : 0))
}

export interface MotionInput {
  state: MotionState
  /** The speed in the air, in points per second. */
  vx: number
  vy: number
  /** The time since the state began, in milliseconds. */
  sinceMs: number
}

/** The pose that a state asks for, before the smoothing. */
export function targetPose(input: MotionInput): PoseValues {
  const target = neutralPose()
  switch (input.state) {
    case 'held':
      // Picked up: the arms go up, and she leans a little back.
      target.armL = 0.8 * SIGN.arms
      target.armR = 0.8 * SIGN.arms
      target.bodyLean = -0.3 * SIGN.lean
      target.bust = 0.4
      return target
    case 'air': {
      const side = clamp(input.vx / FULL_TILT_SPEED)
      const fall = clamp(input.vy / FULL_FALL_SPEED)
      // The body leans into the flight, and the arms go up when she falls and down when she rises.
      target.bodyAngleZ = side * 0.8 * SIGN.tilt
      target.bodyAngleX = side * 0.4 * SIGN.turn
      target.bodyLean = fall * 0.5 * SIGN.lean
      target.armL = clamp(0.3 + fall * 0.6) * SIGN.arms
      target.armR = clamp(0.3 + fall * 0.6) * SIGN.arms
      target.bust = clamp(-fall * 0.6)
      return target
    }
    case 'landing': {
      // One dip: down and back up in `LANDING_MS`.
      const t = clamp(input.sinceMs / LANDING_MS, 0, 1)
      const dip = Math.sin(Math.PI * t)
      target.bodyAngleY = -dip * 0.9 * SIGN.sink
      target.bodyLean = dip * 0.4 * SIGN.lean
      target.bust = -dip * 0.8
      return target
    }
    case 'standing':
      return target
  }
}

/** The time constant of the smoothing for each state, in milliseconds. A landing is quick. */
function smoothingMs(state: MotionState): number {
  return state === 'landing' ? 30 : 70
}

export interface PoseMotionOptions {
  /** The system asks for reduced motion: the body does not tilt or sink, and only the face and the arms show the state. */
  reducedMotion?: boolean
}

/**
 * Keeps the state, and moves the values of the pose toward the target a little each frame, so a change of
 * state does not jump. It does not touch Live2D, so a test can run it.
 */
export function createPoseMotion(options: PoseMotionOptions = {}) {
  let state: MotionState = 'standing'
  let vx = 0
  let vy = 0
  let startedAt = 0
  let lastAt: number | undefined
  const values = neutralPose()
  const keys = Object.keys(values) as Array<keyof PoseValues>

  return {
    get state(): MotionState {
      return state
    },
    /** Sets the state at the time `nowMs`. The speed is only used in the air. */
    set(next: MotionState, nowMs: number, speedX = 0, speedY = 0) {
      if (next !== state)
        startedAt = nowMs
      state = next
      vx = Number.isFinite(speedX) ? speedX : 0
      vy = Number.isFinite(speedY) ? speedY : 0
    },
    /** Moves the values to the time `nowMs` and returns them. The object is the same each time. */
    step(nowMs: number): Readonly<PoseValues> {
      const dt = lastAt === undefined ? 16 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = nowMs
      if (state === 'landing' && nowMs - startedAt >= LANDING_MS)
        state = 'standing'
      const target = targetPose({ state, vx, vy, sinceMs: nowMs - startedAt })
      const k = 1 - Math.exp(-dt / smoothingMs(state))
      const scale = options.reducedMotion ? 0.25 : 1
      for (const key of keys)
        values[key] += (target[key] * scale - values[key]) * k
      return values
    },
  }
}

export type PoseMotion = ReturnType<typeof createPoseMotion>

/** What the scene needs from the core model of one direction to write a normalized value. */
export interface ParameterAccess {
  getParameterIndex: (id: string) => number
  getParameterMinimumValue: (index: number) => number
  getParameterMaximumValue: (index: number) => number
  addParameterValueById: (id: string, value: number, weight?: number) => void
}

/** Below this, a value is no offset. A model at rest gets no write at all. */
const MIN_OFFSET = 0.002

/**
 * Adds the pose to a model, on top of what its motion and its physics wrote already, so the breath and the
 * idle sway stay. The value 1 adds the distance from the middle of the range to its maximum, and -1 takes
 * the distance to its minimum. A parameter that the model does not have is skipped.
 */
export function writePose(core: ParameterAccess, pose: Readonly<PoseValues>): void {
  for (const key of Object.keys(POSE_PARAMETERS) as Array<keyof PoseValues>) {
    const norm = clamp(pose[key])
    if (Math.abs(norm) < MIN_OFFSET)
      continue
    const id = POSE_PARAMETERS[key]
    const index = core.getParameterIndex(id)
    if (index < 0)
      continue
    const low = core.getParameterMinimumValue(index)
    const high = core.getParameterMaximumValue(index)
    const mid = (low + high) / 2
    core.addParameterValueById(id, norm >= 0 ? norm * (high - mid) : norm * (mid - low))
  }
}
