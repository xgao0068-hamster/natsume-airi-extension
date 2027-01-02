/**
 * Going somewhere by herself: the jumps of a trip, the walk along an edge, and what ends them. The two call each
 * other, so they are one part. The rules of a jump are in `hop.ts` and those of a step in `walk.ts`.
 */
import type { Rect, WindowRect } from './geometry'
import type { TripReason } from '../shared/messages'
import type { Leg, Target } from './hop'
import type { BodyState, Landing, Segment, World } from './physics'
import type { SeatTarget, SeatWindow } from './window-seat'
import type { WindowTracker } from './window-tracker'
import type {
  FrameEvent,
  TripCommand,
  Goal,
  Trip,
  Edge,
  StrollPlan,
  Stroll,
  CharacterDeps,
  Layout,
  Her,
} from './character-types'

import {
  SAME_PLACE,
  POINTER_ROOM,
  IN_THE_WAY_SECONDS,
  MAX_LEGS,
  AIM_EPSILON,
  SIT_SHIFT,
  DOWN_STEP,
} from './character-constants'
import { worldOf, hasPoint, distanceTo, sameRect } from './character-layout'
import { MINW } from './ground'
import { HOP, ownWorld, planRoute, solveArc } from './hop'
import { body as figureOf, K } from './physics'
import { atEnd, createWalk, routeWalk, WALK, walkEnd, walkSeconds, walkStep, walkToward } from './walk'
import { same } from './window-rules'
import { SEAT, target as seatTarget } from './window-seat'

/** What this part needs from the rest of the character. */
export interface TripsHost {
  her: Her
  b: BodyState
  deps: CharacterDeps
  tracker: WindowTracker
  areaAt: (x: number, y: number) => Rect
  screenOf: (lay: Layout, area: Rect) => { fullFrame: Rect | undefined, view: Rect & { fullscreen: boolean } }
  followDisplay: () => void
  middle: () => number
  worldAt: (x: number, base: number) => World
  topEdges: () => Segment[]
  platformSegments: () => Segment[]
  emitFrame: (events?: FrameEvent[], force?: boolean) => void
  syncRate: () => void
  startLoop: () => void
  stopLoop: () => void
  interruptSlide: () => void
  landOn: (landing: Landing, lead: number) => void
  sitOn: (tgt: SeatTarget) => boolean
}

