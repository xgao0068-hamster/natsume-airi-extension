/**
 * What she does with herself: the daily scenes, the watch of the pointer, the nap while you are away, the
 * evening sky, and her sulk after a throw. The director owns it, and tells it what else happens to her.
 *
 * One timer drives it. In a tick it reads the place of the pointer, and once a second how long the system has
 * been idle. It sends to the stage only when something is to change.
 */

import type { Clock, Point, TimerHandle } from '../ports'
import type { PreviewSpeed } from '../../shared/performances'
import type { Activity } from '../../settings/apply'
import type { IdleState } from './away'
import type { CutePacing } from './cute'
import type { Scene, Side, Step } from './scenes'
import type { DirectorStage } from '../director'

import { ACTION_MS, isCute } from '../../shared/performances'
import { Attention } from './attention'
import { Away, AWAY_AFTER_MS, GREET_MERGE_MS } from './away'
import { CROUCH_CHANCE, CROUCH_STILL_MS } from './cute'
import { SceneRunner } from './runner'
import { DAILY_SCENES, MORNING_WAKE_SCENE, NAP_SCENE, skyScene, sulkScene, WAKE_SCENE, WAKE_SHORT_SCENE } from './scenes'
import { Energy, pickScene, RECENT_SCENES, SCENE_GAP_SPREAD_MS, SCENE_MIN_GAP_MS, SCENE_RETRY_MS } from './selector'

export const TICK_MS = 200
const IDLE_READ_MS = 1000
/** A scene may begin when she has watched a pointer this long: she goes on with her own day. */
export const WATCH_BEFORE_SCENE_MS = 20_000
/** She looks at the sky from this hour to the one before the last, when nobody has touched her for this long. */
export const SKY_FROM_HOUR = 17
export const SKY_TO_HOUR = 19
export const SKY_IGNORED_MS = 10 * 60_000
export const SKY_MIN_MS = 60_000
export const SKY_SPREAD_MS = 120_000
/** A pointer within this distance from her head, in points, turns her round at once. */
export const SKY_STARTLE = 250
/** After the unlock she goes back to the Dock edge first, and only then starts awake. */
export const WAKE_DELAY_MS = 600
/** How long a direction that was set by hand stays, before she is on her own again. */
export const FACING_HOLD_MS = 30_000
/** She may not be home yet by then. The wake looks this many times for her to stand. */
const WAKE_TRIES = 5
/** A throw that could not be followed by the back turn within this time is forgotten. */
const SULK_WAIT_MS = 15_000

export type Posture = 'standing' | 'held' | 'sitting' | 'air'

export interface LifeHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  stage: DirectorStage
  random: () => number
  hour: () => number
  wall: () => number
  posture: () => Posture
  calm: () => boolean
  fullscreen?: () => boolean
  /** A song plays: she moves to it, and starts nothing else of her own. */
  listening?: () => boolean
  speaking: () => boolean
  /** A reaction runs or is about to. */
  reacting: () => boolean
  /** When someone was with her last: your hand, a talk, her own words, or a full reaction to the desktop. */
  attendedAt: () => number
  /** Plays a greeting that was taken into a wake which did not come. */
  greet: () => void
  /** Where the pointer is from her head, in points, with `y` up. */
  pointer: () => Point | undefined
  idle: () => IdleState | undefined
  /** She is on a trip to another place, or about to leave: nothing else of her own begins. */
  travelling: () => boolean
  /** What she did of the cute poses lately. */
  cute: CutePacing
  /** A meeting that does not make her quiet: no cute pose then. */
  meeting?: () => boolean
}

