/**
 * Her trips: she remembers where you put her, decides when to go to another place by herself, asks the body
 * process to take her there, and looks after what comes of it. `spots.ts` holds the places and `roam.ts` the
 * rules. The main layer only gives it what it needs.
 *
 * It keeps screen numbers, positions, counts, and times. It reads no window title and no application name.
 */

import type { ActionName, BodyInbound, BodyOutbound, FaceName, TripReason } from '../../shared'
import type { Clock, Point, Rect, TimerHandle } from '../ports'
import type { IdleState } from './away'
import type { Destination, RoamReason } from './roam'
import type { SpotFile } from './spot-store'
import type { Where } from './spots'

import { ACTION_MS, THROW_SPEED } from '../../shared/performances'
import { AWAY_AFTER_MS } from './away'
import { BORED_MIN_MS, BORED_SPREAD_MS, destinations, Pace, PLACED_HOLD_MS, RESTED_ENERGY, TIRED_ENERGY } from './roam'
import { dayTime, put, samePlace, take } from './spots'

export const ROAM_TICK_MS = 1000
/** A put is noted this long after she landed, when the slide is over and the window is at its place. */
export const SETTLE_MS = 1500
/** After your hand or a talk she does not leave at once. */
const COMPANY_MS = 60_000
/** A touch this soon before the word that she is in the way keeps her where she is. */
const TOUCH_KEEPS_MS = 3000
/** A word that she is in the way is forgotten when it could not be acted on within this time. */
const YIELD_WAIT_MS = 30_000
/** After a trip that did not work out, the same reason waits this long. */
const GIVE_UP_MS = 5 * 60_000
/** The body process answers well within this. */
const TRIP_TIMEOUT_MS = 20_000
/** The small thing that she does when she has arrived comes this long after it. */
const ARRIVAL_MS = 600
/** She does not jump down next to the pointer: the same room as in the body process. */
const POINTER_ROOM = 200

/** She looks round or stretches before she leaves. */
const PRELUDES: readonly ActionName[] = ['lookAround', 'stretch']
const ARRIVALS: ReadonlyArray<{ action: ActionName, face: FaceName }> = [
  { action: 'deepBreath', face: 'relieved' },
  { action: 'nod', face: 'smile' },
  { action: 'hairFlick', face: 'smug' },
]
/** Why a trip ends for every other place too, so there is no point in trying the next one. */
const NO_OTHER: ReadonlySet<TripReason> = new Set(['no-world', 'busy', 'game'])

export type Posture = 'standing' | 'held' | 'sitting' | 'air'

export interface RoamingHost {
  clock: Clock
  guard: (name: string, callback: () => void) => () => void
  random: () => number
  hour: () => number
  wall: () => number
  idle: () => IdleState | undefined
  /** The pointer, in screen points. */
  pointer: () => Point | undefined
  /** The work areas of the displays, from left to right. */
  screens: () => Rect[]
  /** The drawn body, in screen points. */
  figure: () => Rect | undefined
  posture: () => Posture
  /** Quiet for any reason, hidden, a game: she does not go anywhere. */
  calm: () => boolean
  fullscreen: () => boolean
  /** She speaks, or a reaction runs. */
  engaged: () => boolean
  /** When someone was with her last, on the clock. */
  attendedAt: () => number
  energy: () => number
  /** Sends a message to the body process. `false` when there is none. */
  send: (message: BodyInbound) => boolean
  /** What she does of her own ends now: she is about to go. */
  depart: () => void
  /** One small thing of her own: an action, with or without a face. */
  perform: (performance: { action: ActionName, face?: FaceName }) => void
  /** She looks toward a place on the screen for a moment. */
  look: (at: Point) => void
  /** She came down where she went. */
  landed: () => void
  read: () => Promise<SpotFile>
  write: (file: SpotFile) => Promise<void>
  /** A line for the log: the reason and the result, and no number of a place. */
  log: (event: string, fields: Record<string, string | number | boolean>) => void
}

interface Trip {
  id: number
  reason: RoamReason
  places: Destination[]
  index: number
  /** She crouched at least once, so the trip counts. */
  left: boolean
  deadline: number
}

export interface RoamingStatus {
  places: SpotFile['places']
  stay: boolean
  last?: { why: RoamReason, result: 'arrived' | TripReason }
}

