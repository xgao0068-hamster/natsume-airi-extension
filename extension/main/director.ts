/**
 * Decides what she does and when: it picks a candidate of the trigger table, holds the priority, and reads
 * what her body does from the motion states. What she does with herself is in `life/`. It sends nothing
 * by itself. The main layer gives it the way to the stage.
 */

import type { ActionName, FaceName, SymbolName, TriggerName } from '../shared'
import type { ActionPlayAs, PreviewSpeed } from '../shared/performances'
import type { Activity } from '../settings/apply'
import type { IdleState } from './life/away'
import type { PetPart } from './life/petting'
import type { Scene } from './life/scenes'
import type { Clock, Point, TimerHandle } from './ports'
import type { Performance, Priority } from './triggers'

import { ACTION_MS, FACE_HOLD_DEFAULT_MS, HEAVY_FALL_SPEED, THROW_SPEED } from '../shared'
import { isCute } from '../shared/performances'
import { withoutRepeat } from './drawn-face-triggers'
import { RubDetector, ShakeDetector } from './gestures'
import { CutePacing, olderAction } from './life/cute'
import { Fading, FADING } from './life/fading'
import { Life } from './life/life'
import { Petting } from './life/petting'
import { IDLE_BLINKS, PRIORITY, RUB_HOLD_MS, TRIGGERS } from './triggers'

export interface DirectorStage {
  face: (name: FaceName | 'neutral', options?: { intensity?: number, holdMs?: number, idle?: boolean, symbols?: boolean }) => void
  action: (name: ActionName, idle: boolean, as?: ActionPlayAs) => void
  /** The action of this name ends before its time, when it still plays. */
  end?: (name: ActionName) => void
  gaze: (x: number, y: number, durationMs: number, eyesOnly?: boolean) => void
  /** The direction of her body, in degrees. 0 is the front. */
  facing: (degrees: number) => void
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
  /** The same for what she does with osu!: the game itself does not count. */
  calmInGame?: () => boolean
  fullscreen?: () => boolean
  /** osu! is in front and she keeps you company: she blinks, although a game keeps her calm. */
  company?: () => boolean
  /** A song plays: no scene of her own and no nap. */
  listening?: () => boolean
  random: () => number
  /** The hour of the local time, from 0 to 23. */
  hour: () => number
  /** Where the pointer is from her head, from -1 to 1 with `y` up, or `undefined` when it cannot be read. */
  cursor?: () => Point | undefined
  /** The same in points, for the distances of the watch. */
  pointer?: () => Point | undefined
  /** How long the system has been idle. Without it she never takes you to be away. */
  idle?: () => IdleState | undefined
  /** She is on a trip to another place, or about to leave. */
  travelling?: () => boolean
  /** A rub over her head began. */
  rubbed?: () => void
  /** A meeting that does not make her quiet: no cute pose then. */
  meeting?: () => boolean
  /** The time of day in milliseconds. */
  wall?: () => number
  /** Runs a timer callback in the guard of the main layer. */
  guard?: (name: string, callback: () => void) => () => void
  /** Something takes her from the preview. The one who plays it stops it, and calls `endPreview`. */
  previewBroken?: (why: string) => void
}

export type BodyState = 'standing' | 'held' | 'sitting' | 'air' | 'landing'

/** A hit that the body reports: on the ground, a side, or the top of the screen, with the speed just before it. */
export interface Impact {
  kind: 'land' | 'wall' | 'ceiling'
  vx: number
  vy: number
}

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
/** The longest time that a face alone keeps a lower one away. */
const FACE_BLOCK_MS = 3000
/** After a hit in the air, the rise and the fall do not take over for this long. */
const BUMP_HOLD_MS = 700
/** While a rub goes on, the face is renewed at most this often. */
const RUB_RENEW_MS = 800

/** After a window went from under her feet, she looks up at where it was, when she lands within this time. */
const LEDGE_MEMORY_MS = 8000
const BLINK_MIN_MS = 3000
const BLINK_SPREAD_MS = 4000
const GAZE_MIN_MS = 20_000
const GAZE_SPREAD_MS = 25_000
/** The looks of her own, and none of the last two comes again (PRO-1285). */
const GLANCES = ['pointer', 'left', 'right', 'down'] as const
type Glance = (typeof GLANCES)[number]
/** A look that is not toward the pointer is short and near, and her head goes with every third one. */
const SHORT_GLANCE = { minMs: 420, spreadMs: 480, reach: 0.13, reachSpread: 0.11, down: -0.25, headEvery: 3 }

/** What she does at the first greeting of a morning. */
export const MORNING_GREETING: Performance = Object.freeze({ face: 'sleepy', action: 'rubEye' })