export class Life {
  readonly away = new Away()
  private readonly energy = new Energy()
  private readonly runner: SceneRunner
  private readonly attention: Attention
  private readonly recent: string[] = []
  private readonly lastRun = new Map<string, number>()
  /** How often each scene played on `day`, by the wall clock. */
  private counts = { day: '', of: new Map<string, number>() }
  private timer: TimerHandle | undefined
  private wakeTimer: TimerHandle | undefined
  /** When a greeting was taken in for a wake that has not begun. */
  private heldGreetingAt: number | undefined
  private activity: Activity = 'normal'
  private scenePlan?: { from: number, roll: number }
  private nextSceneAt = 0
  private retryAt = 0
  private idleReadAt = Number.NEGATIVE_INFINITY
  /** How long you have given no input, at the last look. */
  private stillMs = 0
  private activeInput = false
  /** Until when she squats, while she does. */
  private squatUntil: number | undefined
  /** Whether she was asked to squat in this stretch without input. */
  private squatAsked = false
  private skyDay = ''
  /** She dozed since you left, so there is something to wake from. */
  private napped = false
  private sulkFrom: number | undefined
  /** Until when the direction that was set by hand stays. */
  private heldUntil: number | undefined
  private sulkHips = false
  /** While the preview of the settings has her, and how it plays a scene. */
  private preview: { speed: PreviewSpeed } | undefined
  private yaw = 0
  private side: Side = 1

  constructor(private readonly host: LifeHost) {
    this.runner = new SceneRunner({
      clock: host.clock,
      guard: host.guard,
      perform: step => this.perform(step),
      front: () => {
        this.turn(0)
        if (this.sulkHips) {
          this.sulkHips = false
          host.stage.end?.('hips')
        }
      },
    })
    this.attention = new Attention({
      look: (x, y, durationMs, eyesOnly) => host.stage.gaze(x, y, durationMs, eyesOnly),
      blink: () => host.stage.action('blink', true),
      turn: degrees => this.turn(degrees),
    })
  }

  /** The scene that runs, by name. */
  get running(): string | undefined {
    return this.runner.running
  }

  /** Her energy, from 0 to 100. */
  get energyLevel(): number {
    return this.energy.value
  }

  /** She is about to go somewhere: what she does of her own ends now, and she faces the front. */
  depart(): void {
    this.standUp()
    this.sulkFrom = undefined
    this.clearWake()
    this.runner.cancel()
    this.attention.release(this.host.clock.now())
    this.endHold()
  }

  /**
   * Turns her by hand. What she does of her own ends, and nothing of it begins until the time is over. A new
   * direction starts the time again.
   */
  holdFacing(degrees: number): void {
    const now = this.host.clock.now()
    this.standUp()
    this.sulkFrom = undefined
    this.clearWake()
    this.napped = false
    this.runner.cancel()
    this.attention.release(now)
    this.heldUntil = now + FACING_HOLD_MS
    this.turn(degrees)
  }

  /** You called for her: what she does of her own ends, a nap too, and she faces the front. */
  summoned(): void {
    this.depart()
    this.away.forget()
    this.napped = false
    this.turn(0)
  }

  /** The direction that she is turned to, in degrees. 0 is the front. */
  get facing(): number {
    return this.yaw
  }

  /** She is in something of her own, so no small look is added. */
  get occupied(): boolean {
    return this.runner.running !== undefined || this.squatUntil !== undefined || this.away.away || this.attention.watchedMs(this.host.clock.now()) !== undefined
  }

  /** She squats and looks at you now. */
  get squatting(): boolean {
    return this.squatUntil !== undefined
  }

  start(): void {
    if (this.timer !== undefined)
      return
    this.planScene(this.host.clock.now())
    this.arm()
  }

  dispose(): void {
    if (this.timer !== undefined)
      this.host.clock.clearTimeout(this.timer)
    this.timer = undefined
    this.clearWake()
    this.runner.cancel()
  }

  /** Quiet or hidden: what she does ends now, and she faces the front. */
  cancel(): void {
    this.standUp()
    this.sulkFrom = undefined
    this.clearWake()
    this.runner.cancel()
    this.attention.release(this.host.clock.now())
    this.endHold()
  }

  /** A new page: it faces the front already. */
  reset(): void {
    this.yaw = 0
    this.heldUntil = undefined
    this.cancel()
  }

  /** A reaction of a higher priority has her until `until`. */
  interrupt(until: number): void {
    this.standUp()
    this.runner.interrupt(until)
  }

  /** She began to speak. The wake goes on, because a greeting is spoken into it. */
  spoke(): void {
    this.sulkFrom = undefined
    // A scene of the preview goes on while she speaks.
    if (!this.preview && this.runner.running !== 'wake')
      this.runner.cancel()
  }