export class Roaming {
  private file: SpotFile = { places: [] }
  private loaded = false
  private saving: Promise<void> = Promise.resolve()
  private readonly pace = new Pace()
  private timer: TimerHandle | undefined
  /** The wait before the first step of a trip, and the one after its end. */
  private stepTimer: TimerHandle | undefined
  private settleTimer: TimerHandle | undefined
  private trip: Trip | undefined
  private trips = 0
  private standingOn: 'floor' | 'window' | 'air' = 'floor'
  private sitting = false
  /** She is where she went by herself. */
  private wentThere = false
  /** She sat down because she was tired, and stays until she is rested. */
  private resting = false
  /** Where you took her from, when she had gone there by herself. */
  private takenFrom: Where | undefined
  /** You let her go, and she has not landed yet. */
  private putting = false
  private since = 0
  private boredAfter = BORED_MIN_MS
  private placedAt = Number.NEGATIVE_INFINITY
  private time = dayTime(0)
  private timeChanged = false
  private away = false
  private wentAway = false
  private yieldUntil = Number.NEGATIVE_INFINITY
  private readonly notBefore = new Map<RoamReason, number>()
  private last: RoamingStatus['last']

  constructor(private readonly host: RoamingHost) {}

  async start(): Promise<void> {
    if (this.timer !== undefined)
      return
    this.since = this.host.clock.now()
    this.boredAfter = this.boredSpan()
    this.time = dayTime(this.host.hour())
    this.arm()
    const file = await this.host.read()
    // What was done while the file was read is newer.
    if (!this.loaded)
      this.file = file
    this.loaded = true
  }

  dispose(): void {
    for (const timer of [this.timer, this.stepTimer, this.settleTimer]) {
      if (timer !== undefined)
        this.host.clock.clearTimeout(timer)
    }
    this.timer = undefined
    this.stepTimer = undefined
    this.settleTimer = undefined
    this.trip = undefined
  }

  /** She stays where she is today. */
  get staying(): boolean {
    return this.file.stayUntil !== undefined && this.host.wall() < this.file.stayUntil
  }

  /** She is on a trip, or about to leave on one. */
  get travelling(): boolean {
    return this.trip !== undefined
  }

  /** Where she is about to go, and why. The preview draws it. */
  get heading(): { why: RoamReason, place: Destination } | undefined {
    return this.trip && { why: this.trip.reason, place: this.trip.places[this.trip.index]! }
  }

  status(): RoamingStatus {
    return { places: this.file.places, stay: this.staying, ...(this.last ? { last: this.last } : {}) }
  }

  toggleStay(): void {
    if (this.staying) {
      delete this.file.stayUntil
    }
    else {
      const midnight = new Date(this.host.wall())
      midnight.setHours(24, 0, 0, 0)
      this.file.stayUntil = midnight.getTime()
      this.cancel()
    }
    this.save()
  }

  forget(): void {
    this.file.places = []
    this.wentThere = false
    this.takenFrom = undefined
    this.save()
  }

  /**
   * Goes to another place now. The count of the hour does not hold it back, the rest does. The control socket
   * only asks; the preview gives the reason that it shows.
   */
  moveNow(why: RoamReason = 'asked'): boolean {
    if (this.trip || !this.free())
      return false
    return this.leave(why)
  }

  /** The trip goes no further. */
  cancel(): void {
    const trip = this.trip
    if (!trip)
      return
    this.host.send({ v: 1, type: 'body.go-stop', id: trip.id })
    this.end(trip, 'stopped')
  }

  // ---------------------------------------------------------------------------
  // What the body and your hand do
  // ---------------------------------------------------------------------------

  frame(frame: Extract<BodyOutbound, { type: 'body.frame' }>): void {
    const kind = frame.standingOn.kind
    this.standingOn = kind === 'dock' ? 'floor' : kind
    this.sitting = frame.sitting !== undefined
    if (frame.own) {
      if (kind === 'air')
        this.wentThere = false
      else if (frame.events.includes('landed'))
        this.host.landed()
      return
    }
    // She left the place by no choice of hers.
    if (kind === 'air' && this.host.posture() !== 'held') {
      this.wentThere = false
      this.resting = false
    }
    if (this.putting && kind !== 'air' && frame.events.includes('landed')) {
      this.putting = false
      this.clearSettle()
      this.settleTimer = this.host.clock.setTimeout(this.host.guard('roam-settle', () => {
        this.settleTimer = undefined
        this.notePut()
      }), SETTLE_MS)
    }
  }

  /** You took her. A trip ends there, also one that has not begun yet. */
  dragStarted(): void {
    if (this.trip)
      this.end(this.trip, 'held')
    if (this.wentThere)
      this.takenFrom = this.where()
    this.wentThere = false
    this.resting = false
    this.putting = false
    this.clearSettle()
  }

  /** You let her go with this speed. */
  released(speed: number): void {
    this.settled()
    this.placedAt = this.host.clock.now()
    if (speed < THROW_SPEED) {
      this.putting = true
      return
    }
    // Thrown is not put. It is taken away all the same.
    if (this.takenFrom) {
      this.file.places = take(this.file.places, this.takenFrom, this.host.wall())
      this.takenFrom = undefined
      this.save()
    }
  }

