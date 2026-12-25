/**
 * How she looks while she walks: the turn to her side and back through the three-quarter directions, the
 * frame of the step, the move of her weight before the first step, how her upper body goes with the steps,
 * and a small wobble after she stopped.
 *
 * The body process moves her window and names the frame of the step in the same message, so the stage takes
 * that frame and never goes on with it by itself. It does not touch Live2D, so a test can run it.
 */

export const WALK_VIEW = Object.freeze({
  /** She shows her side: this yaw toward the right of the screen, and the minus of it toward the left. */
  yawDeg: 90,
  /** The turn goes by the directions of the art, which are this far apart. */
  turnStepDeg: 45,
  /** How long a direction shows before the next one comes. */
  turnHoldMs: 120,
  /** A direction that is slow to show is waited for this long at most. */
  turnWaitMs: 400,
  /** The longest that one change of the turn takes. Longer, and two bodies show. */
  fadeMs: 50,
  /** After a walk that she ended herself, she stands on her side this long before she turns back. */
  settleMs: 120,
  /** The body steps off this long after the walk is asked for, as `WALK.lead` of the body has it. */
  leadMs: 450,
  /** Her weight goes to the side that she walks to, and back, from this long after she has turned. */
  shiftAfterMs: 50,
  /** The bob of her body and of her head on each step, in units of the parameters. */
  bounce: 8,
  headBounce: 5,
  /** The head is this much behind the body, in cycles. */
  headLag: 0.06,
  /** The rock of the body forward and back once on each step, and what the head takes back of it. */
  sway: 1.5,
  headCounter: 1,
  /** She leans this far the way that she goes, in units of the parameter, and takes this long there or back. */
  lean: 3,
  leanMs: 300,
  /**
   * The bend of the whole figure, over her feet, that goes with the lean: how far it takes the top of her head
   * forward, and how much further and less far on each step, in canvas pixels. The parameters take the head of a
   * side further by about 18 and 9 pixels, so that it comes to about 52, and 13 to each side.
   */
  leanHeadPx: 34,
  stepHeadPx: 4,
  /** A bend of one degree takes the top of a figure of 2526 canvas pixels this far (see `createDeform`). */
  headPxPerBendDeg: 27.8,
  /** How large all of this is in each gait. The pace of the steps is that of the body. */
  gaitSize: Object.freeze({ usual: 1, hurry: 1.3, sleepy: 0.6 }),
  /** The wobble after a walk: it turns her this far at most, in degrees, and dies away. */
  wobbleDeg: 1.6,
  wobbleMs: 900,
  wobblePeriodMs: 500,
  /** The canvas pixels that the planted foot goes back in one cycle, in the art of the side models. */
  cycleCanvasPx: 400,
})

export type WalkPace = keyof typeof WALK_VIEW.gaitSize

export interface WalkLook {
  /** The yaw that she shows, or `undefined` when the walk asks for none. */
  yawDeg: number | undefined
  /** The frame of the step, from 0 to below 1. It stays after the end, until `rest`. */
  phase: number
  /** The frame is one of the loop. It stays with the frame. */
  loop: boolean
  /** `ParamWeightShift`, from -1 to 1. */
  weight: number
  /** To add to `ParamBodyAngleY`, `ParamBodyAngleZ`, `ParamAngleY`, and `ParamAngleZ` of a side. */
  bodyY: number
  bodyZ: number
  headY: number
  headZ: number
  /** To add to `ParamBodyAngleZ` of every direction. */
  lean: number
  /** The bend of the whole figure in degrees, above 0 to the right, and the same without the rock of the steps. */
  bend: number
  bendBase: number
  /** The wobble, in degrees of the whole figure. */
  tilt: number
  /** The speed of her window, in points per second. */
  speed: number
  walking: boolean
}

/**
 * How long a change of model takes. One of the turn of a walk takes at most `fadeMs`. One that leaves a
 * direction out, as when the three-quarter model is not there, is a cut, with her eyes shut over it: a front and
 * a side are never on the screen together.
 */
export function walkFadeMs(ofWalk: boolean, usualMs: number, turnedDeg = 0): number {
  if (!ofWalk)
    return usualMs
  return turnedDeg > WALK_VIEW.turnStepDeg ? 0 : Math.min(usualMs, WALK_VIEW.fadeMs)
}

function smooth(value: number): number {
  const u = Math.max(0, Math.min(1, value))
  return u * u * (3 - 2 * u)
}

/**
 * How much of the bob shows at a frame of the step. In the loop all of it. In the way with both feet together
 * at 0 it comes up to the first foot that comes down, and goes down again from the last one.
 */
