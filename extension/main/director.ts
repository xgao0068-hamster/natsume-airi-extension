/**
 * Decides what she does and when: it picks a candidate of the trigger table, holds the priority, reads
 * what her body does from the motion states, and fills the idle time with small actions. It sends
 * nothing by itself. The main layer gives it the way to the stage.
 */

import type { ActionName, FaceName, SymbolName, TriggerName } from '../shared'
import type { Clock, Point, TimerHandle } from './ports'
import type { Performance, Priority } from './triggers'

import { ACTION_MS, FACE_HOLD_DEFAULT_MS, HEAVY_FALL_SPEED, THROW_SPEED } from '../shared'
import { RubDetector, ShakeDetector } from './gestures'
import { IDLE_BLINKS, IDLE_BORED, IDLE_NIGHT, IDLE_SITTING, IDLE_STANDING, PRIORITY, RUB_HOLD_MS, TRIGGERS } from './triggers'

export interface DirectorStage {
  face: (name: FaceName | 'neutral', options?: { intensity?: number, holdMs?: number, idle?: boolean, symbols?: boolean }) => void
  action: (name: ActionName, idle: boolean) => void
  gaze: (x: number, y: number, durationMs: number) => void
  /** One comic mark, with no face. */
  mark: (name: SymbolName) => void
  /** The face and the action end. */
  stop: () => void
}

export interface DirectorOptions {
  clock: Clock
  stage: DirectorStage
  /** True while she is quiet, hidden, in a game, or in do-not-disturb: she does nothing then. */
  calm: () => boolean
  random: () => number
  /** The hour of the local time, from 0 to 23. */
  hour: () => number
  /** Where the pointer is from her head, from -1 to 1 with `y` up, or `undefined` when it cannot be read. */
  cursor?: () => Point | undefined
  /** Runs a timer callback in the guard of the main layer. */
  guard?: (name: string, callback: () => void) => () => void
}

export type BodyState = 'standing' | 'held' | 'sitting' | 'air' | 'landing'

/** A hit that the body reports: on the ground, a side, or the top of the screen, with the speed just before it. */
export interface Impact {
  kind: 'land' | 'wall' | 'ceiling'
  vx: number
  vy: number
}

/** Taps on the head within this time of each other count as one row. */
export const TAP_STREAK_GAP_MS = 4000
/** The lifts within this time count for the third one. */
export const LIFT_WINDOW_MS = 60_000
/** A speed up in the air above this is a rise, and a speed down above the next one a long fall, in points per second. */
export const RISE_SPEED = 250
export const FALL_SPEED = 900
/** What she does after a landing from the air comes this long after it, when the body has stood up. */
export const AFTER_LIGHT_MS = 600
export const AFTER_HEAVY_MS = 1400
/** This many throws within this time, and she has had enough. */
export const THROWS_TOO_MANY = 3
export const THROW_WINDOW_MS = 20_000
/** The same desktop event again within this time is one event that came by two ways. */
export const REPEAT_WINDOW_MS = 1000
/** The body reports the fall from a window, and one time in three also a line for it. They are one event. */
const ONE_FALL: readonly TriggerName[] = ['windowClosed', 'shakenOff']
/** After this time without your hand on her, she is also lost in thought. */
export const BORED_AFTER_MS = 150_000
/** The longest time that a face alone keeps a lower one away. */
const FACE_BLOCK_MS = 3000
/** After a hit in the air, the rise and the fall do not take over for this long. */
const BUMP_HOLD_MS = 700
/** While a rub goes on, the face is renewed at most this often. */
const RUB_RENEW_MS = 800

const FIDGET_MIN_MS = 9000
const FIDGET_SPREAD_MS = 11_000
const BLINK_MIN_MS = 3000
const BLINK_SPREAD_MS = 4000
const GAZE_MIN_MS = 20_000
const GAZE_SPREAD_MS = 25_000