export class Director {
  private current: { priority: Priority, until: number } | undefined
  private readonly lastPick = new Map<TriggerName, number>()
  /** The last face that a performance showed. */
  private lastFace: FaceName | undefined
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
  private rubbedAt = Number.NEGATIVE_INFINITY
  private readonly petting = new Petting()
  private readonly fading = new Fading()
  private readonly life: Life
  private readonly cute = new CutePacing()
  /** The way to the stage, which counts the cute poses that go there. */
  private readonly stage: DirectorStage
  /** She was thrown, and has not landed yet. */
  private inThrow = false
  private ledgeAt = Number.NEGATIVE_INFINITY
  /** When someone was with her last. The scenes and the evening sky go by it. */
  private attendedAt: number
  private speaking = false
  /** The preview of the settings has her: she does nothing of her own, and nothing of the desktop moves her. */
  private previewing = false
  /** The preview itself asks now. */
  private ownPreview = false
  private readonly glanced: Glance[] = []
  private shortGlances = 0
  private lastBlink: ActionName | undefined
  private readonly timers = new Map<'blink' | 'gaze', TimerHandle>()
  /** The reaction that waits for her to stand after a landing. */
  private after: TimerHandle | undefined
  private running = false

  constructor(private readonly options: DirectorOptions) {
    this.attendedAt = options.clock.now()
    // Everything but `action` is looked up on the given object at the time of the call.
    this.stage = Object.create(options.stage, {
      action: {
        value: (name: ActionName, idle: boolean, as?: ActionPlayAs) => {
          if (as) {
            // Your look at a pose does not count for how often she does it by herself.
            options.stage.action(name, idle, as)
            return
          }
          this.cute.count(name, this.wall(), options.hour())
          options.stage.action(name, idle)
        },
      },
    }) as DirectorStage
    this.life = new Life({
      clock: options.clock,
      guard: (name, callback) => options.guard?.(name, callback) ?? callback,
      stage: this.stage,
      cute: this.cute,
      meeting: () => options.meeting?.() === true,
      random: options.random,
      hour: options.hour,
      wall: () => this.wall(),
      posture: () => this.body === 'landing' ? 'standing' : this.body,
      calm: options.calm,
      fullscreen: options.fullscreen,
      speaking: () => this.speaking,
      reacting: () => this.reacting,
      attendedAt: () => this.attendedAt,
      greet: () => void this.trigger('greet'),
      pointer: () => options.pointer?.(),
      idle: () => options.idle?.(),
      travelling: () => options.travelling?.() ?? false,
      listening: () => options.listening?.() ?? false,
    })
  }

  private wall(): number {
    return this.options.wall?.() ?? Date.now()
  }

  /** What she does by herself or for an event: a cute pose that is not to be done now gives way to its older action. */
  private paced(performance: Performance): Performance {
    const { action } = performance
    if (action === undefined || !isCute(action)
      || (this.options.meeting?.() !== true && this.cute.ready(action, this.wall())))
      return performance
    return { ...performance, action: olderAction(action) }
  }

  setActivity(activity: Activity): void {
    this.life.setActivity(activity)
  }

  /** Her energy, from 0 to 100. */
  get energy(): number {
    return this.life.energyLevel
  }

  /** She speaks, or a reaction runs or is about to. */
  get engaged(): boolean {
    return this.speaking || this.reacting || this.previewing
  }

  /** When someone was with her last, on the clock. */
  get lastAttended(): number {
    return this.attendedAt
  }

  /** She is about to go somewhere by herself. */
  depart(): void {
    this.breakPreview('她要去别处')
    this.life.depart()
  }

  /** The direction that she is turned to, in degrees. 0 is the front. */
  get facing(): number {
    return this.life.facing
  }

  /** Turns her by hand, for a while. */
  holdFacing(degrees: number): void {
    this.breakPreview('让她转身了')
    this.life.holdFacing(degrees)
  }

  /** You called for her: what she does of her own ends, and she faces the front. */
  summoned(): void {
    this.breakPreview('你在叫她')
    this.attend()
    this.forgetAfter()
    this.life.summoned()
  }

  /** Starts the small actions of the idle time. */
  start(): void {
    if (this.running)
      return
    this.running = true
    this.attend()
    this.life.start()
    this.schedule('blink', BLINK_MIN_MS, BLINK_SPREAD_MS, () => this.blink())
    this.schedule('gaze', GAZE_MIN_MS, GAZE_SPREAD_MS, () => this.glance())
  }

