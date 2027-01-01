/**
 * The body of the character in the body process: where she is, whether she is held, in the air, or
 * standing on the Dock or on a window, and what makes her fall.
 *
 * This file does not touch the operating system. The host gives it the clock, timers, and a place to
 * send frames, and feeds it the window snapshots. It uses the rules of `physics.ts`, `ground.ts`, and
 * `window-tracker.ts`. The tracker was made for a host that has the pointer and the notifications of the
 * system. The body process has only the snapshots, so `snapshot-watch` below turns the changes between
 * two snapshots into the same calls: a window that changes in two snapshots in a row is dragged, one that
 * changes once was moved by something else, and one that is gone was closed or hidden.
 *
 * Coordinates are screen points, and `y` grows downward. The "box" is the stage window. Her figure is the
 * drawn body in it: the stage reports that rectangle, and the feet are its bottom edge.
 *
 * She can also go somewhere by herself (`go`): she crouches, jumps by the same physics as a throw, and comes
 * down on the Dock edge, on a top edge, or in a seat. `hop.ts` finds the jump. Along the edge that she stands
 * on she walks instead, and she can walk to where she jumps from: `walk.ts` has the rules of the step. A walk
 * stops at once when anything changes under her.
 *
 * She can also sit. While she is held, the pointer and the stage window come in (`drag`), and the rules of
 * `window-seat.ts` look for a top edge to sit on, and for the board below the top edge of a window at the top of
 * the screen. The line of the seat is dashed, and it is solid after the pointer has stayed for 0.15 seconds. If she
 * is let go with a solid line, she sits: the seat line of the sit pose is on the top edge (or on the board),
 * and she follows the window, falls, and is covered by the same rules as a body that stands. The sizes of
 * `window-seat.ts` are for a figure of 105 points to the seat. The figure here is as high as the stage says, so
 * the sizes are multiplied by the share of the two.
 *
 * The displays are one desktop (`screens.ts`), and a landing slides on (`slide.ts`). What only changes how
 * it is drawn is on when the world names the refresh rates of the displays: the flight is read between two
 * steps at the rate of the display, the window goes to a new place in a moment (`ease.ts`), and a frame
 * tells the stage how the window under her changed its speed.
 */
import type { Rect, WindowRect } from './geometry'
import type { FallReason } from '../shared/messages'
import type { BodyState, Landing, Segment, World } from './physics'
import type { Screen } from './screens'
import type { WindowSnapshot } from './window-scanner'
import type { SeatTarget } from './window-seat'
import type { CharacterPort, MoveResult, Timer, WindowLine, WindowTracker } from './window-tracker'
import type {
  WorldInfo,
  FrameEvent,
  StandingOn,
  FrameOut,
  CharacterDeps,
  Layout,
  DragWatch,
  Her,
} from './character-types'

import {
  SCAN_IDLE_HZ,
  SCAN_ON_WINDOW_HZ,
  SCAN_ACTIVE_HZ,
  MIN_WINDOW_SIDE,
  DRAG_CONFIRM_SECONDS,
  MISSING_WINDOW_SECONDS,
  LEDGE_NOTICE_SECONDS,
  DRAG_END_SECONDS,
  DRAG_WATCH_SECONDS,
  SPACE_GONE_SECONDS,
  FRAME_HOOK_SECONDS,
  MIN_RATE,
  MAX_RATE,
  JOLT_MIN,
  STEP_BACK_SPEED,
  STEP_BACK_POINTS,
  STEP_BACK_EVERY_SECONDS,
  WINDOW_STILL_SECONDS,
  WINDOW_GAP_SECONDS,
  ETA_STEPS,
  EDGE_STEP,
} from './character-constants'
import { worldOf, hasPoint, distanceTo, layoutOf, sameRect } from './character-layout'
import { offsetAt, settleSeconds } from './ease'
import { follow, LEFT, MINW, RIGHT } from './ground'
import { ownWorld, targetSegments } from './hop'
import { body as figureOf, K, segments, snap, step } from './physics'
import { across } from './screens'
import { createSlide, SLIDE, stateAt } from './slide'
import { FALL_REASONS } from '../shared/messages'
import { covers } from './window-rules'
import { confirm, viewport } from './window-seat'
import { createWindowTracker } from './window-tracker'
import { createSitting } from './character-sit'
import { createTrips } from './character-trip'

export type {
  CharacterDeps,
  FrameEvent,
  FrameOut,
  HintOut,
  StandingOn,
  TripCommand,
  TripReport,
  WorldInfo,
} from './character-types'

export {
  SCAN_IDLE_HZ,
  SCAN_ON_WINDOW_HZ,
  SCAN_ACTIVE_HZ,
  MIN_WINDOW_SIDE,
  LEDGE_NOTICE_SECONDS,
  JOLT_MIN,
  STEP_BACK_SPEED,
  SAME_PLACE,
  POINTER_ROOM,
  IN_THE_WAY_SECONDS,
} from './character-constants'

/** The speed, capped in length to `K.maxV`. A value that is not finite is zero. */
export function capSpeed(vx: number, vy: number): [number, number] {
  const x = Number.isFinite(vx) ? vx : 0
  const y = Number.isFinite(vy) ? vy : 0
  const v = Math.hypot(x, y)
  if (v > K.maxV)
    return [x * K.maxV / v, y * K.maxV / v]
  return [x, y]
}