function bobShare(phase: number, loop: boolean): number {
  return loop ? 1 : smooth(Math.min(phase, 1 - phase) / 0.25)
}

/** The direction of the turn that a yaw is at: from -2, the left side, to 2, the right side. */
function notchOf(yawDeg: number): number {
  // Past a side she is turned away, and a walk ends at the front.
  return Math.abs(yawDeg) <= WALK_VIEW.yawDeg ? Math.round(yawDeg / WALK_VIEW.turnStepDeg) : 0
}

export function createWalkView(options: { reducedMotion?: boolean } = {}) {
  let walk: { dir: -1 | 1, startedAt: number } | undefined
  let wobble: { dir: -1 | 1, startedAt: number } | undefined
  let dir: -1 | 1 = 1
  let phase = 0
  let loop = false
  let pace: WalkPace = 'usual'
  let speed = 0
  /** The walk has the say over the direction that she shows: from its start until she has turned back. */
  let active = false
  let notch = 0
  let restNotch = 0
  let notchAt = Number.NEGATIVE_INFINITY
  /** The direction of `notch` was not on the screen when it was looked at last. */
  let late = false
  let settleUntil = Number.NEGATIVE_INFINITY
  /** When she reached her side in this walk. */
  let sideAt: number | undefined
  /** How far she is into her lean, from -1 to the left to 1 to the right. */
  let leaning = 0
  let lastAt: number | undefined

  const target = (): number => walk ? walk.dir * notchOf(WALK_VIEW.yawDeg) : restNotch

  /** The walk ends. `steady`: she stopped by herself, so her body wobbles a little. */
  function stop(nowMs: number, steady: boolean): void {
    if (!walk)
      return
    wobble = steady && !options.reducedMotion ? { dir: walk.dir, startedAt: nowMs } : undefined
    walk = undefined
    speed = 0
    // A walk that comes to its end has both feet together. One that is cut short turns back at once.
    settleUntil = phase === 0 ? nowMs + WALK_VIEW.settleMs : nowMs
  }

  /** Takes the turn one direction further when it is time. */
  function turn(nowMs: number, shownYawDeg: number | undefined): void {
    const there = shownYawDeg === undefined || shownYawDeg === notch * WALK_VIEW.turnStepDeg
    const waited = nowMs - notchAt >= WALK_VIEW.turnWaitMs
    if (!there && !waited) {
      late = true
      return
    }
    // A direction that was slow to show is held from when it showed.
    if (late && there && !waited)
      notchAt = nowMs
    late = false
    const goal = target()
    const held = nowMs - notchAt >= WALK_VIEW.turnHoldMs
    if (notch !== goal) {
      if (held && (walk || nowMs >= settleUntil)) {
        notch += Math.sign(goal - notch)
        notchAt = nowMs
      }
    }
    else if (!walk && held && nowMs >= settleUntil) {
      active = false
    }
    if (walk && notch === target())
      sideAt ??= nowMs
  }

  return {
    get walking(): boolean {
      return walk !== undefined
    },
    /** She is on her way to her side, or back from it. */
    get turning(): boolean {
      const now = lastAt ?? 0
      const settling = !walk && now < settleUntil
      // A change that is slow to show is still one of the turn, and as quick.
      return active && (notch !== target() || settling || late || now - notchAt < WALK_VIEW.turnHoldMs)
    },
    /** The wobble still moves her. */
    get wobbling(): boolean {
      return wobble !== undefined
    },
    /** What the body says about the walk. `fromYawDeg` is the direction that she shows as a walk begins. */
    set(nextDir: -1 | 1, nextPhase: number, nextSpeed: number, nowMs: number, more: { loop?: boolean, pace?: WalkPace, fromYawDeg?: number } = {}): void {
      if (!walk || walk.dir !== nextDir) {
        if (!active) {
          notch = notchOf(more.fromYawDeg ?? 0)
          notchAt = Number.NEGATIVE_INFINITY
        }
        walk = { dir: nextDir, startedAt: nowMs }
        active = true
        sideAt = undefined
      }
      wobble = undefined
      dir = nextDir
      phase = nextPhase
      loop = more.loop ?? false
      pace = more.pace ?? 'usual'
      speed = nextSpeed
    },
    stop,
    /** The turn back ends now, at the direction that she turns back to: something needs her front at once. */
    finish(nowMs: number): void {
      if (walk || !active)
        return
      notch = restNotch
      notchAt = nowMs
      settleUntil = nowMs
      late = false
    },
    /** The turn ends where it is: she left her feet, or something else needs her front now. */
    drop(): void {
      walk = undefined
      wobble = undefined
      active = false
      speed = 0
    },
    /** Her side is off the screen, or stays on it for something else: the step goes back to both feet together. */
    rest(): void {
      if (walk)
        return
      phase = 0
      loop = false
    },
    /**
     * `shownYawDeg` is the standing direction on the screen, if one is. `restYawDeg` is the direction that she
     * turns back to.
     */
    step(nowMs: number, shownYawDeg?: number, restYawDeg = 0): Readonly<WalkLook> {
      const elapsed = lastAt === undefined ? 0 : Math.max(0, Math.min(100, nowMs - lastAt))
      lastAt = Math.max(lastAt ?? nowMs, nowMs)
      restNotch = notchOf(restYawDeg)
      if (active)
        turn(nowMs, shownYawDeg)

      let tilt = 0
      if (wobble) {
        const t = nowMs - wobble.startedAt
        if (t >= WALK_VIEW.wobbleMs)
          wobble = undefined
        else
          tilt = wobble.dir * WALK_VIEW.wobbleDeg * Math.sin(2 * Math.PI * t / WALK_VIEW.wobblePeriodMs) * (1 - t / WALK_VIEW.wobbleMs) ** 2
      }

      const share = options.reducedMotion ? 0 : 1
      const size = WALK_VIEW.gaitSize[pace] * share
      const onSide = walk !== undefined && notch === target()
      const leanTo = onSide ? walk!.dir : 0
      const most = elapsed / WALK_VIEW.leanMs
      leaning += Math.max(-most, Math.min(most, leanTo - leaning))

      let weight = 0
      if (walk && sideAt !== undefined) {
        const from = sideAt + WALK_VIEW.shiftAfterMs
        const span = walk.startedAt + WALK_VIEW.leadMs - from
        const u = span > 0 ? (nowMs - from) / span : 1
        weight = u > 0 && u < 1 ? walk.dir * Math.sin(Math.PI * u) * share : 0
      }

      // Low where a foot comes down and high where she stands on one, as the art has it.
      const bob = bobShare(phase, loop) * size
      // Once on each step, so that the two steps of a cycle are the same.
      const swing = Math.sin(4 * Math.PI * phase)
      const rock = WALK_VIEW.sway * swing * size * dir
      const bendOfPx = leaning * size / WALK_VIEW.headPxPerBendDeg
      const shownNotch = walk || (active && notch !== restNotch)
      return {
        yawDeg: shownNotch ? notch * WALK_VIEW.turnStepDeg : undefined,
        phase,
        loop,
        weight,
        bodyY: WALK_VIEW.bounce * Math.cos(4 * Math.PI * phase) * bob,
        bodyZ: rock,
        headY: WALK_VIEW.headBounce * Math.cos(4 * Math.PI * (phase - WALK_VIEW.headLag)) * bob,
        headZ: -WALK_VIEW.headCounter * rock,
        lean: leaning * WALK_VIEW.lean * size,
        bend: (WALK_VIEW.leanHeadPx + WALK_VIEW.stepHeadPx * swing) * bendOfPx,
        bendBase: WALK_VIEW.leanHeadPx * bendOfPx,
        tilt,
        speed,
        walking: walk !== undefined,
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

/**
 * The move of her upper body. It goes before the physics, so that the hair and the skirt follow it. `side` is
 * whether the model is one of her two sides: only there do the steps move her, and elsewhere only the lean that
 * is left.
 */
export function writeWalkBody(core: WalkCore, look: Readonly<WalkLook>, side: boolean): void {
  const added = [
    ['ParamBodyAngleY', side ? look.bodyY : 0],
    ['ParamBodyAngleZ', look.lean + (side ? look.bodyZ : 0)],
    ['ParamAngleY', side ? look.headY : 0],
    ['ParamAngleZ', side ? look.headZ : 0],
  ] as const
  for (const [id, value] of added) {
    if (value !== 0 && has(core, id))
      core.addParameterValueById(id, value)
  }
}

/** The frame of the step and the weight, for the models that have them. It goes after the physics. */
export function writeWalkStep(core: WalkCore, look: Readonly<WalkLook>): void {
  if (has(core, 'ParamWalkPhase'))
    core.setParameterValueById('ParamWalkPhase', look.phase)
  if (has(core, 'ParamWalkLoop'))
    core.setParameterValueById('ParamWalkLoop', look.loop ? 1 : 0)
  if (look.walking && has(core, 'ParamWeightShift'))
    core.setParameterValueById('ParamWeightShift', look.weight)
}