  /**
   * What her body does now. A new pose has no turn of the old one. With `own` she moves by herself: that does
   * not say that you are here.
   */
  moved(posture: Posture, own = false): void {
    const now = this.host.clock.now()
    if (own && posture === 'air') {
      this.depart()
      this.turn(0)
      return
    }
    // The stage ends the pose by itself as her body changes.
    if (posture !== 'standing')
      this.squatUntil = undefined
    if (posture === 'held' || posture === 'air') {
      this.heldUntil = undefined
      this.sulkFrom = undefined
      this.clearWake()
      this.away.forget()
      this.napped = false
      this.attention.release(now)
      const running = this.runner.running
      if (running !== undefined && DAILY_SCENES.some(scene => scene.name === running))
        this.runner.hold()
      else
        this.runner.cancel()
      this.turn(0)
      return
    }
    if (posture === 'sitting') {
      this.heldUntil = undefined
      this.sulkFrom = undefined
      this.attention.release(now)
      const running = this.runner.running
      if (running !== undefined && !DAILY_SCENES.some(scene => scene.name === running && scene.sitting))
        this.runner.cancel()
      this.turn(0)
    }
    this.runner.release()
  }

  /** She landed from a throw: she sulks once the reaction to it has played. */
  thrown(): void {
    this.runner.cancel()
    this.sulkFrom = this.host.clock.now()
  }

  /** A touch cancels a pending or active sulk. */
  stopSulk(): boolean {
    const sulking = this.sulkFrom !== undefined || this.runner.running === 'sulk'
    this.sulkFrom = undefined
    if (this.runner.running === 'sulk')
      this.runner.cancel()
    return sulking
  }

  /** Your hand wakes her from a nap. It returns whether she slept. */
  touch(): boolean {
    this.standUp()
    this.attention.release(this.host.clock.now())
    this.away.forget()
    if (this.runner.running !== 'nap') {
      this.napped = false
      return false
    }
    this.wake(0)
    return true
  }

  /** The screen is unlocked, and she is back on the Dock edge. */
  unlocked(): void {
    if (this.away.unlocked(this.host.wall()))
      this.wake(WAKE_DELAY_MS)
  }

  /** A greeting now is a part of the wake. */
  absorbsGreeting(): boolean {
    const wall = this.host.wall()
    const absorbed = this.away.absorbsGreeting(wall)
    if (absorbed && this.runner.running !== 'wake')
      this.heldGreetingAt = wall
    return absorbed
  }

  /** Plays one scene by its name, for the preview. */
  play(name: string): boolean {
    const scene: Scene | undefined = DAILY_SCENES.find(item => item.name === name)
      ?? [NAP_SCENE, WAKE_SCENE, WAKE_SHORT_SCENE, sulkScene(this.side), skyScene(this.side, 16_000)].find(item => item.name === name)
    if (!scene)
      return false
    this.runner.start(scene, { loop: name === 'nap' })
    return true
  }

  /** The preview takes her: what she does ends, and nothing of it begins until `endPreview`. */
  beginPreview(): void {
    this.cancel()
    this.preview = { speed: 1 }
  }

  /** One scene for the preview, at its speed. The one of the settings asks for it, also in quiet. */
  previewScene(scene: Scene, speed: PreviewSpeed): void {
    this.preview = { speed }
    this.side = 1
    this.runner.start({ ...scene, steps: scene.steps.map(step => ({ ...step, ms: step.ms / speed })) })
  }

  endPreview(): void {
    if (!this.preview)
      return
    // The front comes while the preview still counts, so that nothing of her own is added.
    this.runner.cancel()
    this.preview = undefined
    this.planScene(this.host.clock.now())
  }

  private arm(): void {
    this.timer = this.host.clock.setTimeout(this.host.guard('life-tick', () => {
      this.timer = undefined
      this.arm()
      this.tick()
    }), TICK_MS)
  }