  dispose(): void {
    this.running = false
    this.life.dispose()
    this.forgetAfter()
    for (const timer of this.timers.values())
      this.options.clock.clearTimeout(timer)
    this.timers.clear()
  }

  /** Quiet or hidden: what runs ends now. */
  stop(): void {
    this.current = undefined
    this.rubbing = undefined
    this.inThrow = false
    this.forgetAfter()
    this.life.cancel()
    this.stage.stop()
  }

  /** A new page: the body is on the ground and nothing runs. */
  reset(): void {
    this.current = undefined
    this.rubbing = undefined
    this.forgetAfter()
    this.body = 'standing'
    this.shaken = false
    this.inThrow = false
    this.dizzyUntil = Number.NEGATIVE_INFINITY
    this.bumpUntil = Number.NEGATIVE_INFINITY
    this.life.reset()
  }

  /** Someone is with her now: a talk goes on, or her words are shown. */
  attend(): void {
    this.attendedAt = this.options.clock.now()
  }

  setSpeaking(speaking: boolean): void {
    if (speaking || this.speaking)
      this.attend()
    const began = speaking && !this.speaking
    this.speaking = speaking
    if (began)
      this.life.spoke()
  }

  /** The screen is unlocked, and she is back on the Dock edge. */
  unlocked(): void {
    this.breakPreview('刚解锁')
    this.life.unlocked()
  }

  /** The scene of her own that runs, by name. */
  get scene(): string | undefined {
    return this.life.running
  }

  /** Plays one scene of her own by its name, for the preview. */
  playScene(name: string): boolean {
    return this.life.play(name)
  }

  /**
   * The preview takes her: what runs ends, and until `endPreview` she does nothing of her own. Your hand and
   * what her body does still come through, and end the preview (`previewBroken`).
   */
  beginPreview(): void {
    this.stop()
    this.previewing = true
    this.life.beginPreview()
  }

  /** A face or an action of the preview: the way of `play`, also while she is quiet. It makes no sound. */
  previewPlay(performance: Performance): void {
    this.ownPreview = true
    try {
      this.play(performance, PRIORITY.user, true)
    }
    finally {
      this.ownPreview = false
    }
  }

  previewScene(scene: Scene, speed: PreviewSpeed): void {
    this.life.previewScene(scene, speed)
  }

  /** What the preview shows ends now. */
  cutPreview(): void {
    this.stage.stop()
  }

  endPreview(): void {
    if (!this.previewing)
      return
    this.previewing = false
    this.current = undefined
    this.life.endPreview()
  }

  private breakPreview(why: string): void {
    if (this.previewing)
      this.options.previewBroken?.(why)
  }

  /** The window under her feet is gone, and she has not fallen yet. */
  ledgeGone(): void {
    if (this.aloft || !this.play({ face: 'surprised', action: 'lookDown' }, PRIORITY.body))
      return
    this.stage.gaze(0, -1, 900)
    this.ledgeAt = this.options.clock.now()
  }

  private get reacting(): boolean {
    return this.after !== undefined || (this.current !== undefined && this.options.clock.now() < this.current.until)
  }

  private get aloft(): boolean {
    return this.body === 'held' || this.body === 'air'
  }

  /**
   * Does one thing now, when nothing of a higher priority holds her. It returns whether it did. A reaction
   * to the desktop or to a talk that she shows counts as someone being with her. With `evenQuiet` it is done
   * while she is quiet too: the caller has seen that she may be seen.
   */
  play(performance: Performance, priority: Priority, evenQuiet = false): boolean {
    const played = this.perform(performance, priority, evenQuiet)
    if (played && priority === PRIORITY.desktop)
      this.attend()
    return played
  }

  /**
   * One thing that she does with a song or with osu!. It never covers what was done to her. `inGame`: it is
   * for osu!, which keeps her calm for everything else.
   */
  accompany(performance: Performance, inGame: boolean): boolean {
    return this.perform(this.paced(performance), inGame ? PRIORITY.desktop : PRIORITY.idle, false, inGame)
  }