export function createCharacter(deps: CharacterDeps) {
  const b: BodyState = { x: 0, y: 0, vx: 0, vy: 0 }
  const her: Her = {
    layout: undefined,
    mode: 'stand',
    ground: { kind: 'dock' },
    seat: 0,
    game: false,
    fallingToFloor: false,
    away: false,
    spaceChange: undefined,
    spaceChangedAt: Number.NEGATIVE_INFINITY,
    boardWait: undefined,
    listLost: false,
    missingWindow: undefined,
    recentWindowMotion: undefined,
    stopped: false,
    sitting: undefined,
    held: undefined,
    pendingSeat: undefined,
    wins: [],
    frames: new Map(),
    acc: 0,
    slide: undefined,
    flight: undefined,
    ease: undefined,
    easeFrom: undefined,
    windowSpeed: { x: 0, y: 0 },
    movedAt: Number.NEGATIVE_INFINITY,
    goneSpeed: undefined,
    drag: undefined,
    trip: undefined,
    frontWait: undefined,
  }
  /** Why she leaves a window, for the next frame. */
  let fellWhy: FallReason | undefined
  /** The reason that the follower logged last, just before it calls `fall`. */
  let trackerWhy: string | undefined

  let loop: Timer | undefined
  let loopSeconds = K.dt
  let lastTick = 0
  let jolt: { vx: number, vy: number } | undefined
  let steppedAt = Number.NEGATIVE_INFINITY
  let pending: FrameEvent[] = []
  let seq: { x: number, y: number, kind: string, id: number | undefined, sit: string, full: boolean, walk: string } | undefined
  let dragTimer: Timer | undefined
  const frameHooks = new Set<() => void>()

  // ---------------------------------------------------------------------------
  // The display that she is on
  // ---------------------------------------------------------------------------

  /** The work area that has a point, or else the nearest one. */
  function areaAt(x: number, y: number): Rect {
    const lay = her.layout!
    return lay.areas.reduce((best, area) => distanceTo(area, x, y) < distanceTo(best, x, y) ? area : best)
  }

  /** The frame of a display, and what of it is in use now: a full-screen window takes all of it. */
  function screenOf(lay: Layout, area: Rect) {
    const fullFrame = lay.displayBounds.find(bounds => hasPoint(bounds, area.x + area.w / 2, area.y + area.h / 2))
    return { fullFrame, view: viewport({ frame: area, fullFrame }, fullFrame ? her.wins : undefined) }
  }

  /** From now on the Dock edge and the room above are the ones of this display. The walls are the ones of the desktop. */
  function useArea(area: Rect) {
    if (!her.layout)
      return
    const lay = her.layout
    const { fullFrame, view } = screenOf(lay, area)
    lay.displayArea = area
    lay.fullscreen = view.fullscreen
    lay.workArea = view
    const screens: Screen[] = lay.areas.map((other) => {
      const each = screenOf(lay, other)
      return { bounds: each.fullFrame ?? each.view, world: worldOf(each.view, lay) }
    })
    const figure = { bh: lay.boxHeight, foot: lay.foot, middle: middle() }
    lay.world = { ...worldOf(view, lay), at: (x, base) => across(screens, x, base, figure) }
    const rate = fullFrame ? lay.rates[lay.displayBounds.indexOf(fullFrame)] : undefined
    lay.rate = rate !== undefined && Number.isFinite(rate) ? Math.max(MIN_RATE, Math.min(MAX_RATE, rate)) : MIN_RATE
  }

  /** Takes the display that she is over now. */
  function followDisplay() {
    if (her.layout)
      useArea(areaAt(b.x + middle(), b.y - her.layout.boxHeight / 2))
  }

  /** The world where the box is at `x` with its bottom at `base`. */
  function worldAt(x: number, base: number): World {
    return her.layout!.world.at?.(x, base) ?? her.layout!.world
  }

  /** The middle of the drawn body, from the left edge of the box. */
  function middle(): number {
    return her.layout ? (her.layout.fig.l + her.layout.fig.r) / 2 : 0
  }

  /** Takes the display of the middle of her body when the box is at a window place. */
  function useAreaOfWindow(windowX: number, windowY: number) {
    if (her.layout)
      useArea(areaAt(windowX + middle(), windowY + her.layout.windowHeight - her.layout.boxHeight / 2))
  }

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  function standingOn(): StandingOn {
    if (her.mode !== 'stand')
      return { kind: 'air' }
    if (her.ground.kind === 'window' && her.ground.id !== undefined)
      return { kind: 'window', windowId: her.ground.id }
    return her.ground.kind === 'dock' ? { kind: 'dock' } : { kind: 'air' }
  }

  /**
   * Sends the place of the window. A frame without a change and without an event is not sent,
   * except when `force` is set: the main layer waits for an answer to a grab and a release.
   */
  function emitFrame(events: FrameEvent[] = [], force = false) {
    if (!her.layout || her.stopped)
      return
    const all = [...pending, ...events]
    pending = []
    const now = deps.now()
    const air = her.mode === 'air' ? her.flight : undefined
    let x = air ? air.fromX + (b.x - air.fromX) * air.share : b.x
    let y = (air ? air.fromY + (b.y - air.fromY) * air.share : b.y) - her.layout.windowHeight
    if (her.easeFrom) {
      const dx = her.easeFrom.x - x
      const dy = her.easeFrom.y - y
      her.ease = her.layout.smooth && Math.hypot(dx, dy) > 1.5
        ? { dx, dy, start: now, seconds: her.easeFrom.seconds ?? settleSeconds(dx, dy), shape: her.easeFrom.seconds === undefined ? 'settle' : 'linear' }
        : undefined
      her.easeFrom = undefined
    }
    if (her.ease) {
      const offset = offsetAt(her.ease, now)
      x += offset.x
      y += offset.y
      if (offset.done)
        her.ease = undefined
      else
        startLoop()
    }
    const on = standingOn()
    const id = on.kind === 'window' ? on.windowId : undefined
    const impact = b.hit
    b.hit = undefined
    const sit = her.mode === 'stand' ? her.sitting : undefined
    const sitKey = sit ? (sit.below ? 'board' : 'edge') : ''
    const walk = her.mode === 'stand' && her.trip?.stroll && her.trip.step
      ? { dir: her.trip.stroll.walk.dir, phase: her.trip.step.phase, speed: her.trip.step.speed, loop: her.trip.step.loop, pace: her.trip.stroll.walk.gait }
      : undefined
    const walkKey = walk ? `${walk.dir}:${walk.phase}:${walk.loop}` : ''
    const unchanged = seq !== undefined && seq.x === x && seq.y === y && seq.kind === on.kind && seq.id === id && seq.sit === sitKey && seq.full === her.layout.fullscreen && seq.walk === walkKey
    const jolted = jolt
    jolt = undefined
    if (!force && unchanged && all.length === 0 && !impact && !jolted && her.mode !== 'air')
      return
    seq = { x, y, kind: on.kind, id, sit: sitKey, full: her.layout.fullscreen, walk: walkKey }
    const frame: FrameOut = { x, y, standingOn: on, events: [...new Set(all)].slice(0, 8) }
    if (her.layout.fullscreen)
      frame.fullscreen = true
    if (her.trip)
      frame.own = true
    if (walk)
      frame.walk = walk
    if (fellWhy) {
      frame.fell = fellWhy
      fellWhy = undefined
    }
    if (sit)
      frame.sitting = { below: sit.below }
    if (impact)
      frame.impact = impact
    if (her.mode === 'air') {
      frame.vx = air?.touch ? air.touch.hit.vx : b.vx
      frame.vy = air?.touch ? air.touch.hit.vy : b.vy
      if (air?.eta !== undefined)
        frame.eta = air.eta
    }
    if (jolted)
      frame.jolt = jolted
    deps.emit(frame)
  }

  function syncRate() {
    let hz = SCAN_IDLE_HZ
    if (her.mode !== 'stand' || her.drag)
      hz = SCAN_ACTIVE_HZ
    else if (her.ground.kind === 'window')
      hz = SCAN_ON_WINDOW_HZ
    deps.scanRate(hz)
  }

  // ---------------------------------------------------------------------------
  // Why she left a window
  // ---------------------------------------------------------------------------

  /** Keeps the reason when she is on a window now. A reason is a code of `FALL_REASONS`, maybe with a detail after `:`. */
  function noteFall(why: string | undefined) {
    if (her.mode !== 'stand' || her.ground.kind !== 'window')
      return
    const head = why?.split(':')[0]
    fellWhy = FALL_REASONS.find(reason => reason === head) ?? 'unknown'
  }

  // ---------------------------------------------------------------------------
  // The ground
  // ---------------------------------------------------------------------------

  function platformSegments(): Segment[] {
    return !her.layout || her.layout.fullscreen ? [] : topEdges()
  }

  /** The top edges that she can stand on, whatever her own display shows. */
  function topEdges(): Segment[] {
    if (!her.layout)
      return []
    const platforms = her.wins.map(w => ({ ...w, stand: w.w >= MINW, top: areaAt(w.x + w.w / 2, w.y + 1).y }))
    return segments(platforms, {
      k: 1,
      bh: her.layout.boxHeight,
      foot: her.layout.foot,
      fig: her.layout.fig,
      left: LEFT,
      right: RIGHT,
    }).filter(s => s.y <= worldAt((s.lo + s.hi) / 2, s.y).floor)
  }

  /** The place inside the outer edges of the desktop at the height that she is at. */
  function clampX(x: number): number {
    if (!her.layout)
      return x
    const world = worldAt(x, her.layout.world.floor)
    return Math.max(world.left, Math.min(world.right, x))
  }

  /** The gap between the lowest point of the drawn body and the bottom of the window: the soles of the pose that she has. */
  function bodyFoot(): number {
    return her.layout && her.sitting && her.layout.sit ? her.layout.sit.legFoot : (her.layout?.foot ?? 0)
  }

  function figureRect(): Rect {
    if (!her.layout)
      return { x: b.x, y: b.y, w: 0, h: 0 }
    return figureOf(b.x, b.y, { k: 1, bh: her.layout.boxHeight, foot: bodyFoot(), fig: her.layout.fig })
  }

  /** Ends a slide where it is, on the ground. */
  function stopSlide() {
    if (her.slide)
      b.y = her.slide.ground
    her.slide = undefined
  }

  /** Stops the loop of the flight, of the slide after a landing, and of the way of the window. */
  function stopLoop() {
    loop?.stop()
    loop = undefined
    her.acc = 0
    her.flight = undefined
    stopSlide()
  }

  /** Something else moves her now, so the slide ends where it is. */
  function interruptSlide() {
    if (her.slide)
      stopLoop()
  }

  /** Runs `tick` at the rate of the display, or at the step of the physics when she is not drawn smoothly. */
  function startLoop() {
    if (her.stopped)
      return
    // A walk goes at the rate that the stage draws while she moves, so that the window and the step go together.
    const seconds = her.layout?.smooth && !her.trip?.stroll ? 1 / her.layout.rate : K.dt
    if (loop && seconds === loopSeconds)
      return
    if (loop)
      loop.stop()
    else {
      her.acc = 0
      lastTick = deps.now()
    }
    loopSeconds = seconds
    loop = deps.every(seconds, tick)
  }

  function standOnDock(events: FrameEvent[] = []) {
    if (!her.layout)
      return
    stopLoop()
    her.mode = 'stand'
    her.sitting = undefined
    her.boardWait = undefined
    b.vx = 0
    b.vy = 0
    b.x = clampX(b.x)
    b.y = her.layout.world.floor
    followDisplay()
    b.y = her.layout.world.floor
    her.ground = { kind: 'dock' }
    tracker.onGround('dock')
    syncRate()
    emitFrame(events, true)
  }

  function standOnSegment(segment: Segment, events: FrameEvent[] = []) {
    if (!her.layout)
      return
    const f = segment.id !== undefined ? her.frames.get(segment.id) : undefined
    if (!f || segment.id === undefined)
      return standOnDock(events)
    useArea(areaAt(Math.max(segment.lo, Math.min(segment.hi, b.x)) + middle(), f.y + 1))
    stopLoop()
    her.mode = 'stand'
    her.sitting = undefined
    b.vx = 0
    b.vy = 0
    b.x = Math.max(segment.lo, Math.min(segment.hi, b.x))
    b.y = segment.y
    her.seat = b.x - f.x
    her.ground = { kind: 'window', id: segment.id, f: { ...f }, seatedByDrag: false }
    tracker.onGround('window', segment.id)
    syncRate()
    emitFrame(events, true)
  }

  /** She lands. `lead` is the time since the landing, in seconds, and the slide is that far already. */
  function land(landing: Landing, lead: number) {
    if (her.trip?.flight)
      return landTrip(landing, lead)
    landOn(landing, lead)
  }

  function landOn(landing: Landing, lead: number) {
    const hit = b.hit
    const before = seq
    her.flight = undefined
    followDisplay()
    // A display whose floor is higher than the one that she came from takes her up in a moment, not at once.
    if (her.layout?.smooth && before && before.y - (landing.y - her.layout.windowHeight) > EDGE_STEP)
      her.easeFrom = { x: b.x, y: before.y }
    if (landing.floor === true || landing.id === undefined)
      standOnDock(['landed'])
    else
      standOnSegment(landing, ['landed'])
    if (her.mode === 'stand' && hit?.kind === 'land')
      startSlide(hit.vx, hit.vy, lead, landing.floor === true ? undefined : landing)
  }

  function startSlide(vx: number, vy: number, lead: number, segment: Segment | undefined) {
    const spec = createSlide(vx, vy, K.g)
    if (!spec)
      return
    const range = her.ground.kind === 'window' && segment ? { lo: segment.lo, hi: segment.hi } : undefined
    her.slide = { spec, start: deps.now() - lead, x0: b.x, ground: b.y, range }
    startLoop()
  }

  /** The slide after a landing. She stands already, and the window follows her. */
  function slideTick() {
    const current = her.slide!
    const state = stateAt(current.spec, deps.now() - current.start)
    const { dir } = current.spec
    let x = current.x0 + dir * state.distance
    let stopHere = false
    if (her.ground.kind === 'window') {
      const range = current.range
      if (range && (x < range.lo || x > range.hi)) {
        if (state.speed > SLIDE.leaveSpeed) {
          // Fast: she slides off the edge and falls.
          b.x = x
          b.y = current.ground - state.height
          return startFall(dir * state.speed, 0, ['left-window'], false, 'slid-off')
        }
        x = Math.max(range.lo, Math.min(range.hi, x))
        stopHere = true
      }
    }
    else {
      // The sides are the ones from where she is now, so a slide does not get past a step between two displays.
      const world = worldAt(b.x, current.ground)
      if (x < world.left || x > world.right) {
        x = Math.max(world.left, Math.min(world.right, x))
        stopHere = true
      }
      const floor = worldAt(x, current.ground).floor
      // The floor of the next display is lower: she goes off the step. Higher: she is taken up to it.
      if (floor > current.ground + 1) {
        b.x = x
        b.y = current.ground - state.height
        return startFall(dir * state.speed, 0, [])
      }
      if (floor < current.ground - 1) {
        if (seq)
          her.easeFrom = { x, y: seq.y }
        current.ground = floor
      }
    }
    if (stopHere && current.spec.speed > 0) {
      // She stops at the edge: a wobble, and the hops that are left go on in place.
      if (her.layout?.smooth && state.speed >= K.wallMin / 2)
        jolt = { vx: -dir * state.speed, vy: 0 }
      current.spec = { ...current.spec, speed: 0 }
      current.x0 = x
    }
    b.x = x
    b.y = current.ground - state.height
    if (state.done) {
      b.y = current.ground
      her.slide = undefined
    }
    // Her place on the window goes with her. It is measured from the frame that she was last placed on.
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    else
      followDisplay()
    emitFrame()
  }

  /** The seconds until she lands, from the steps ahead. */
  function timeToLand(world: World, segs: Segment[] | undefined): number | undefined {
    const ahead: BodyState = { x: b.x, y: b.y, vx: b.vx, vy: b.vy }
    for (let count = 1; count <= ETA_STEPS; count++) {
      if (step(ahead, K.dt, world, segs))
        return Math.max(0, count * K.dt - her.acc)
    }
    return undefined
  }

  /** The steps of the flight that are due, and the frame for now. */
  function flyTick(elapsed: number) {
    const lay = her.layout!
    const touch = her.flight?.touch
    if (her.flight && touch) {
      her.acc += elapsed
      if (her.acc < touch.share * K.dt) {
        her.flight.share = her.acc / K.dt / touch.share
        return emitFrame()
      }
      b.hit = touch.hit
      return land(touch.landing, her.acc - touch.share * K.dt)
    }
    her.acc += Math.min(elapsed, 0.25)
    // In a jump of her own she comes down where she aimed, and passes the other edges.
    checkAim()
    const aimed = her.trip?.flight
    const world = aimed ? ownWorld(lay.world) : lay.world
    const segs = aimed ? targetSegments(aimed.leg.to) : her.fallingToFloor ? undefined : platformSegments()
    let from: { x: number, y: number } | undefined
    while (her.acc >= K.dt) {
      her.acc -= K.dt
      from = { x: b.x, y: b.y }
      const landing = step(b, K.dt, world, segs)
      if (!landing)
        continue
      const hit = b.hit
      if (!lay.smooth || !hit || hit.kind !== 'land' || !(hit.vy > 0))
        return land(landing, 0)
      // How much of the step she needed to reach the edge.
      const share = Math.max(0, Math.min(1, (b.y - from.y) / (hit.vy * K.dt)))
      if (her.acc >= share * K.dt)
        return land(landing, her.acc - share * K.dt)
      b.hit = undefined
      her.flight = { fromX: from.x, fromY: from.y, share: her.acc / K.dt / share, touch: { landing, hit, share } }
      return emitFrame()
    }
    followDisplay()
    startLoop()
    if (lay.smooth) {
      if (from)
        her.flight = { fromX: from.x, fromY: from.y, share: 0, eta: timeToLand(world, segs) }
      if (her.flight)
        her.flight.share = her.acc / K.dt
    }
    emitFrame()
  }

  function tick() {
    const t = deps.now()
    const elapsed = Math.max(0, t - lastTick)
    lastTick = t
    if (her.layout && her.mode === 'air')
      return flyTick(elapsed)
    if (her.layout && her.mode === 'stand' && her.trip?.stroll)
      walkTick(elapsed)
    else if (her.layout && her.mode === 'stand' && her.slide)
      slideTick()
    else if (her.layout && her.mode === 'stand' && her.ease)
      emitFrame()
    if (her.mode !== 'air' && !(her.mode === 'stand' && (her.trip?.stroll || her.slide || her.ease)))
      stopLoop()
  }

  function startFall(vx: number, vy: number, events: FrameEvent[], toFloor = false, why?: string) {
    if (!her.layout)
      return
    // Whatever takes her off the ground now, she did not mean it.
    endTrip('interrupted', 'fell')
    noteFall(why)
    her.boardWait = undefined
    if (her.game)
      return standOnDock(events)
    const [cx, cy] = capSpeed(vx, vy)
    // In a hop she falls from where she is.
    const hopping = her.slide !== undefined && b.y < her.slide.ground - 1
    her.slide = undefined
    stopLoop()
    // She leaves a top edge. The landing sweep takes an edge that she is on or above, so she starts one point
    // below it, or she would land on the same edge in the first step.
    if (her.mode === 'stand' && her.ground.kind === 'window' && !hopping)
      b.y += 1
    her.mode = 'air'
    her.recentWindowMotion = undefined
    her.fallingToFloor = toFloor
    her.sitting = undefined
    her.ground = { kind: 'air' }
    b.vx = cx
    b.vy = cy
    tracker.onGround('air')
    syncRate()
    startLoop()
    // Drawn smoothly, she is between the place of the last step and the next one from the first frame on.
    if (her.layout.smooth)
      her.acc = K.dt
    emitFrame(events, true)
  }

  // ---------------------------------------------------------------------------
  // The window under her: her balance
  // ---------------------------------------------------------------------------

  /**
   * The window under her is at a new place. Its speed is kept for a fall. Drawn smoothly: the change of the speed
   * goes to the stage, a hard one makes her step back, and a fast display gets the places between two samples.
   */
  function feelWindow(before: Rect | undefined, now: Rect) {
    if (!before)
      return
    const time = deps.now()
    const gap = time - her.movedAt
    her.movedAt = time
    const seconds = Math.max(1 / 120, Math.min(0.05, gap))
    const speed = { x: (now.x - before.x) / seconds, y: (now.y - before.y) / seconds }
    const last = gap <= WINDOW_GAP_SECONDS ? her.windowSpeed : { x: 0, y: 0 }
    her.windowSpeed = speed
    if (!her.layout?.smooth)
      return
    const change = { vx: speed.x - last.x, vy: speed.y - last.y }
    if (Math.hypot(change.vx, change.vy) >= JOLT_MIN)
      jolt = change
    if (!her.sitting && Math.abs(change.vx) >= STEP_BACK_SPEED && time - steppedAt >= STEP_BACK_EVERY_SECONDS) {
      // Her feet are left behind for half a step.
      steppedAt = time
      her.seat -= Math.sign(change.vx) * STEP_BACK_POINTS
      if (seq)
        her.easeFrom = { x: seq.x, y: seq.y }
    }
    else if (her.layout.rate > MIN_RATE && gap <= WINDOW_GAP_SECONDS && seq) {
      her.easeFrom = { x: seq.x, y: seq.y, seconds: Math.min(gap, 1 / 30) }
    }
    deps.after(WINDOW_STILL_SECONDS, () => {
      if (her.stopped || her.movedAt !== time || her.mode !== 'stand' || her.ground.kind !== 'window')
        return
      // It stopped: she goes on for a moment.
      if (Math.hypot(her.windowSpeed.x, her.windowSpeed.y) >= JOLT_MIN) {
        jolt = { vx: -her.windowSpeed.x, vy: -her.windowSpeed.y }
        her.windowSpeed = { x: 0, y: 0 }
        emitFrame()
      }
    })
  }

  // ---------------------------------------------------------------------------
  // What the tracker needs from her
  // ---------------------------------------------------------------------------

  const port: CharacterPort = {
    ground: () => her.ground,
    windows: () => her.wins,
    lifted: () => her.mode === 'held',
    body: figureRect,
    windowMoved(f: Rect): MoveResult {
      if (!her.layout || her.mode !== 'stand' || her.ground.kind !== 'window')
        return { ok: false, reason: 'not-standing' }
      if (her.ground.id !== undefined && !sameRect(her.ground.f, f)) {
        if (her.trip?.stroll || her.trip?.ledge)
          endTrip('interrupted', 'window-moved')
        interruptSlide()
        feelWindow(her.ground.f, f)
        const now = deps.now()
        if (her.recentWindowMotion?.id === her.ground.id && now - her.recentWindowMotion.at < MISSING_WINDOW_SECONDS)
          her.recentWindowMotion.at = now
        else
          her.recentWindowMotion = { id: her.ground.id, x: b.x, y: b.y, at: now }
      }
      if (her.sitting)
        return seatMoved(f, her.sitting)
      if (f.w < MINW) {
        startFall(0, 0, ['left-window'], false, 'window-too-narrow')
        return { ok: false, reason: 'window-too-narrow' }
      }
      // A window that is dragged to another display takes her to it.
      useArea(areaAt(f.x + her.seat + middle(), f.y + 1))
      const moved = follow({ win: f, scr: her.layout.workArea, k: 1, bh: her.layout.boxHeight, foot: her.layout.foot }, her.seat)
      if (!moved.ok) {
        startFall(0, 0, ['left-window'], false, moved.reason)
        return moved
      }
      b.x = moved.x
      b.y = f.y + her.layout.foot
      her.ground = { ...her.ground, f: { ...f } }
      emitFrame()
      return { ok: true }
    },
    fall(vx = 0, vy = 0, toFloor = false) {
      // Only a window that is gone gives its speed. One that was left on another desktop does not.
      const gone = trackerWhy === 'closed' || trackerWhy === 'minimized' || trackerWhy === 'app-hidden' || trackerWhy === 'window-gone'
      const taken = vx === 0 && vy === 0 && gone ? her.goneSpeed : undefined
      her.goneSpeed = undefined
      if (her.mode === 'stand')
        startFall(taken?.x ?? vx, taken?.y ?? vy, ['left-window'], toFloor, trackerWhy)
    },
    push(dx: number, vx: number) {
      // A window that someone drags does not push her off the board.
      if (!her.layout || her.mode !== 'stand' || onBoard())
        return
      if (her.trip?.stroll || her.trip?.ledge)
        endTrip('interrupted', 'window-moved')
      interruptSlide()
      const wanted = b.x + dx
      const next = clampX(wanted)
      if (her.ground.kind === 'window' && her.ground.id !== undefined && her.ground.f) {
        const f = her.frames.get(her.ground.id) ?? her.ground.f
        const range = her.sitting ? seatRange(f) : { lo: f.x + LEFT - her.layout.fig.l, hi: f.x + f.w - RIGHT - her.layout.fig.r }
        const { lo, hi } = range
        if (next < lo || next > hi) {
          b.x = Math.max(lo, Math.min(hi, next))
          startFall(vx, 0, ['pushed', 'left-window'], false, 'pushed')
          return
        }
        her.seat = next - f.x
      }
      b.x = next
      emitFrame(['pushed'])
    },
    pushed() {},
    toDock() {
      if (her.mode === 'stand') {
        if (her.trip?.stroll || her.trip?.ledge)
          endTrip('interrupted', 'window-moved')
        her.easeFrom = seq && { x: seq.x, y: seq.y }
        noteFall('game')
        standOnDock(['left-window'])
      }
    },
    stay: { active: () => true },
    away: () => her.away,
  }

  const frameTimers = new Set<Timer>()
  const tracker: WindowTracker = createWindowTracker({
    character: () => port,
    now: deps.now,
    after: deps.after,
    every(seconds, fn) {
      if (seconds <= FRAME_HOOK_SECONDS) {
        // The follower reads the snapshots. It runs when a snapshot is new, so a speed is the distance
        // between two real samples, and a timer that beats with the scan does not make false spikes.
        frameHooks.add(fn)
        return { stop: () => void frameHooks.delete(fn) }
      }
      const timer = deps.every(seconds, fn)
      frameTimers.add(timer)
      return { stop: () => { timer.stop(); frameTimers.delete(timer) } }
    },
    windowFrames: () => her.frames,
    findWindow(id) {
      if (!her.frames.has(id))
        return undefined
      return {
        frame: () => her.frames.get(id),
        isFullScreen: () => {
          const frame = her.frames.get(id)
          return covers(frame, frame && her.layout ? areaAt(frame.x + frame.w / 2, frame.y + frame.h / 2) : undefined)
        },
      }
    },
    observe: () => () => {},
    say(line: WindowLine) {
      pending.push(line === 'close' ? 'say-close' : 'say-shake')
      if (her.mode === 'stand')
        emitFrame([], true)
    },
    log(event, detail) {
      if (event === 'window' && typeof detail?.fall === 'string')
        trackerWhy = detail.fall
      deps.log(event, detail)
    },
  }, { read: 'list', game: false })

  // ---------------------------------------------------------------------------
  // The parts of her that are in their own files
  // ---------------------------------------------------------------------------

  const {
    seatRange,
    seatMoved,
    onBoard,
    watchBoard,
    seatCandidate,
    updateSeat,
    clearSeat,
    sitOn,
  } = createSitting({
    her,
    b,
    deps,
    port,
    tracker,
    areaAt,
    useArea,
    middle,
    emitFrame,
    syncRate,
    stopLoop,
    startFall,
    noticeGone,
    windowGone,
  })

  const {
    endTrip,
    walkTick,
    watchStroll,
    checkAim,
    landTrip,
    go,
    stopTrip,
    watchFront,
  } = createTrips({
    her,
    b,
    deps,
    tracker,
    areaAt,
    screenOf,
    followDisplay,
    middle,
    worldAt,
    topEdges,
    platformSegments,
    emitFrame,
    syncRate,
    startLoop,
    stopLoop,
    interruptSlide,
    landOn,
    sitOn,
  })

  // ---------------------------------------------------------------------------
  // From the snapshots to the calls of the tracker
  // ---------------------------------------------------------------------------

  function clearDrag() {
    dragTimer?.stop()
    dragTimer = undefined
    her.drag = undefined
  }

  function endDrag(why: string) {
    const current = her.drag
    if (!current)
      return
    clearDrag()
    if (current.confirmed)
      tracker.onMouse('up')
    deps.log('drag-end', { why })
    syncRate()
  }

  function watchDrag() {
    if (dragTimer)
      return
    dragTimer = deps.every(DRAG_WATCH_SECONDS, () => {
      const current = her.drag
      if (!current)
        return clearDrag()
      if (current.confirmed && deps.now() - current.lastChange > DRAG_END_SECONDS)
        endDrag('still')
    })
  }

  function beginDrag(id: number, first: Rect) {
    const token = {}
    her.drag = { id, first, confirmed: false, lastChange: deps.now(), token }
    syncRate()
    watchDrag()
    // One change only is a move by something else: the keyboard or a window manager.
    deps.after(DRAG_CONFIRM_SECONDS, () => {
      if (!her.drag || her.drag.token !== token || her.drag.confirmed)
        return
      const wasHers = her.ground.kind === 'window' && her.ground.id === id
      clearDrag()
      syncRate()
      if (wasHers)
        tracker.onWindowEvent('moved')
    })
  }

  function confirmDrag(current: DragWatch, rect: Rect) {
    current.confirmed = true
    if (her.ground.kind === 'window' && her.ground.id === current.id) {
      // She follows to where the window is now. The follower starts from that place: it reads this same snapshot
      // at once, so an earlier start would add the next step to this one and double the first speed that it measures.
      port.windowMoved(rect, false)
    }
    // The window that is pressed comes to the front. A window that moves behind the others is an animation.
    if (!(her.ground.kind === 'window' && her.ground.id === current.id) && her.wins[0]?.id !== current.id)
      return
    tracker.onMouse('down')
    tracker.onMouse('dragged')
  }

  /** The window that lost its place: closed or minimized, or hidden together with its application. */
  function windowGone(id: number, before: readonly WindowRect[], after: ReadonlyMap<number, Rect>) {
    const pid = before.find(w => w.id === id)?.pid
    const mates = before.filter(w => w.id !== id && w.pid !== undefined && w.pid === pid)
    // Other windows of the same application that vanished in the same snapshot: the application hid.
    if (mates.length > 0 && mates.every(w => !after.has(w.id)))
      tracker.onAppEvent('hidden')
    else
      tracker.onWindowEvent('destroyed')
  }

  /**
   * Tells that the window under her is gone, at the start of the wait before the fall. A change of desktop goes
   * through the same wait, and is left out: it is reported, or every window of the other applications is gone.
   */
  function noticeGone(id: number | undefined, before: readonly WindowRect[], stillGone: () => boolean) {
    deps.after(LEDGE_NOTICE_SECONDS, () => {
      if (her.stopped || her.away || her.mode !== 'stand' || !stillGone())
        return
      if (her.spaceChange || deps.now() - her.spaceChangedAt < SPACE_GONE_SECONDS)
        return
      const pid = before.find(w => w.id === id)?.pid
      const others = before.filter(w => w.id !== id && w.pid !== pid)
      if (others.length > 0 && others.every(w => !her.frames.has(w.id)))
        return
      emitFrame(['ledge-gone'], true)
    })
  }

  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[]) {
    if (her.mode !== 'stand' || her.spaceChange)
      return
    // A window that is missing under the board is left to `watchBoard`.
    if (onBoard() && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      clearDrag()
      return
    }
    if (her.ground.kind === 'window' && her.ground.id !== undefined && !her.frames.has(her.ground.id)) {
      const id = her.ground.id
      if (her.missingWindow?.id === id)
        return
      clearDrag()
      her.goneSpeed = deps.now() - her.movedAt <= WINDOW_STILL_SECONDS * 2 ? { ...her.windowSpeed } : undefined
      const pending = { id }
      her.missingWindow = pending
      noticeGone(id, prevWins, () => her.missingWindow === pending && !her.frames.has(id))
      deps.after(MISSING_WINDOW_SECONDS, () => {
        if (her.missingWindow !== pending)
          return
        her.missingWindow = undefined
        if (!her.stopped && !her.away && !her.spaceChange && her.mode === 'stand' && her.ground.id === id && !her.frames.has(id))
          windowGone(id, prevWins, her.frames)
      })
      return
    }
    her.missingWindow = undefined
    her.goneSpeed = undefined
    const changed = her.wins.filter((w) => {
      const before = prev.get(w.id)
      return before !== undefined && !sameRect(before, w)
    })
    const front = her.wins[0]?.id
    const prevFront = prevWins[0]?.id

    if (her.drag) {
      const current = her.drag
      const moved = changed.some(w => w.id === current.id)
      if (moved) {
        current.lastChange = deps.now()
        if (!current.confirmed) {
          // A second change in a row: it is a drag.
          const rect = her.frames.get(current.id)
          if (rect && !sameRect(rect, current.first))
            confirmDrag(current, rect)
        }
      }
      return
    }

    if (changed.length === 1) {
      const w = changed[0]!
      beginDrag(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      return
    }
    if (changed.length > 1) {
      // Many windows move at once: a window manager, or a change of desktop. Hers is moved by something else.
      if (her.ground.kind === 'window' && changed.some(w => w.id === her.ground.id))
        tracker.onWindowEvent('moved')
      return
    }
    if (front !== undefined && front !== prevFront)
      tracker.onAppActivated()
  }

  // ---------------------------------------------------------------------------
  // The API of the body process
  // ---------------------------------------------------------------------------

  function setWorld(info: WorldInfo) {
    endTrip('interrupted', 'world-changed')
    interruptSlide()
    const previous = her.layout
    her.layout = layoutOf(info)
    her.away = false
    // She stays on her display. When it is gone, she goes to the main one. While she is held, the pointer
    // says where she is, and her own place is from before the grab.
    if (previous && her.mode === 'held' && her.held) {
      useArea(areaAt(her.held.pointer.x, her.held.pointer.y))
    }
    else {
      const x = previous ? b.x + (previous.fig.l + previous.fig.r) / 2 : info.windowX + middle()
      const y = previous ? b.y - previous.boxHeight / 2 : info.windowY + info.windowHeight - her.layout.boxHeight / 2
      useArea(her.layout.areas.find(area => hasPoint(area, x, y)) ?? her.layout.primary)
    }
    if (!previous) {
      her.mode = 'stand'
      b.x = clampX(info.windowX)
      b.y = her.layout.world.floor
      b.vx = 0
      b.vy = 0
      her.ground = { kind: 'dock' }
      syncRate()
      emitFrame([], true)
      return
    }
    // The window may have another size. The feet and the middle of the window stay where they are.
    b.x = clampX(b.x + (previous.windowWidth - her.layout.windowWidth) / 2)
    // A change of the displays takes her there in a moment. A change of the size is drawn at once.
    if (previous.windowWidth === her.layout.windowWidth && previous.windowHeight === her.layout.windowHeight)
      her.easeFrom = seq && { x: seq.x, y: seq.y }
    if (her.mode === 'stand' && her.ground.kind === 'dock') {
      b.y = her.layout.world.floor
      emitFrame([], true)
    }
    else if (her.mode === 'stand' && her.ground.kind === 'window' && her.ground.id !== undefined) {
      const f = her.frames.get(her.ground.id)
      if (f)
        port.windowMoved(f, true)
      else if (!onBoard())
        startFall(0, 0, ['left-window'], false, 'window-gone')
      watchBoard(her.wins)
    }
    else {
      emitFrame([], true)
    }
  }

  /**
   * She is picked up. `x` and `y` are the pointer and `windowX` and `windowY` the stage window. With them, a window
   * under her is looked at at once, and without them it is looked at with the first `drag` call.
   */
  function grab(x?: number, y?: number, windowX?: number, windowY?: number) {
    if (!her.layout || her.stopped)
      return
    endTrip('interrupted', 'held')
    her.frontWait = undefined
    clearDrag()
    her.boardWait = undefined
    her.mode = 'held'
    her.recentWindowMotion = undefined
    her.sitting = undefined
    her.ground = { kind: 'air' }
    stopLoop()
    her.ease = undefined
    her.easeFrom = undefined
    b.vx = 0
    b.vy = 0
    b.hit = undefined
    her.pendingSeat = undefined
    if (x !== undefined && y !== undefined)
      useArea(areaAt(x, y))
    her.held = x !== undefined && y !== undefined && windowX !== undefined && windowY !== undefined
      ? { pointer: { x, y }, window: { x: windowX, y: windowY } }
      : undefined
    tracker.onGround('air')
    tracker.onLift(true)
    syncRate()
    emitFrame([], true)
    updateSeat()
  }

  /** The pointer and the stage window move while she is held. The line of the seat follows them. */
  function heldMoved(x: number, y: number, windowX: number, windowY: number) {
    if (!her.layout || her.stopped || her.mode !== 'held')
      return
    her.held = { pointer: { x, y }, window: { x: windowX, y: windowY } }
    useArea(areaAt(x, y))
    updateSeat()
  }

  /** `x` and `y` are the pointer at the release. The last `drag` call may be older than it. */
  function release(vx: number, vy: number, windowX?: number, windowY?: number, x?: number, y?: number) {
    const lay = her.layout
    if (!lay || her.stopped)
      return
    const pointer = x !== undefined && y !== undefined ? { x, y } : her.held?.pointer
    // The display of the pointer takes her, and without a pointer the one of the window.
    if (pointer)
      useArea(areaAt(pointer.x, pointer.y))
    else if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined && windowY !== undefined) {
      b.x = clampX(windowX)
      b.y = windowY + lay.windowHeight
      if (pointer && her.held)
        her.held = { pointer, window: { x: windowX, y: windowY } }
    }
    // She sits when the line is solid at the release, for the window that it shows. A line that is not yet solid,
    // or that moved away, means a drop as before: she stands on a top edge that is near, or she falls.
    let seatTgt: SeatTarget | undefined
    if (her.mode === 'held' && her.held && !her.game) {
      const tgt = seatCandidate()
      const final = confirm(her.pendingSeat, tgt, her.held.pointer, deps.now())
      if (final?.ready)
        seatTgt = final.target
    }
    clearSeat()
    // Where the window is now. From here it goes to her place, when that is not where she was let go.
    her.easeFrom = windowX !== undefined && windowY !== undefined ? { x: windowX, y: windowY } : undefined
    her.mode = 'air'
    tracker.onLift(false)
    if (her.game)
      return standOnDock(['landed'])
    if (seatTgt && sitOn(seatTgt))
      return
    const snapped = snap(platformSegments(), b.x, b.y, Math.hypot(...capSpeed(vx, vy)))
    if (snapped)
      return standOnSegment(snapped, ['landed'])
    startFall(vx, vy, [])
  }

  function home(windowX?: number, windowY?: number) {
    if (!her.layout || her.stopped)
      return
    endTrip('interrupted', 'home')
    clearDrag()
    clearSeat()
    // Held, the window is where the caller says. Else it is where the last frame put it.
    const from = her.mode === 'held' && windowX !== undefined && windowY !== undefined
      ? { x: windowX, y: windowY }
      : seq && { x: seq.x, y: seq.y }
    if (windowX !== undefined && windowY !== undefined)
      useAreaOfWindow(windowX, windowY)
    if (windowX !== undefined)
      b.x = windowX
    tracker.onLift(false)
    her.easeFrom = from
    standOnDock(['landed'])
  }

  function setGame(on: boolean) {
    her.game = on
    if (on)
      endTrip('interrupted', 'game')
    tracker.setGame(on)
    if (on && her.layout && her.mode !== 'held' && !(her.mode === 'stand' && her.ground.kind === 'dock')) {
      noteFall('game')
      her.easeFrom = seq && { x: seq.x, y: seq.y }
      standOnDock(['left-window'])
    }
  }

  function onSpaceChange() {
    if (her.stopped)
      return
    endTrip('interrupted', 'space-change')
    // WindowServer moves the old desktop's windows during a full-screen animation
    // before AppKit reports the Space change. Recover the seat if that shift took
    // the character off the display; a seat still on a display keeps its position.
    const origin = her.recentWindowMotion
    her.recentWindowMotion = undefined
    her.missingWindow = undefined
    her.goneSpeed = undefined
    her.spaceChangedAt = deps.now()
    clearDrag()
    const outsideDisplay = her.layout && (b.x < her.layout.world.left || b.x > her.layout.world.right)
    if (her.layout && outsideDisplay && origin && her.mode === 'stand' && her.ground.id === origin.id
      && deps.now() - origin.at < MISSING_WINDOW_SECONDS) {
      useAreaOfWindow(origin.x, origin.y - her.layout.windowHeight)
      b.x = origin.x
      b.y = origin.y
      emitFrame()
    }
    tracker.onSpaceChange()
    const pending = {}
    her.spaceChange = pending
    deps.after(MISSING_WINDOW_SECONDS, () => {
      if (her.spaceChange === pending)
        her.spaceChange = undefined
    })
  }

  function onSnapshot(list: WindowSnapshot) {
    if (her.stopped)
      return
    const ownId = her.layout?.ownWindowId
    const nowAway = ownId !== undefined && !list.some(w => w.id === ownId)
    if (nowAway !== her.away) {
      her.away = nowAway
      deps.log('desktop', { away: her.away })
      onSpaceChange()
    }
    // While the stage is hidden or missing, this list cannot move the character.
    if (her.away) {
      her.boardWait = undefined
      return
    }
    her.listLost = false
    const prev = her.frames
    const prevWins = her.wins
    const nextFrames = new Map<number, Rect>()
    const rows: WindowRect[] = []
    for (const w of list) {
      if (w.id === ownId || w.layer !== 0 || w.w < MIN_WINDOW_SIDE || w.h < MIN_WINDOW_SIDE)
        continue
      nextFrames.set(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      rows.push({ id: w.id, pid: w.pid, x: w.x, y: w.y, w: w.w, h: w.h, opaque: true })
    }
    her.frames = nextFrames
    her.wins = rows
    if (her.layout) {
      const floor = her.layout.world.floor
      useArea(her.layout.displayArea)
      watchStroll(floor)
      if (her.mode === 'stand' && her.ground.kind === 'dock' && her.layout.world.floor !== floor) {
        her.easeFrom = seq && { x: seq.x, y: seq.y }
        standOnDock()
      }
      // A full-screen window came or went, and nothing else may move.
      if (seq && seq.full !== her.layout.fullscreen)
        emitFrame([], true)
    }
    observe(prev, prevWins)
    for (const hook of [...frameHooks])
      hook()
    watchBoard(prevWins)
    watchFront(prevWins)
  }

  /**
   * The window list is not known any more. She forgets the windows and goes to the Dock edge from a window.
   * Until a new snapshot comes, there is no window to stand or to sit on.
   */
  function windowsLost() {
    if (her.stopped)
      return
    endTrip('interrupted', 'windows-lost')
    clearDrag()
    const prevWins = her.wins
    her.wins = []
    her.frames = new Map()
    her.away = false
    if (her.layout)
      useArea(her.layout.displayArea)
    if (her.mode === 'held') {
      updateSeat()
    }
    else if (onBoard()) {
      // A new scanner usually sends a list before the wait is over.
      her.listLost = true
      watchBoard(prevWins)
    }
    else if (her.mode === 'stand') {
      noteFall('windows-lost')
      her.easeFrom = seq && { x: seq.x, y: seq.y }
      standOnDock(['left-window'])
    }
  }

  function stop() {
    her.trip = undefined
    her.frontWait = undefined
    her.stopped = true
    stopLoop()
    her.ease = undefined
    clearDrag()
    clearSeat()
    tracker.onGround('air')
    for (const timer of frameTimers)
      timer.stop()
    frameTimers.clear()
    frameHooks.clear()
  }

  return {
    setWorld,
    grab,
    /** The pointer and the stage window moved while she is held. */
    drag: heldMoved,
    release,
    home,
    go,
    stopTrip,
    setGame,
    onSnapshot,
    onSpaceChange,
    windowsLost,
    stop,
    /** For tests and logs. */
    status() {
      return {
        mode: her.mode,
        ground: { ...her.ground },
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        away: her.away,
        game: her.game,
        dragging: her.drag !== undefined,
        sitting: her.sitting ? { ...her.sitting } : undefined,
        windows: her.wins.length,
      }
    },
  }
}

export type Character = ReturnType<typeof createCharacter>