  private tick(): void {
    const { host } = this
    const now = host.clock.now()
    const posture = host.posture()
    this.energy.update(now, posture === 'sitting' || (this.runner.running === 'nap' && !this.preview), host.hour())
    // The preview has her: no look, no scene, and the quiet does not end what you asked for.
    if (this.preview)
      return
    // While she squats it is read at each tick, so that she stands up soon after you move.
    if (this.squatUntil !== undefined || now - this.idleReadAt >= IDLE_READ_MS) {
      this.idleReadAt = now
      this.readIdle()
    }
    if (host.calm()) {
      if (this.runner.running !== undefined || this.squatUntil !== undefined || this.sulkFrom !== undefined || this.yaw !== 0 || this.heldUntil !== undefined)
        this.cancel()
      return
    }
    if (this.heldUntil !== undefined) {
      if (now >= this.heldUntil) {
        this.endHold()
        this.restAfterScene()
      }
      return
    }
    if (posture === 'held' || posture === 'air' || host.travelling())
      return
    const pointer = host.pointer()
    if (this.squatUntil !== undefined && now >= this.squatUntil)
      this.squatUntil = undefined
    // Her eyes stay with you in the squat, and nothing turns her or starts.
    if (this.squatUntil !== undefined) {
      if (!host.speaking())
        this.attention.tick(now, pointer, false)
      return
    }
    const running = this.runner.running
    if (running === 'sky' && pointer && Math.hypot(pointer.x, pointer.y) <= SKY_STARTLE) {
      this.startle()
      return
    }
    if (this.wakeTimer !== undefined)
      return
    if (running !== undefined || this.sulkFrom !== undefined) {
      this.startSulk(now, posture)
      return
    }
    const listening = host.listening?.() === true
    if (this.away.away) {
      if (listening) {
        // She does not fall asleep while a song plays.
        this.attention.tick(now, pointer, posture === 'standing')
        return
      }
      if (posture === 'standing' && !host.speaking() && !host.reacting()) {
        this.attention.release(now)
        this.napped = true
        this.runner.start(NAP_SCENE, { loop: true })
      }
      return
    }
    if (!host.speaking())
      this.attention.tick(now, pointer, posture === 'standing')
    if (listening || host.speaking() || host.reacting())
      return
    if (this.startSquat(now, posture))
      return
    if (!this.startSky(now, posture, pointer))
      this.startDaily(now, posture)
  }

  /** Now and then, when you have been still for a while, she squats and looks at you. */
  private startSquat(now: number, posture: Posture): boolean {
    // Not so late that the nap would come in the middle of it.
    if (this.squatAsked || posture !== 'standing' || this.stillMs < CROUCH_STILL_MS
      || this.stillMs > AWAY_AFTER_MS - ACTION_MS.crouchWatch || this.host.meeting?.() === true)
      return false
    this.squatAsked = true
    if (!this.host.cute.ready('crouchWatch', this.host.wall()) || this.host.random() >= CROUCH_CHANCE)
      return false
    this.attention.release(now)
    this.squatUntil = now + ACTION_MS.crouchWatch
    this.host.stage.action('crouchWatch', true)
    return true
  }

  /** You moved, or something else takes her: she gets up from the squat, as at its end. */
  private standUp(): void {
    if (this.squatUntil === undefined)
      return
    this.squatUntil = undefined
    this.host.stage.end?.('crouchWatch')
  }

  private readIdle(): void {
    const idle = this.host.idle()
    if (!idle)
      return
    this.activeInput = idle.locked || idle.seconds < 2
    this.stillMs = idle.seconds * 1000
    if (this.stillMs < CROUCH_STILL_MS) {
      this.squatAsked = false
      this.standUp()
    }
    const change = this.away.tick(this.host.wall(), idle)
    if (change === 'back' && this.napped && !this.host.calm())
      this.wake(WAKE_DELAY_MS)
    if (change === 'back')
      this.napped = false
  }

  private wake(delayMs: number): void {
    this.napped = false
    this.clearWake()
    this.runner.cancel()
    this.attention.release(this.host.clock.now())
    // Counted now, so that a greeting that comes before the scene is taken in.
    const scene = this.away.wake(this.host.wall()) ? WAKE_SCENE : WAKE_SHORT_SCENE
    if (delayMs <= 0)
      this.startWake(scene, 1)
    else
      this.armWake(scene, delayMs, WAKE_TRIES)
  }