  /** `evenQuiet` and `inGame` are two openings of their own. Neither one widens the other. */
  private perform(performance: Performance, priority: Priority, evenQuiet = false, inGame = false): boolean {
    const now = this.options.clock.now()
    const calm = inGame ? this.options.calmInGame?.() ?? this.options.calm() : this.options.calm()
    if ((!evenQuiet && calm) || (this.aloft && priority < PRIORITY.body))
      return false
    if (this.current && now < this.current.until && priority < this.current.priority)
      return false
    // The preview has her. What you do takes her back, and the rest waits.
    if (this.previewing && !this.ownPreview) {
      if (priority < PRIORITY.user)
        return false
      this.breakPreview('让给了她的反应')
    }
    const idle = priority === PRIORITY.idle
    if (performance.face !== undefined) {
      this.lastFace = performance.face
      this.stage.face(performance.face, {
        ...(performance.intensity === undefined ? {} : { intensity: performance.intensity }),
        ...(performance.holdMs === undefined ? {} : { holdMs: performance.holdMs }),
        ...(idle ? { idle } : {}),
        ...(performance.plain ? { symbols: false } : {}),
      })
    }
    if (performance.action !== undefined)
      this.stage.action(performance.action, idle, performance.as)
    if (performance.mark !== undefined)
      this.stage.mark(performance.mark)
    const faceMs = performance.face === undefined ? 0 : Math.min(performance.holdMs ?? FACE_HOLD_DEFAULT_MS, FACE_BLOCK_MS)
    const actionMs = performance.action === undefined ? 0 : ACTION_MS[performance.action] / (performance.as?.rate ?? 1)
    this.current = { priority, until: now + Math.max(faceMs, actionMs) }
    if (!idle)
      this.life.interrupt(this.current.until)
    return true
  }

  /** A candidate of a trigger, never the one of the time before. */
  private pick(name: TriggerName): number {
    const last = this.lastPick.get(name)
    const { candidates } = TRIGGERS[name]
    const others = candidates.map((_, index) => index).filter(index => index !== last)
    const pool = withoutRepeat(others, index => candidates[index]!.face, this.lastFace)
    return pool[Math.min(pool.length - 1, Math.floor(this.options.random() * pool.length))]!
  }

  trigger(name: TriggerName): boolean {
    const now = this.options.clock.now()
    const { priority, candidates } = TRIGGERS[name]
    if (this.previewing && priority < PRIORITY.user)
      return false
    const before = this.lastRun.get(name)
    const once = priority === PRIORITY.desktop || ONE_FALL.includes(name)
    if (once && before !== undefined && now - before < REPEAT_WINDOW_MS)
      return false
    if (name === 'greet' && this.life.absorbsGreeting())
      return false
    const strength = FADING.has(name) ? this.fading.strength(name, now) : 'full'
    if (strength !== 'full') {
      if (!this.faded(strength))
        return false
      this.fading.count(name, now)
      this.lastRun.set(name, now)
      return true
    }
    const index = this.pick(name)
    // The first greeting of a morning: she is still rubbing her eyes.
    const sleepy = name === 'greet' && this.options.meeting?.() !== true && this.cute.morningDue(this.wall(), this.options.hour())
    if (!this.play(sleepy ? MORNING_GREETING : this.paced(candidates[index]!), priority))
      return false
    this.lastPick.set(name, index)
    this.lastRun.set(name, now)
    if (FADING.has(name))
      this.fading.count(name, now)
    return true
  }

  /** The smaller reaction to a desktop event that came already: a nod or a glance, and later the eyes only. */
  private faded(strength: 'small' | 'eyes'): boolean {
    if (strength === 'small') {
      const moves = ['nod', 'glanceLeft', 'glanceRight'] as const
      return this.perform({ action: moves[Math.min(moves.length - 1, Math.floor(this.options.random() * moves.length))]! }, PRIORITY.desktop)
    }
    if (this.options.calm() || this.aloft || this.reacting)
      return false
    this.stage.gaze(this.options.random() < 0.5 ? -0.7 : 0.7, -0.2, 900, true)
    return true
  }

  // ---------------------------------------------------------------------------
  // Your hand
  // ---------------------------------------------------------------------------

  tapHead(): void {
    this.pet('head')
  }

  tapBody(): void {
    this.pet('body')
  }

  /** A tap on one part of her. */
  pet(part: PetPart): void {
    const now = this.options.clock.now()
    this.attendedAt = now
    if (this.options.calm() || this.aloft)
      return
    this.breakPreview('你在摸她')
    // A pat on the head cuts the sulk short and makes her shy.
    const sulking = this.life.stopSulk()
    // What was to come after the landing does not cover this.
    if (sulking)
      this.forgetAfter()
    if (sulking && (part === 'head' || part === 'face')) {
      this.play({ face: 'shy' }, PRIORITY.body)
      return
    }
    // A hand on her wakes her from a nap, and that is the whole reaction.
    if (this.life.touch())
      return
    this.play(this.petting.next(part, now, this.options.random, this.lastFace), sulking ? PRIORITY.body : PRIORITY.user)
  }