export function createTrips(host: TripsHost) {
  const { her, b, deps, tracker, areaAt, screenOf, followDisplay, middle, worldAt, topEdges, platformSegments, emitFrame, syncRate, startLoop, stopLoop, interruptSlide, landOn, sitOn } = host

  // ---------------------------------------------------------------------------
  // Going somewhere by herself
  // ---------------------------------------------------------------------------

  /** Ends the trip that runs, when one does, and tells how. */
  function endTrip(phase: 'failed' | 'interrupted', reason: TripReason, sat = false) {
    const current = her.trip
    if (!current)
      return
    her.trip = undefined
    // A walk stops where she is, at once.
    if (current.stroll)
      emitFrame([], true)
    deps.trip?.({ id: current.command.id, phase, reason, ...(sat ? { sat } : {}) })
  }

  function arrive(sat = false) {
    const current = her.trip
    if (!current)
      return
    her.trip = undefined
    deps.trip?.({ id: current.command.id, phase: 'arrived', ...(sat ? { sat } : {}) })
  }

  /** The figure in screen points when the box is at `x` with its bottom at `y`. */
  function figureAt(lay: Layout, x: number, y: number, sits: boolean): Rect {
    const foot = sits && lay.sit ? lay.sit.legFoot : lay.foot
    return figureOf(x, y, { k: 1, bh: lay.boxHeight, foot, fig: lay.fig })
  }

  function nearPointer(lay: Layout, command: TripCommand, target: Target, sits: boolean): boolean {
    const pointer = command.pointer
    return pointer !== undefined && distanceTo(figureAt(lay, target.x, target.y, sits), pointer.x, pointer.y) < POINTER_ROOM
  }

  /** The range of the box on a top edge, with the margin from its ends. */
  function inside(segment: { lo: number, hi: number }, x: number): number {
    const margin = Math.min(HOP.margin, (segment.hi - segment.lo) / 2)
    return Math.max(segment.lo + margin, Math.min(segment.hi - margin, x))
  }

  /** The work area of the display that a trip goes to. */
  function tripArea(lay: Layout, command: TripCommand): Rect | undefined {
    const x = command.area.x + command.area.width / 2
    const y = command.area.y + command.area.height / 2
    return lay.areas.find(area => hasPoint(area, x, y))
  }

  /** The top edges of a display. The window in front is left out: it is the one that is in use. */
  function restEdges(lay: Layout, area: Rect): Array<Segment & { id: number }> {
    const front = her.wins[0]?.id
    return topEdges().filter((s): s is Segment & { id: number } => {
      const f = s.id === undefined ? undefined : her.frames.get(s.id)
      return f !== undefined && s.id !== front && areaAt(f.x + f.w / 2, f.y + 1) === area
    })
  }

  /** The seats of the windows of a display, but for the one in front, near the place that was asked for. */
  function seats(lay: Layout, area: Rect, x: number): SeatTarget[] {
    const sit = lay.sit
    if (!sit)
      return []
    const { fullFrame, view } = screenOf(lay, area)
    const candidates: SeatWindow[] = her.wins.map(w => ({ ...w, stand: w.w >= MINW }))
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    const reach = { head: (fullFrame ?? area).y + lay.figureTop, seat: view.y + lay.windowHeight - sit.drop }
    const out: SeatTarget[] = []
    for (const w of candidates.slice(1)) {
      const center = Math.max(w.x + half, Math.min(w.x + w.w - half, x))
      const found = seatTarget(candidates, view, sit.k, center, undefined, 0, w.id, undefined, { reach })
      if (found && Math.abs(found.x - x) <= SAME_PLACE)
        out.push(found)
    }
    return out
  }

  /** The place of a trip as the box, or why there is none. */
  function goalOf(command: TripCommand): Goal | TripReason {
    const lay = her.layout!
    const area = tripArea(lay, command)
    if (!area)
      return 'no-screen'
    const { view } = screenOf(lay, area)
    if (view.fullscreen)
      return 'fullscreen'
    const x = command.x - middle()
    if (command.on === 'here') {
      const edge = currentEdge()
      if (!edge)
        return 'no-place'
      const at = Math.max(edge.lo, Math.min(edge.hi, x))
      return { target: { x: at, y: edge.y, lo: edge.lo, hi: edge.hi, ...(edge.id === undefined ? { floor: true } : { id: edge.id }) } }
    }
    const sits = command.pose === 'sit'
    let found: Goal[] = []
    if (command.on === 'floor') {
      // She does not sit on the Dock edge.
      if (sits)
        return 'no-place'
      const world = worldOf(view, lay)
      const at = Math.max(world.left, Math.min(world.right, x))
      found = [{ target: { x: at, y: world.floor, lo: world.left, hi: world.right, floor: true } }]
    }
    else if (sits) {
      const sit = lay.sit
      if (sit) {
        found = seats(lay, area, command.x).map(seat => ({
          seat,
          target: { x: seat.x - sit.center, y: seat.y + sit.drop, lo: seat.lo - sit.center, hi: seat.hi - sit.center, id: seat.id, still: true },
        }))
      }
    }
    else {
      found = restEdges(lay, area).map(s => ({ target: { x: inside(s, x), y: s.y, lo: s.lo, hi: s.hi, id: s.id } }))
    }
    // The nearest to the place that was asked for, and the front one of two that are as near.
    found = found.filter(goal => Math.abs(goal.target.x - x) <= SAME_PLACE)
      .sort((a, b) => Math.abs(a.target.x - x) - Math.abs(b.target.x - x))
    if (found.length === 0) {
      const front = her.wins[0]
      const inFront = command.on === 'window' && front !== undefined && areaAt(front.x + front.w / 2, front.y + 1) === area
        && command.x >= front.x && command.x <= front.x + front.w
      return inFront ? 'front-window' : 'no-place'
    }
    return found.find(goal => !nearPointer(lay, command, goal.target, sits)) ?? 'near-pointer'
  }

  function atGoal(goal: Goal): boolean {
    if (Math.abs(b.x - goal.target.x) >= 10 || Math.abs(b.y - goal.target.y) >= 10)
      return false
    if ((her.sitting !== undefined) !== (goal.seat !== undefined))
      return false
    return goal.target.floor ? her.ground.kind === 'dock' : her.ground.kind === 'window' && her.ground.id === goal.target.id
  }

  /** The goal of a trip from where she is, or why she does not go. */
  function aim(command: TripCommand): Goal | TripReason {
    if (!her.layout)
      return 'no-world'
    if (her.game)
      return 'game'
    if (her.mode !== 'stand' || her.away || her.drag)
      return 'busy'
    const goal = goalOf(command)
    if (typeof goal === 'string')
      return goal
    return atGoal(goal) ? 'already-there' : goal
  }

  /** The jumps from where she is to the goal of a trip, or why there are none. `made` jumps are behind her. */
  function routeOf(command: TripCommand, made = 0): { goal: Goal, legs: Leg[] } | TripReason {
    const goal = aim(command)
    if (typeof goal === 'string')
      return goal
    const lay = her.layout!
    const from = { x: b.x, y: b.y }
    const { target } = goal
    const sameEdge = her.sitting === undefined && goal.seat === undefined && Math.abs(from.y - target.y) < 1
      && (target.floor ? her.ground.kind === 'dock' : her.ground.kind === 'window' && her.ground.id === target.id)

    // Where she may come down on the way: the Dock edge and the other top edges, below the goal or above.
    const area = tripArea(lay, command)!
    const world = worldOf(screenOf(lay, area).view, lay)
    const edges = [
      { lo: world.left, hi: world.right, y: world.floor, floor: true, id: undefined as number | undefined },
      ...restEdges(lay, area).map(s => ({ lo: s.lo, hi: s.hi, y: s.y, floor: false, id: s.id as number | undefined })),
    ]
    const rests: Target[] = []
    for (const edge of edges) {
      for (const aim of new Set([(from.x + target.x) / 2, target.x, from.x].map(x => inside(edge, x)))) {
        const rest: Target = { x: aim, y: edge.y, lo: edge.lo, hi: edge.hi, ...(edge.floor ? { floor: true } : { id: edge.id }) }
        if (!nearPointer(lay, command, rest, false))
          rests.push(rest)
      }
    }
    const legs = planRoute({ from, goal: target, rests, world: ownWorld(lay.world), sameEdge, jumps: made === 0 ? 2 : 1 })
    return legs ? { goal, legs } : 'no-path'
  }

  // ---------------------------------------------------------------------------
  // Walking
  // ---------------------------------------------------------------------------

  /** The Dock edge that she is on. A display beside hers with the floor at the same height is part of it. */
  function floorEdge(lay: Layout): Edge {
    const worldOfArea = (area: Rect) => worldOf(screenOf(lay, area).view, lay)
    const here = areaAt(b.x + middle(), b.y - lay.boxHeight / 2)
    const own = worldOfArea(here)
    const level = (area: Rect) => !screenOf(lay, area).view.fullscreen && Math.abs(worldOfArea(area).floor - own.floor) <= 1
    let left = here
    let right = here
    for (;;) {
      const next = lay.areas.find(area => Math.abs(area.x + area.w - left.x) <= 1 && level(area))
      if (!next)
        break
      left = next
    }
    for (;;) {
      const next = lay.areas.find(area => Math.abs(right.x + right.w - area.x) <= 1 && level(area))
      if (!next)
        break
      right = next
    }
    return { lo: worldOfArea(left).left, hi: worldOfArea(right).right, y: own.floor, window: false }
  }

  /** The edge that she can walk along now: the Dock edge, or the part of the top edge under her that no window hides. */
  function currentEdge(): Edge | undefined {
    if (!her.layout || her.mode !== 'stand' || her.sitting || her.layout.fullscreen)
      return undefined
    if (her.ground.kind === 'dock')
      return floorEdge(her.layout)
    if (her.ground.kind !== 'window' || her.ground.id === undefined)
      return undefined
    const found = platformSegments().find(s => s.id === her.ground.id && b.x >= s.lo - 1 && b.x <= s.hi + 1)
    if (!found)
      return undefined
    // A window may hang off the desktop. She does not walk off with it.
    const world = worldAt(b.x, found.y)
    return { lo: Math.max(found.lo, world.left), hi: Math.min(found.hi, world.right), y: found.y, window: true, id: her.ground.id }
  }

  /** The walk that begins the way to a goal, or `undefined` when she does not walk for it. */
  function strollOf(command: TripCommand, goal: Goal): StrollPlan | undefined {
    const lay = her.layout!
    const edge = currentEdge()
    const stride = lay.stride
    if (!edge || !stride)
      return undefined
    const { target, seat: seatGoal } = goal
    if (command.on === 'here') {
      const way = Math.max(-WALK.far, Math.min(WALK.far, target.x - b.x))
      const plan = walkToward(b.x, b.x + way, edge, stride)
      return plan && { plan, edge, then: 'arrive' }
    }
    const sameEdge = seatGoal
      ? !seatGoal.below && edge.id === seatGoal.id
      : target.floor ? !edge.window && Math.abs(edge.y - target.y) < 1 : edge.id === target.id
    const world = ownWorld(lay.world)
    const found = routeWalk({
      from: { x: b.x, y: edge.y },
      // A seat on her own edge is walked to, and she sits down there.
      goal: seatGoal && sameEdge ? { x: seatGoal.x - middle(), y: edge.y } : target,
      edge,
      sameEdge,
      stride,
      jumps: x => solveArc({ x, y: edge.y }, target, world) !== undefined,
    })
    if (!found || nearPointer(lay, command, { x: found.to, y: edge.y, lo: edge.lo, hi: edge.hi }, false))
      return undefined
    return { plan: found, edge, then: found.jump ? 'jump' : seatGoal ? 'sit' : 'arrive' }
  }

  function beginStroll(current: Trip, next: StrollPlan) {
    const lay = her.layout!
    interruptSlide()
    stopLoop()
    her.ease = undefined
    her.easeFrom = undefined
    her.frontWait = undefined
    const { cycles, dir, to } = next.plan
    // A stop on the way to look round makes two walks of one.
    const now = current.command.pause && !current.paused && cycles >= 4 ? Math.floor(cycles / 2) : cycles
    const gait = current.command.pace ?? 'usual'
    const walk = createWalk(b.x, dir, now, lay.stride!, gait)
    b.x = walk.x0
    current.stroll = { ...next, walk, later: cycles - now }
    current.step = { x: walk.x0, phase: 0, loop: false, speed: 0, done: false }
    const under = next.edge.id === undefined ? undefined : her.frames.get(next.edge.id)
    current.ledge = next.edge.id !== undefined && under ? { id: next.edge.id, frame: { ...under } } : undefined
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    const rect = figureAt(lay, to, next.edge.y, false)
    deps.trip?.({
      id: current.command.id,
      phase: 'walk',
      look: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
      landing: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
      ms: Math.round((walkSeconds(cycles, gait) + (cycles > now ? WALK.pause : 0)) * 1000),
    })
    // The answer to the report may have ended the trip.
    if (her.trip !== current)
      return
    startLoop()
    emitFrame([], true)
  }

  function walkTick(elapsed: number) {
    const current = her.trip!
    const stroll = current.stroll!
    const walked = walkStep(stroll.walk, Math.min(0.1, elapsed))
    current.step = walked
    b.x = walked.x
    if (her.ground.kind === 'window' && her.ground.f)
      her.seat = b.x - her.ground.f.x
    else
      followDisplay()
    emitFrame()
    if (walked.done)
      walkDone(current, stroll)
  }

  /** She stands where a walk ended. */
  function walkDone(current: Trip, stroll: Stroll) {
    current.stroll = undefined
    emitFrame([], true)
    // Whatever runs after a wait is for this trip, and for no walk that began since.
    const later = (seconds: number, fn: () => void) => deps.after(seconds, () => {
      if (her.trip === current && !current.stroll && !current.flight)
        fn()
    })
    if (stroll.later > 0) {
      current.paused = true
      deps.trip?.({ id: current.command.id, phase: 'pause' })
      return later(WALK.pause, () => {
        const edge = currentEdge()
        if (!edge)
          return endTrip('interrupted', her.layout?.fullscreen ? 'fullscreen' : 'window-gone')
        const plan = walkToward(b.x, b.x + stroll.walk.dir * stroll.later * stroll.walk.stride, edge, stroll.walk.stride)
        if (!plan)
          return finishStroll(current, stroll.then)
        beginStroll(current, { plan, edge, then: stroll.then })
      })
    }
    if (atEnd({ dir: stroll.walk.dir, to: b.x }, stroll.edge, stroll.walk.stride)) {
      deps.trip?.({ id: current.command.id, phase: 'edge' })
      return later(WALK.peek, () => afterPeek(current, stroll))
    }
    finishStroll(current, stroll.then)
  }

  /** She looked down at the end of a window: she sits there, goes back, jumps down, or stays. */
  function afterPeek(current: Trip, stroll: Stroll) {
    // The way goes on: to a jump, or into a seat.
    if (stroll.then !== 'arrive')
      return finishStroll(current, stroll.then)
    const { dir, stride } = stroll.walk
    switch (current.command.edge) {
      case 'sit':
        return finishStroll(current, 'sit')
      case 'back': {
        const edge = currentEdge()
        const plan = edge && walkToward(b.x, b.x - dir * WALK.back * stride, edge, stride)
        if (!edge || !plan)
          break
        current.command = { ...current.command, edge: undefined, pause: false }
        return beginStroll(current, { plan, edge, then: 'arrive' })
      }
      case 'down': {
        const lay = her.layout!
        const area = areaAt(b.x + middle(), b.y - lay.boxHeight / 2)
        const command: TripCommand = {
          ...current.command,
          area: { x: area.x, y: area.y, width: area.w, height: area.h },
          x: b.x + middle() + dir * DOWN_STEP,
          on: 'floor',
          pose: 'stand',
          edge: undefined,
          pause: false,
        }
        const route = routeOf(command, current.jumps)
        if (typeof route === 'string')
          break
        current.command = command
        current.ledge = undefined
        return prepareLeg(route.legs)
      }
    }
    arrive()
  }

  /** What comes after a walk: she is there, she sits down, or she jumps on. */
  function finishStroll(current: Trip, then: StrollPlan['then']) {
    if (then === 'sit') {
      const found = seatHere()
      if (found) {
        current.ledge = undefined
        sitOn(found)
        if (her.trip === current)
          arrive(true)
        return
      }
      // A seat that was asked for and is not here is jumped into.
      if (current.command.pose !== 'sit')
        return arrive()
    }
    if (then === 'arrive')
      return arrive()
    const route = routeOf(current.command, current.jumps)
    if (route === 'already-there')
      return arrive()
    if (typeof route === 'string')
      return endTrip('interrupted', route)
    current.ledge = undefined
    prepareLeg(route.legs)
  }

  /** The seat that she can sit down into where she stands on a window, or `undefined`. */
  function seatHere(): SeatTarget | undefined {
    const lay = her.layout
    const sit = lay?.sit
    if (!lay || !sit || her.mode !== 'stand' || her.sitting || her.ground.kind !== 'window' || her.ground.id === undefined)
      return undefined
    const f = her.frames.get(her.ground.id)
    if (!f)
      return undefined
    const { fullFrame, view } = screenOf(lay, areaAt(b.x + middle(), f.y + 1))
    const candidates: SeatWindow[] = her.wins.map(w => ({ ...w, stand: w.w >= MINW }))
    const half = SEAT.boardWidth * sit.k / 2 + 8 * sit.k
    const reach = { head: (fullFrame ?? view).y + lay.figureTop, seat: view.y + lay.windowHeight - sit.drop }
    const here = b.x + sit.center
    const center = Math.max(f.x + half, Math.min(f.x + f.w - half, here))
    const found = seatTarget(candidates, view, sit.k, center, undefined, 0, her.ground.id, undefined, { reach })
    return found && Math.abs(found.x - here) <= SIT_SHIFT ? found : undefined
  }

  /** A walk, or the wait in it, ends when what she stands on changes. It runs with each new window list. */
  function watchStroll(floor: number) {
    const current = her.trip
    if (!current || current.flight || !her.layout || (!current.stroll && !current.ledge))
      return
    if (her.layout.fullscreen)
      return endTrip('interrupted', 'fullscreen')
    const ledge = current.ledge
    if (!ledge) {
      if (her.layout.world.floor !== floor)
        endTrip('interrupted', 'world-changed')
      return
    }
    const f = her.frames.get(ledge.id)
    if (!f)
      return endTrip('interrupted', 'window-gone')
    if (!sameRect(f, ledge.frame))
      return endTrip('interrupted', 'window-moved')
    const stroll = current.stroll
    if (!stroll)
      return
    // A window that came in front may hide the rest of the way.
    const edge = platformSegments().find(s => s.id === ledge.id && b.x >= s.lo - 1 && b.x <= s.hi + 1)
    const to = walkEnd(stroll.walk)
    if (!edge || to < edge.lo - 1 || to > edge.hi + 1)
      endTrip('interrupted', 'window-moved')
  }

  /** She looks to where she will land and crouches, and leaves the ground after a moment. */
  function prepareLeg(legs: Leg[]) {
    const current = her.trip!
    const lay = her.layout!
    const leg = legs[0]!
    const rect = figureAt(lay, leg.to.x, leg.to.y, false)
    deps.trip?.({
      id: current.command.id,
      phase: 'crouch',
      look: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
      landing: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
    })
    deps.after(HOP.crouch, () => {
      if (her.trip === current && !current.flight)
        launch()
    })
  }

  /** She leaves the ground. The way is looked for again: a window may have moved while she crouched. */
  function launch() {
    const current = her.trip!
    const made = current.jumps
    const route = routeOf(current.command, made)
    if (typeof route === 'string')
      return endTrip(made === 0 ? 'failed' : 'interrupted', route)
    if (made + route.legs.length > MAX_LEGS)
      return endTrip(made === 0 ? 'failed' : 'interrupted', 'no-path')
    const leg = route.legs[0]!
    const aim = leg.to.id === undefined ? undefined : her.frames.get(leg.to.id)
    interruptSlide()
    stopLoop()
    her.ease = undefined
    current.jumps += 1
    current.flight = { leg, goal: route.goal, last: route.legs.length === 1, aim: aim && { ...aim } }
    // Not `startFall`: she did not fall, so no reason is kept and nothing is told of a window that she left.
    her.mode = 'air'
    her.boardWait = undefined
    her.frontWait = undefined
    her.recentWindowMotion = undefined
    her.missingWindow = undefined
    her.fallingToFloor = false
    her.sitting = undefined
    her.ground = { kind: 'air' }
    b.vx = leg.arc.vx
    b.vy = leg.arc.vy
    b.hit = undefined
    tracker.onGround('air')
    syncRate()
    startLoop()
    if (her.layout!.smooth)
      her.acc = K.dt
    emitFrame([], true)
  }

  /** The window that she aims at is gone or has moved: from here on she falls as she would. */
  function checkAim() {
    const flying = her.trip?.flight
    if (!flying || flying.leg.to.id === undefined)
      return
    const now = her.frames.get(flying.leg.to.id)
    if (!now || !flying.aim || !same(now, flying.aim, AIM_EPSILON))
      endTrip('interrupted', 'window-gone')
  }

  /** The end of a jump of her own. */
  function landTrip(landing: Landing, lead: number) {
    const current = her.trip!
    const { leg, goal, last } = current.flight!
    const hit = landing.floor === true ? leg.to.floor === true : leg.to.id !== undefined && landing.id === leg.to.id
    if (!hit) {
      endTrip('interrupted', 'missed')
      return landOn(landing, lead)
    }
    current.flight = undefined
    her.flight = undefined
    followDisplay()
    if (last && goal.seat) {
      if (!sitOn(goal.seat)) {
        endTrip('interrupted', 'window-gone')
        return landOn(landing, lead)
      }
    }
    else {
      landOn(landing, lead)
    }
    // Something in the landing may have taken her off again.
    if (her.trip !== current)
      return
    if (current.stopping)
      return endTrip('interrupted', 'stopped')
    if (last)
      return arrive()
    deps.after((her.slide?.spec.seconds ?? 0) + HOP.rest, () => {
      if (her.trip !== current || current.flight)
        return
      const route = routeOf(current.command, current.jumps)
      if (typeof route === 'string')
        return endTrip('interrupted', route)
      prepareLeg(route.legs)
    })
  }

  /** She goes to another place by herself. Every command gets one end: arrived, failed, or interrupted. */
  function go(command: TripCommand) {
    if (her.stopped)
      return
    // In the air she ends the jump that she is in first.
    if (her.trip?.flight) {
      deps.trip?.({ id: command.id, phase: 'failed', reason: 'busy' })
      return
    }
    endTrip('interrupted', 'stopped')
    const goal = aim(command)
    const stroll = typeof goal === 'string' || command.noWalk ? undefined : strollOf(command, goal)
    if (stroll) {
      her.trip = { command, jumps: 0, stopping: false }
      return beginStroll(her.trip, stroll)
    }
    // A walk that was asked for by itself is not made up for with a jump.
    const route = typeof goal === 'string' ? goal : command.on === 'here' ? 'no-place' : routeOf(command)
    if (typeof route === 'string') {
      deps.trip?.({ id: command.id, phase: 'failed', reason: route })
      return
    }
    her.trip = { command, jumps: 0, stopping: false }
    prepareLeg(route.legs)
  }

  function stopTrip(id: number, sit = false) {
    const current = her.trip
    if (current?.command.id !== id)
      return
    if (current.flight) {
      current.stopping = true
      return
    }
    const found = sit ? seatHere() : undefined
    if (!found)
      return endTrip('interrupted', sit ? 'tired' : 'stopped')
    current.stroll = undefined
    current.ledge = undefined
    sitOn(found)
    if (her.trip === current)
      endTrip('interrupted', 'tired', true)
  }

  /** Her window came to the front: the one that is in use now is under her. */
  function watchFront(prevWins: readonly WindowRect[]) {
    const front = her.wins[0]?.id
    if (her.mode !== 'stand' || her.ground.kind !== 'window' || front !== her.ground.id) {
      her.frontWait = undefined
      return
    }
    if (prevWins[0] === undefined || prevWins[0].id === front || her.trip)
      return
    const wait = {}
    her.frontWait = wait
    deps.after(IN_THE_WAY_SECONDS, () => {
      if (her.frontWait !== wait || her.stopped || her.away || her.trip)
        return
      her.frontWait = undefined
      if (her.mode === 'stand' && her.ground.kind === 'window' && her.wins[0]?.id === her.ground.id)
        deps.inTheWay?.()
    })
  }

  return { endTrip, walkTick, watchStroll, checkAim, landTrip, go, stopTrip, watchFront }
}