  private armWake(scene: Scene, delayMs: number, tries: number): void {
    this.wakeTimer = this.host.clock.setTimeout(this.host.guard('life-wake', () => this.startWake(scene, tries)), delayMs)
  }

  private startWake(scene: Scene, tries: number): void {
    this.wakeTimer = undefined
    if (this.host.calm())
      return
    if (this.host.posture() === 'standing') {
      this.heldGreetingAt = undefined
      const morning = scene === WAKE_SCENE && this.host.meeting?.() !== true && this.host.cute.morningDue(this.host.wall(), this.host.hour())
      this.runner.start(morning ? MORNING_WAKE_SCENE : scene)
    }
    else if (tries > 1) {
      this.armWake(scene, WAKE_DELAY_MS, tries - 1)
    }
    else {
      this.giveUpWake()
    }
  }

  /** She did not get to stand: the wake does not count, and a greeting that it took in is played after all. */
  private giveUpWake(): void {
    this.away.unwake()
    const at = this.heldGreetingAt
    this.heldGreetingAt = undefined
    if (at !== undefined && this.host.wall() - at < GREET_MERGE_MS)
      this.host.greet()
  }

  private clearWake(): void {
    if (this.wakeTimer !== undefined)
      this.host.clock.clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
  }

  private startSulk(now: number, posture: Posture): void {
    if (this.sulkFrom === undefined || this.runner.running !== undefined)
      return
    if (now - this.sulkFrom > SULK_WAIT_MS || posture !== 'standing') {
      this.sulkFrom = undefined
      return
    }
    if (this.host.reacting())
      return
    this.sulkFrom = undefined
    this.attention.release(now)
    this.runner.start(sulkScene(this.sideOfPointer()))
  }

  private startSky(now: number, posture: Posture, pointer: Point | undefined): boolean {
    const hour = this.host.hour()
    const day = new Date(this.host.wall()).toDateString()
    if (hour < SKY_FROM_HOUR || hour >= SKY_TO_HOUR || this.skyDay === day || posture !== 'standing'
      || now - this.host.attendedAt() < SKY_IGNORED_MS
      || (pointer && Math.hypot(pointer.x, pointer.y) <= SKY_STARTLE))
      return false
    this.skyDay = day
    this.attention.release(now)
    this.runner.start(skyScene(this.sideOfPointer(), SKY_MIN_MS + this.host.random() * SKY_SPREAD_MS), {
      onDone: () => this.restAfterScene(),
    })
    return true
  }

  /** Her shoulder moves, and she stands to the front at once. */
  private startle(): void {
    this.runner.cancel()
    this.host.stage.face('neutral')
    this.host.stage.action('flinch', false)
    this.restAfterScene()
  }

  private startDaily(now: number, posture: Posture): void {
    if (now < this.nextSceneAt || now < this.retryAt)
      return
    // Extra activity must not compete with input. Reuse the idle sample.
    if (this.activity === 'lively' && (this.activeInput || this.host.meeting?.() || this.host.fullscreen?.()))
      return
    const watched = this.attention.watchedMs(now)
    if (watched !== undefined && watched < WATCH_BEFORE_SCENE_MS)
      return
    const day = new Date(this.host.wall()).toDateString()
    if (this.counts.day !== day)
      this.counts = { day, of: new Map() }
    // A scene with a cute pose that she did a short while ago waits, and all of them in a meeting.
    const meeting = this.host.meeting?.() === true
    const scenes = DAILY_SCENES.filter(item => item.steps.every(step => step.action === undefined
      || (!(meeting && isCute(step.action)) && this.host.cute.ready(step.action, this.host.wall()))))
    const scene = pickScene(scenes, {
      now,
      hour: this.host.hour(),
      energy: this.energy.value,
      ignoredMs: now - this.host.attendedAt(),
      sitting: posture === 'sitting',
      recent: this.recent,
      lastRun: this.lastRun,
      today: this.counts.of,
      random: this.host.random,
    })
    if (!scene) {
      // Keep the original plan for a later activity change. A faster setting
      // must still respect the minimum wait after an unsuccessful pick.
      this.retryAt = now + SCENE_RETRY_MS
      return
    }
    this.recent.push(scene.name)
    this.recent.splice(0, this.recent.length - RECENT_SCENES)
    this.lastRun.set(scene.name, now)
    this.counts.of.set(scene.name, (this.counts.of.get(scene.name) ?? 0) + 1)
    this.side = this.host.random() < 0.5 ? -1 : 1
    // A scene that is dropped half way counts too: the next one does not follow at once.
    this.planScene(now)
    this.attention.release(now)
    this.runner.start(scene, { onDone: () => this.restAfterScene() })
  }