  /** The window that she is on came to the front a while ago. */
  inTheWay(): void {
    const now = this.host.clock.now()
    if (now - this.host.attendedAt() >= TOUCH_KEEPS_MS)
      this.yieldUntil = now + YIELD_WAIT_MS
  }

  report(message: Extract<BodyOutbound, { type: 'body.trip' }>): void {
    const trip = this.trip
    if (!trip || message.id !== trip.id)
      return
    switch (message.phase) {
      case 'crouch':
        this.crouching(trip, message)
        return
      case 'arrived':
        this.arrived(trip)
        return
      case 'failed': {
        const reason = message.reason ?? 'no-path'
        trip.index += 1
        if (!trip.left && !NO_OTHER.has(reason) && trip.index < trip.places.length) {
          this.sendTrip(trip)
          return
        }
        this.end(trip, reason)
        return
      }
      case 'interrupted':
        this.end(trip, message.reason ?? 'stopped')
    }
  }

  /** The body process is new, and knows nothing of a trip. */
  bodyRestarted(): void {
    if (this.trip)
      this.end(this.trip, 'restarted')
  }

  // ---------------------------------------------------------------------------
  // When to go
  // ---------------------------------------------------------------------------

  private arm(): void {
    this.timer = this.host.clock.setTimeout(this.host.guard('roam-tick', () => {
      this.timer = undefined
      this.arm()
      this.tick()
    }), ROAM_TICK_MS)
  }

  private tick(): void {
    const { host } = this
    const now = host.clock.now()
    const idle = host.idle()
    this.pace.observe(now, idle)
    const away = idle !== undefined && !idle.locked && idle.seconds * 1000 >= AWAY_AFTER_MS
    if (away !== this.away)
      this.wentAway = away
    this.away = away
    const time = dayTime(host.hour())
    if (time !== this.time) {
      this.time = time
      this.timeChanged = true
    }
    if (this.trip) {
      if (now >= this.trip.deadline)
        this.cancel()
      else if (host.calm() || host.fullscreen())
        this.cancel()
      return
    }
    if (!this.loaded || !this.free())
      return
    if (now < this.yieldUntil) {
      this.yieldUntil = Number.NEGATIVE_INFINITY
      this.leave('yield')
      return
    }
    if (now - host.attendedAt() < COMPANY_MS || now - this.placedAt < PLACED_HOLD_MS || !this.pace.may(now))
      return
    const reason = this.reasonNow(now)
    if (reason)
      this.leave(reason)
  }

  /** Nothing keeps her from going. */
  private free(): boolean {
    const { host } = this
    const posture = host.posture()
    return !this.staying && !host.calm() && !host.fullscreen() && !host.engaged()
      && (posture === 'standing' || posture === 'sitting') && this.standingOn !== 'air'
  }

  private reasonNow(now: number): RoamReason | undefined {
    const ready = (reason: RoamReason): boolean => now >= (this.notBefore.get(reason) ?? Number.NEGATIVE_INFINITY)
    // Tired, she sits until she is rested, and nothing else gets her up.
    if (this.resting && this.sitting)
      return this.host.energy() >= RESTED_ENERGY && ready('rested') ? 'rested' : undefined
    if (this.wentAway && ready('away'))
      return 'away'
    if (this.away)
      return undefined
    if (this.timeChanged && ready('time'))
      return 'time'
    if (!this.sitting && this.host.energy() < TIRED_ENERGY && ready('tired'))
      return 'tired'
    return now - this.since >= this.boredAfter && ready('bored') ? 'bored' : undefined
  }

  /** Where she is, as a place. */
  private where(): Destination | undefined {
    const figure = this.host.figure()
    if (!figure || this.standingOn === 'air')
      return undefined
    const x = figure.x + figure.width / 2
    const y = figure.y + figure.height / 2
    const screens = this.host.screens()
    const screen = screens.findIndex(area => x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height)
    if (screen < 0)
      return undefined
    return { screen, on: this.standingOn, x: Math.round(x - screens[screen]!.x), sit: this.sitting }
  }

  private leave(reason: RoamReason): boolean {
    const here = this.where()
    if (!here)
      return false
    const places = destinations(reason, {
      places: this.file.places,
      here,
      time: dayTime(this.host.hour()),
      screens: this.host.screens().length,
      random: this.host.random,
    })
    if (reason === 'away')
      this.wentAway = false
    if (reason === 'time')
      this.timeChanged = false
    if (places.length === 0) {
      // She stays. The same reason is looked at again later.
      this.notBefore.set(reason, this.host.clock.now() + GIVE_UP_MS)
      if (reason === 'bored')
        this.settled()
      return false
    }
    const trip: Trip = { id: ++this.trips, reason, places, index: 0, left: false, deadline: Number.POSITIVE_INFINITY }
    this.trip = trip
    this.host.depart()
    const action = PRELUDES[Math.min(PRELUDES.length - 1, Math.floor(this.host.random() * PRELUDES.length))]!
    this.host.perform({ action })
    this.stepTimer = this.host.clock.setTimeout(this.host.guard('roam-leave', () => {
      this.stepTimer = undefined
      this.sendTrip(trip)
    }), ACTION_MS[action])
    return true
  }

