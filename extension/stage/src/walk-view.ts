/**
 * How she looks while she walks: the side that she shows, the frame of the step, the move of her weight
 * before the first step, a little bounce of her body for the hair and the skirt, and a small wobble after she
 * stopped.
 *
 * The body process moves her window and names the frame of the step in the same message, so the stage takes
 * that frame and never goes on with it by itself. It does not touch Live2D, so a test can run it.
 */

export const WALK_VIEW = Object.freeze({
  /** She shows her side: this yaw toward the right of the screen, and the minus of it toward the left. */
  yawDeg: 90,
  /** After she has turned, her weight goes to the side that she walks to, and back before the first step. */
  shiftAfterMs: 100,
  shiftMs: 350,
  /** The bounce and the sway of the body in one cycle, in degrees of the parameters. */
  bounce: 2.2,
  sway: 1.4,
  /** The wobble after a walk: it turns her this far at most, in degrees, and dies away. */
  wobbleDeg: 1.6,
  wobbleMs: 900,
  wobblePeriodMs: 500,
  /** The canvas pixels that the planted foot goes back in one cycle, in the art of the side models. */
  cycleCanvasPx: 400,
})

export interface WalkLook {
  /** The yaw that she shows, or `undefined` when she does not walk. */
  yawDeg: number | undefined
  /** The frame of the step, from 0 to below 1. It stays after the end, while the side model fades out. */
  phase: number
  /** `ParamWeightShift`, from -1 to 1. */
  weight: number
  /** To add to `ParamBodyAngleY` and `ParamBodyAngleZ`. */
  bodyY: number
  bodyZ: number
  /** The wobble, in degrees of the whole figure. */
  tilt: number
  /** The speed of her window, in points per second. */
  speed: number
  walking: boolean
}

export function createWalkView(options: { reducedMotion?: boolean } = {}) {
  let walk: { dir: -1 | 1, startedAt: number } | undefined
  let wobble: { dir: -1 | 1, startedAt: number } | undefined
  let phase = 0
  let speed = 0

  /** The walk ends. `steady`: she stopped by herself, so her body wobbles a little. */
  function stop(nowMs: number, steady: boolean): void {
    if (!walk)
      return
    wobble = steady && !options.reducedMotion ? { dir: walk.dir, startedAt: nowMs } : undefined
    walk = undefined
    speed = 0
  }

  return {
    get walking(): boolean {
      return walk !== undefined
    },
    /** The wobble still moves her. */
    get wobbling(): boolean {
      return wobble !== undefined
    },
    /** What the body says about the walk. */
    set(dir: -1 | 1, nextPhase: number, nextSpeed: number, nowMs: number): void {
      if (!walk || walk.dir !== dir)
        walk = { dir, startedAt: nowMs }
      wobble = undefined
      phase = nextPhase
      speed = nextSpeed
    },
    stop,
    step(nowMs: number): Readonly<WalkLook> {
      let tilt = 0
      if (wobble) {
        const t = nowMs - wobble.startedAt
        if (t >= WALK_VIEW.wobbleMs)
          wobble = undefined
        else
          tilt = wobble.dir * WALK_VIEW.wobbleDeg * Math.sin(2 * Math.PI * t / WALK_VIEW.wobblePeriodMs) * (1 - t / WALK_VIEW.wobbleMs) ** 2
      }
      if (!walk)
        return { yawDeg: undefined, phase, weight: 0, bodyY: 0, bodyZ: 0, tilt, speed: 0, walking: false }
      const u = Math.max(0, Math.min(1, (nowMs - walk.startedAt - WALK_VIEW.shiftAfterMs) / WALK_VIEW.shiftMs))
      const share = options.reducedMotion ? 0 : 1
      const turn = phase * 2 * Math.PI
      return {
        yawDeg: walk.dir * WALK_VIEW.yawDeg,
        phase,
        weight: u > 0 && u < 1 ? walk.dir * Math.sin(Math.PI * u) * share : 0,
        // Low where a foot comes down and high where one passes, as the art has it.
        bodyY: -WALK_VIEW.bounce * Math.sin(2 * turn) * share,
        bodyZ: WALK_VIEW.sway * Math.sin(turn) * share,
        tilt,
        speed,
        walking: true,
      }
    },
  }
}

/** What the walk needs of the core model. */
export interface WalkCore {
  getParameterIndex: (id: string) => number
  getParameterCount: () => number
  setParameterValueById: (id: string, value: number) => void
  addParameterValueById: (id: string, value: number) => void
}

function has(core: WalkCore, id: string): boolean {
  const index = core.getParameterIndex(id)
  return index >= 0 && index < core.getParameterCount()
}

/** The bounce of her body. It goes before the physics, so that the hair and the skirt follow it. */
export function writeWalkBody(core: WalkCore, look: Readonly<WalkLook>): void {
  for (const [id, value] of [['ParamBodyAngleY', look.bodyY], ['ParamBodyAngleZ', look.bodyZ]] as const) {
    if (value !== 0 && has(core, id))
      core.addParameterValueById(id, value)
  }
}

/** The frame of the step and the weight, for the models that have them. It goes after the physics. */
export function writeWalkStep(core: WalkCore, look: Readonly<WalkLook>, fading: boolean): void {
  if (has(core, 'ParamWalkPhase'))
    core.setParameterValueById('ParamWalkPhase', look.walking || fading ? look.phase : 0)
  if (look.walking && has(core, 'ParamWeightShift'))
    core.setParameterValueById('ParamWeightShift', look.weight)
}