  private restAfterScene(): void {
    this.planScene(this.host.clock.now())
  }

  setActivity(activity: Activity): void {
    if (this.activity === activity)
      return
    this.activity = activity
    // Keep the same draw and starting time, including across rapid switches.
    if (this.scenePlan)
      this.planScene(this.scenePlan.from, this.scenePlan.roll)
  }

  private planScene(from: number, roll = this.host.random()): void {
    this.scenePlan = { from, roll }
    const scale = this.activity === 'quiet' ? 3 : this.activity === 'lively' ? 0.75 : 1
    this.nextSceneAt = from + (SCENE_MIN_GAP_MS + roll * SCENE_GAP_SPREAD_MS) * scale
  }

  private sideOfPointer(): Side {
    const pointer = this.host.pointer()
    this.side = pointer && pointer.x < 0 ? -1 : 1
    return this.side
  }

  /** The direction that was set by hand ends: she faces the front. */
  private endHold(): void {
    if (this.heldUntil === undefined)
      return
    this.heldUntil = undefined
    this.turn(0)
  }

  private turn(degrees: number): void {
    if (degrees === this.yaw)
      return
    this.yaw = degrees
    this.host.stage.facing(degrees)
  }

  private perform(step: Step): void {
    const { stage } = this.host
    // The sides of a scene are told to the right. A play to the left turns them round.
    const flip = this.side
    const action = step.action === undefined || flip === 1 ? step.action : MIRROR_ACTIONS[step.action] ?? step.action
    if (step.look !== undefined) {
      const at = this.lookAt(step.look, flip)
      if (at)
        stage.gaze(at.x, at.y, Math.max(100, Math.min(10_000, step.ms)), step.eyesOnly === true)
    }
    if (step.facing !== undefined) {
      const sided = this.runner.running === 'sulk' || this.runner.running === 'sky'
      this.turn(step.facing === 180 ? 180 : step.facing * (sided ? 1 : flip))
    }
    if (step.face !== undefined) {
      stage.face(step.face, {
        holdMs: Math.max(100, step.ms + 200),
        idle: !this.preview,
        ...(step.intensity === undefined ? {} : { intensity: step.intensity }),
      })
    }
    if (action !== undefined) {
      this.sulkHips = action === 'hips' && this.runner.running === 'sulk'
      if (this.preview)
        stage.action(action, false, { rate: this.preview.speed, preview: true })
      else
        stage.action(action, true)
    }
    if (step.mark !== undefined)
      stage.mark(step.mark)
  }

  private lookAt(look: NonNullable<Step['look']>, flip: Side): Point | undefined {
    if (typeof look !== 'string')
      return { x: look[0] * flip, y: look[1] }
    const pointer = this.host.pointer()
    if (!pointer)
      return this.runner.running === 'sulk' ? { x: flip, y: 0 } : undefined
    const x = Math.max(-1, Math.min(1, pointer.x / 350))
    const y = Math.max(-1, Math.min(1, pointer.y / 300))
    return look === 'pointer' ? { x, y } : { x: x < 0 ? 0.8 : -0.8, y: 0 }
  }
}

const MIRROR_ACTIONS: Partial<Record<NonNullable<Step['action']>, NonNullable<Step['action']>>> = {
  tiltLeft: 'tiltRight',
  tiltRight: 'tiltLeft',
}