  /** One place of the pointer over the window, with no button down. */
  pointer(point: Point, onHead: boolean): void {
    const now = this.options.clock.now()
    if (!this.rubs.push(point, onHead, now) || this.aloft)
      return
    this.attendedAt = now
    // One rub is counted once: a new one starts after a pause.
    if (now - this.rubbedAt >= RUB_HOLD_MS)
      this.options.rubbed?.()
    this.rubbedAt = now
    this.breakPreview('你在摸她')
    if (this.life.stopSulk()) {
      this.forgetAfter()
      this.play({ face: 'shy' }, PRIORITY.body)
      return
    }
    if (this.life.touch())
      return
    this.petting.touch(now)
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
        this.stage.face('neutral')
      return
    }
    if (this.options.clock.now() >= this.dizzyUntil && !this.options.calm())
      this.stage.face('neutral')
  }

  /**
   * The motion state of the body. `vx` and `vy` are the speed of the pointer while held, and of the body in the
   * air. With `own` she jumps by herself: it is nothing that was done to her, so she does not react to it.
   */
  motion(state: BodyState, vx = 0, vy = 0, impact?: Impact, own = false): void {
    const landedFromThrow = this.inThrow && state === 'landing'
    if (this.previewing && (state === 'landing' ? 'standing' : state) !== this.body)
      this.breakPreview(state === 'held' ? '她被拎起来了' : '她换了姿势')
    if (own)
      this.moveByHerself(state)
    else
      this.moveBody(state, vx, vy, impact)
    this.life.moved(this.body === 'landing' ? 'standing' : this.body, own)
    if (state !== 'air')
      this.inThrow = false
    if (landedFromThrow && !this.options.calm())
      this.life.thrown()
  }

  private moveByHerself(state: BodyState): void {
    if (state === 'air' && this.body !== 'air') {
      this.forgetAfter()
      this.airPhase = undefined
    }
    this.maxFall = 0
    this.ledgeAt = Number.NEGATIVE_INFINITY
    this.body = state === 'landing' ? 'standing' : state
  }

  private moveBody(state: BodyState, vx: number, vy: number, impact: Impact | undefined): void {
    const now = this.options.clock.now()
    const before = this.body
    switch (state) {
      case 'held': {
        this.attendedAt = now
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
            if (thrown) {
              this.inThrow = true
              this.throws = [...this.throws.filter(at => now - at < THROW_WINDOW_MS), now]
            }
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
        this.ledgeAt = Number.NEGATIVE_INFINITY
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
    const ledge = this.options.clock.now() - this.ledgeAt < LEDGE_MEMORY_MS
    const callback = (): void => {
      this.after = undefined
      const now = this.options.clock.now()
      // The window went from under her: she looks up at where it was.
      if (ledge) {
        if (this.play({ face: 'puzzled', action: 'lookUp' }, PRIORITY.body))
          this.stage.gaze(0, 1, 1500)
        return
      }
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

  private schedule(name: 'blink' | 'gaze', min: number, spread: number, run: () => void): void {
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

  /** A blink runs beside the other actions, so it takes no priority. */
  private blink(): void {
    if ((this.options.calm() && this.options.company?.() !== true) || this.aloft)
      return
    const index = Math.min(IDLE_BLINKS.length - 1, Math.floor(this.options.random() * IDLE_BLINKS.length))
    // A double blink does not come twice in a row.
    const picked = IDLE_BLINKS[index]!
    const blink = picked === 'blinkDouble' && this.lastBlink === 'blinkDouble' ? 'blink' : picked
    this.lastBlink = blink
    this.stage.action(blink, true)
  }

  /** Now and then she looks away for a moment: toward the pointer, to a side, or down and back. */
  private glance(): void {
    if (this.previewing || !this.resting || this.life.occupied)
      return
    // Where the pointer is not known, she has no window to look from: no look at all.
    const place = this.options.cursor?.()
    if (!place)
      return
    const kinds = GLANCES.filter(kind => !this.glanced.includes(kind))
    // One number for the kind, and what is left of it for how long and how far.
    const roll = Math.min(0.999999, this.options.random()) * kinds.length
    const kind = kinds[Math.floor(roll)]!
    const share = roll - Math.floor(roll)
    this.glanced.push(kind)
    this.glanced.splice(0, this.glanced.length - 2)
    if (kind === 'pointer') {
      this.stage.gaze(place.x, place.y, Math.round(1200 + share * 1800))
      return
    }
    this.shortGlances += 1
    const { minMs, spreadMs, reach, reachSpread, down, headEvery } = SHORT_GLANCE
    const far = reach + share * reachSpread
    const [x, y] = kind === 'left' ? [-far, 0] : kind === 'right' ? [far, 0] : [0, down]
    this.stage.gaze(x, y, Math.round(minMs + share * spreadMs), this.shortGlances % headEvery !== 0)
  }
}