export class Director {
  private current: { priority: Priority, until: number } | undefined
  private readonly lastPick = new Map<TriggerName, number>()
  private readonly lastRun = new Map<TriggerName, number>()
  private body: BodyState = 'standing'
  private airPhase: 'rise' | 'fall' | undefined
  private maxFall = 0
  private bumpUntil = Number.NEGATIVE_INFINITY
  private shaken = false
  private dizzyUntil = Number.NEGATIVE_INFINITY
  private lifts: number[] = []
  private throws: number[] = []
  private readonly shake = new ShakeDetector()
  private readonly rubs = new RubDetector()
  private rubbing: { performance: Performance, at: number, sentAt: number } | undefined
  private headTaps = 0
  private lastHeadTap = Number.NEGATIVE_INFINITY
  private lastActivity: number
  private lastFidget: Performance | undefined
  private speaking = false
  private readonly timers = new Map<'fidget' | 'blink' | 'gaze', TimerHandle>()
  /** The reaction that waits for her to stand after a landing. */
  private after: TimerHandle | undefined
  private running = false

  constructor(private readonly options: DirectorOptions) {
    this.lastActivity = options.clock.now()
  }

  /** Starts the small actions of the idle time. */
  start(): void {
    if (this.running)
      return
    this.running = true
    this.lastActivity = this.options.clock.now()
    this.schedule('fidget', FIDGET_MIN_MS, FIDGET_SPREAD_MS, () => this.fidget())
    this.schedule('blink', BLINK_MIN_MS, BLINK_SPREAD_MS, () => this.blink())
    this.schedule('gaze', GAZE_MIN_MS, GAZE_SPREAD_MS, () => this.glance())
  }

  dispose(): void {
    this.running = false
    this.forgetAfter()
    for (const timer of this.timers.values())
      this.options.clock.clearTimeout(timer)
    this.timers.clear()
  }

  /** Quiet or hidden: what runs ends now. */
  stop(): void {
    this.current = undefined
    this.rubbing = undefined
    this.forgetAfter()
    this.options.stage.stop()
  }

  /** A new page: the body is on the ground and nothing runs. */
  reset(): void {
    this.current = undefined
    this.rubbing = undefined
    this.forgetAfter()
    this.body = 'standing'
    this.shaken = false
    this.dizzyUntil = Number.NEGATIVE_INFINITY
    this.bumpUntil = Number.NEGATIVE_INFINITY
  }

  setSpeaking(speaking: boolean): void {
    this.speaking = speaking
  }

  private get aloft(): boolean {
    return this.body === 'held' || this.body === 'air'
  }

  /** Does one thing now, when nothing of a higher priority holds her. It returns whether it did. */
  play(performance: Performance, priority: Priority): boolean {
    const now = this.options.clock.now()
    if (this.options.calm() || (this.aloft && priority < PRIORITY.body))
      return false
    if (this.current && now < this.current.until && priority < this.current.priority)
      return false
    const idle = priority === PRIORITY.idle
    if (performance.face !== undefined) {
      this.options.stage.face(performance.face, {
        ...(performance.intensity === undefined ? {} : { intensity: performance.intensity }),
        ...(performance.holdMs === undefined ? {} : { holdMs: performance.holdMs }),
        ...(idle ? { idle } : {}),
        ...(performance.plain ? { symbols: false } : {}),
      })
    }
    if (performance.action !== undefined)
      this.options.stage.action(performance.action, idle)
    if (performance.mark !== undefined)
      this.options.stage.mark(performance.mark)
    const faceMs = performance.face === undefined ? 0 : Math.min(performance.holdMs ?? FACE_HOLD_DEFAULT_MS, FACE_BLOCK_MS)
    const actionMs = performance.action === undefined ? 0 : ACTION_MS[performance.action]
    this.current = { priority, until: now + Math.max(faceMs, actionMs) }
    return true
  }

  /** A candidate of a trigger, never the one of the time before. */
  private pick(name: TriggerName): number {
    const last = this.lastPick.get(name)
    const pool = TRIGGERS[name].candidates.map((_, index) => index).filter(index => index !== last)
    return pool[Math.min(pool.length - 1, Math.floor(this.options.random() * pool.length))]!
  }

  trigger(name: TriggerName): boolean {
    const now = this.options.clock.now()
    const { priority, candidates } = TRIGGERS[name]
    const before = this.lastRun.get(name)
    const once = priority === PRIORITY.desktop || ONE_FALL.includes(name)
    if (once && before !== undefined && now - before < REPEAT_WINDOW_MS)
      return false
    const index = this.pick(name)
    if (!this.play(candidates[index]!, priority))
      return false
    this.lastPick.set(name, index)
    this.lastRun.set(name, now)
    return true
  }