  private sendTrip(trip: Trip): void {
    if (this.trip !== trip)
      return
    const place = trip.places[trip.index]!
    const area = this.host.screens()[place.screen]
    // In the meantime she may have been taken, or a talk may have begun.
    if (!area || !this.free()) {
      this.end(trip, 'busy')
      return
    }
    trip.deadline = this.host.clock.now() + TRIP_TIMEOUT_MS
    const pointer = this.host.pointer()
    const sent = this.host.send({
      v: 1,
      type: 'body.go',
      id: trip.id,
      area: { x: area.x, y: area.y, width: area.width, height: area.height },
      x: area.x + place.x,
      on: place.on,
      pose: place.sit ? 'sit' : 'stand',
      ...(pointer ? { pointer: { x: pointer.x, y: pointer.y } } : {}),
    })
    if (!sent)
      this.end(trip, 'no-world')
  }

  /** She is about to jump: the pointer is looked at once more, and she looks where she goes. */
  private crouching(trip: Trip, message: Extract<BodyOutbound, { type: 'body.trip' }>): void {
    const pointer = this.host.pointer()
    const landing = message.landing
    const near = pointer && landing
      && Math.hypot(Math.max(landing.x - pointer.x, 0, pointer.x - landing.x - landing.width), Math.max(landing.y - pointer.y, 0, pointer.y - landing.y - landing.height)) < POINTER_ROOM
    if (near || this.host.calm()) {
      this.host.send({ v: 1, type: 'body.go-stop', id: trip.id })
      this.end(trip, near ? 'near-pointer' : 'stopped')
      return
    }
    if (!trip.left) {
      trip.left = true
      this.pace.went(this.host.clock.now())
    }
    if (message.look)
      this.host.look(message.look)
    this.host.perform({ action: 'crouch' })
  }

  private arrived(trip: Trip): void {
    this.settled()
    this.wentThere = true
    this.sitting = trip.places[trip.index]!.sit
    this.resting = trip.reason === 'tired' && this.sitting
    this.finish(trip, 'arrived')
    const arrival = ARRIVALS[Math.min(ARRIVALS.length - 1, Math.floor(this.host.random() * ARRIVALS.length))]!
    this.stepTimer = this.host.clock.setTimeout(this.host.guard('roam-arrive', () => {
      this.stepTimer = undefined
      this.host.perform(arrival)
    }), ARRIVAL_MS)
  }

  private end(trip: Trip, result: TripReason): void {
    // A way that did not work out is not tried again at once.
    this.notBefore.set(trip.reason, this.host.clock.now() + GIVE_UP_MS)
    this.finish(trip, result)
  }

  private finish(trip: Trip, result: 'arrived' | TripReason): void {
    if (this.stepTimer !== undefined)
      this.host.clock.clearTimeout(this.stepTimer)
    this.stepTimer = undefined
    this.trip = undefined
    this.last = { why: trip.reason, result }
    this.host.log('trip', { why: trip.reason, result })
  }

  /** The time that she has been where she is starts again. */
  private settled(): void {
    this.since = this.host.clock.now()
    this.boredAfter = this.boredSpan()
  }

  private boredSpan(): number {
    return BORED_MIN_MS + this.host.random() * BORED_SPREAD_MS
  }

  private clearSettle(): void {
    if (this.settleTimer !== undefined)
      this.host.clock.clearTimeout(this.settleTimer)
    this.settleTimer = undefined
  }

  /** She is where you put her: that place counts once more. */
  private notePut(): void {
    const here = this.where()
    if (!here || this.host.posture() === 'held')
      return
    const at = this.host.wall()
    // Put back near where she was taken from is not taken away.
    if (this.takenFrom && !samePlace(this.takenFrom, here))
      this.file.places = take(this.file.places, this.takenFrom, at)
    this.takenFrom = undefined
    this.file.places = put(this.file.places, here, here.sit, dayTime(this.host.hour()), at)
    this.loaded = true
    this.settled()
    this.save()
  }

  private save(): void {
    const file: SpotFile = { places: this.file.places, ...(this.file.stayUntil === undefined ? {} : { stayUntil: this.file.stayUntil }) }
    this.saving = this.saving.then(() => this.host.write(file)).catch(() => {
      this.host.log('places-save-failed', {})
    })
  }
}