  // ---------------------------------------------------------------------------
  // Your hand
  // ---------------------------------------------------------------------------

  tapHead(): void {
    const now = this.options.clock.now()
    this.lastActivity = now
    this.headTaps = now - this.lastHeadTap <= TAP_STREAK_GAP_MS ? this.headTaps + 1 : 1
    this.lastHeadTap = now
    this.trigger(this.headTaps >= 5 ? 'tapStreak5' : this.headTaps >= 3 ? 'tapStreak3' : 'tapHead')
  }

  tapBody(): void {
    this.lastActivity = this.options.clock.now()
    this.headTaps = 0
    this.trigger('tapBody')
  }

  /** One place of the pointer over the window, with no button down. */
  pointer(point: Point, onHead: boolean): void {
    const now = this.options.clock.now()
    if (!this.rubs.push(point, onHead, now) || this.aloft)
      return
    this.lastActivity = now
    const rubbing = this.rubbing
    if (rubbing && now - rubbing.at < RUB_HOLD_MS) {
      rubbing.at = now
      if (now - rubbing.sentAt >= RUB_RENEW_MS && rubbing.performance.face !== undefined
        && this.play({ face: rubbing.performance.face, holdMs: RUB_HOLD_MS }, PRIORITY.user))
        rubbing.sentAt = now
      return
    }
    if (this.trigger('rub'))
      this.rubbing = { performance: TRIGGERS.rub.candidates[this.lastPick.get('rub')!]!, at: now, sentAt: now }
  }

  // ---------------------------------------------------------------------------
  // Her body
  // ---------------------------------------------------------------------------

  /** A face of a held or thrown body ends. While she is still dizzy, the dizzy face goes on instead. */
  private landed(): void {
    this.current = undefined
    if (this.shaken) {
      this.shaken = false
      if (this.trigger('stillDizzy'))
        this.dizzyUntil = this.options.clock.now() + 4000
      else
        this.options.stage.face('neutral')
      return
    }
    if (this.options.clock.now() >= this.dizzyUntil && !this.options.calm())
      this.options.stage.face('neutral')
  }

  /** The motion state of the body. `vx` and `vy` are the speed of the pointer while held, and of the body in the air. */
  motion(state: BodyState, vx = 0, vy = 0, impact?: Impact): void {
    const now = this.options.clock.now()
    const before = this.body
    switch (state) {
      case 'held': {
        this.lastActivity = now
        this.body = 'held'
        if (before !== 'held') {
          this.forgetAfter()
          this.shake.reset()
          this.shaken = false
          this.lifts = [...this.lifts.filter(at => now - at < LIFT_WINDOW_MS), now]
          this.trigger(this.lifts.length >= 3 ? 'liftedAgain' : 'lifted')
        }
        else if (!this.shaken && this.shake.push(vx, now)) {
          this.shaken = this.trigger('shaken')
        }
        return
      }
      case 'air': {
        let thrown = false
        if (before !== 'air') {
          this.forgetAfter()
          this.airPhase = undefined
          this.maxFall = 0
          this.body = 'air'
          if (before === 'held') {
            this.landed()
            thrown = Math.hypot(vx, vy) >= THROW_SPEED
            if (thrown)
              this.throws = [...this.throws.filter(at => now - at < THROW_WINDOW_MS), now]
          }
        }
        this.maxFall = Math.max(this.maxFall, vy)
        if (now < this.dizzyUntil)
          return
        if (impact && impact.kind !== 'land' && this.trigger('bump'))
          this.bumpUntil = now + BUMP_HOLD_MS
        if (now < this.bumpUntil)
          return
        // A throw to the side or downward surprises her too.
        if ((vy < -RISE_SPEED || (thrown && vy <= FALL_SPEED)) && this.airPhase !== 'rise') {
          this.airPhase = 'rise'
          this.trigger('airRise')
        }
        else if (vy > FALL_SPEED && this.airPhase !== 'fall') {
          this.airPhase = 'fall'
          this.trigger('airFall')
        }
        return
      }
      case 'landing': {
        const heavy = Math.max(this.maxFall, impact?.kind === 'land' ? impact.vy : 0) >= HEAVY_FALL_SPEED
        this.maxFall = 0
        this.body = 'standing'
        if (before === 'held' || before === 'air')
          this.landed()
        // A dizzy one keeps her dizzy face. Only the dust is added. The stage moves her body.
        if (now < this.dizzyUntil)
          this.play({ mark: 'dust' }, PRIORITY.body)
        else if (this.trigger(heavy ? 'landHeavy' : 'landLight') && before === 'air')
          this.reactAfter(heavy)
        return
      }
      case 'sitting': {
        this.body = 'sitting'
        if (before === 'held' || before === 'air')
          this.landed()
        if (before !== 'sitting')
          this.trigger('sitDown')
        return
      }
      case 'standing': {
        this.body = 'standing'
        if (before === 'held' || before === 'air')
          this.landed()
      }
    }
  }

  private forgetAfter(): void {
    if (this.after !== undefined)
      this.options.clock.clearTimeout(this.after)
    this.after = undefined
  }

  /** How she takes a throw, once she stands again: by how hard she landed, and how often she was thrown. */
  private reactAfter(heavy: boolean): void {
    this.forgetAfter()
    const callback = (): void => {
      this.after = undefined
      const now = this.options.clock.now()
      const tooMany = this.throws.filter(at => now - at < THROW_WINDOW_MS).length >= THROWS_TOO_MANY
      this.trigger(tooMany ? 'thrownAgain' : heavy ? 'thrownHeavy' : 'thrownLight')
    }
    this.after = this.options.clock.setTimeout(
      this.options.guard?.('after-landing', callback) ?? callback,
      heavy ? AFTER_HEAVY_MS : AFTER_LIGHT_MS,
    )
  }

  // ---------------------------------------------------------------------------
  // The idle time
  // ---------------------------------------------------------------------------

  private schedule(name: 'fidget' | 'blink' | 'gaze', min: number, spread: number, run: () => void): void {
    if (!this.running)
      return
    const callback = (): void => {
      this.timers.delete(name)
      if (!this.running)
        return
      run()
      this.schedule(name, min, spread, run)
    }
    this.timers.set(name, this.options.clock.setTimeout(
      this.options.guard?.(`idle-${name}`, callback) ?? callback,
      Math.round(min + this.options.random() * spread),
    ))
  }

  private get resting(): boolean {
    return !this.options.calm() && !this.speaking && !this.aloft
      && !(this.current && this.options.clock.now() < this.current.until)
  }

  private fidget(): void {
    if (!this.resting)
      return
    const base = this.body === 'sitting' ? IDLE_SITTING : IDLE_STANDING
    const hour = this.options.hour()
    const night = hour >= 23 || hour < 6
    const bored = this.options.clock.now() - this.lastActivity >= BORED_AFTER_MS
    // The sleepy and the bored ones are listed more than once, so they come often.
    const pool = [
      ...base,
      ...(night ? [...IDLE_NIGHT, ...IDLE_NIGHT, ...IDLE_NIGHT] : []),
      ...(bored ? [...IDLE_BORED, ...IDLE_BORED] : []),
    ].filter(item => item.face !== this.lastFidget?.face || item.action !== this.lastFidget?.action)
    const next = pool[Math.min(pool.length - 1, Math.floor(this.options.random() * pool.length))]!
    if (this.play(next, PRIORITY.idle))
      this.lastFidget = next
  }

  /** A blink runs beside the other actions, so it takes no priority. */
  private blink(): void {
    if (this.options.calm() || this.aloft)
      return
    const index = Math.min(IDLE_BLINKS.length - 1, Math.floor(this.options.random() * IDLE_BLINKS.length))
    this.options.stage.action(IDLE_BLINKS[index]!, true)
  }

  /** Now and then she looks toward the pointer for a moment. */
  private glance(): void {
    if (!this.resting)
      return
    const place = this.options.cursor?.()
    if (place)
      this.options.stage.gaze(place.x, place.y, Math.round(1200 + this.options.random() * 1800))
  }
}
