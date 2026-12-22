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
 */
import type { Rect, WindowRect } from './geometry'
import type { BodyState, Landing, Segment, World } from './physics'
import type { WindowSnapshot } from './window-scanner'
import type { CharacterPort, GroundState, MoveResult, Timer, WindowLine, WindowTracker } from './window-tracker'

import { follow, LEFT, MINW, RIGHT } from './ground'
import { advance, body as figureOf, K, segments, snap } from './physics'
import { covers, same } from './window-rules'
import { createWindowTracker } from './window-tracker'

/** The scan rates that the character asks for, in Hz. The body process takes the larger of this and the rate that was configured. */
export const SCAN_IDLE_HZ = 5
/** While she stands on a window, a drag of that window is seen early. */
export const SCAN_ON_WINDOW_HZ = 20
/** While she is held or in the air, or a window moves. */
export const SCAN_ACTIVE_HZ = 60

/** A window smaller than this in a direction is not a window for her: it neither holds nor covers her. */
export const MIN_WINDOW_SIDE = 40
/** A change of a window frame below this many points is no change. */
const MOVE_EPSILON = 0.5
/** A window that changed once and does not change in this many seconds was not dragged. */
const DRAG_CONFIRM_SECONDS = 0.25
/** A drag that does not change in this many seconds is over. */
const DRAG_END_SECONDS = 0.2
const DRAG_WATCH_SECONDS = 0.05
/** The tick of the follower in the tracker. It is driven by the snapshots, not by a timer. */
const FRAME_HOOK_SECONDS = 1 / 30

export interface WorldInfo {
  workArea: { x: number, y: number, width: number, height: number }
  windowWidth: number
  windowHeight: number
  /** The top left corner of the stage window. Used when the character has no place yet. */
  windowX: number
  windowY: number
  /** The drawn body in window coordinates. */
  figure: { x: number, y: number, width: number, height: number }
  /** The number of the stage window. It is in the snapshot when the window is on the desktop in front of the user. */
  ownWindowId?: number
}

export type FrameEvent = 'landed' | 'left-window' | 'window-closed' | 'covered' | 'pushed' | 'say-close' | 'say-shake'

export type StandingOn
  = | { kind: 'air' }
    | { kind: 'dock' }
    | { kind: 'window', windowId: number }

export interface FrameOut {
  /** The top left corner of the stage window. */
  x: number
  y: number
  standingOn: StandingOn
  vx?: number
  vy?: number
  events: FrameEvent[]
}

export interface CharacterDeps {
  /** A monotonic clock, in seconds. */
  now: () => number
  after: (seconds: number, fn: () => void) => void
  every: (seconds: number, fn: () => void) => Timer
  /** A short code and small fields. Never a title or a name. */
  log: (event: string, detail?: Record<string, unknown>) => void
  emit: (frame: FrameOut) => void
  /** The scan rate that she needs now. */
  scanRate: (hz: number) => void
}

interface Layout {
  workArea: Rect
  windowWidth: number
  windowHeight: number
  /** The height from the top of the figure to the bottom of the window. */
  boxHeight: number
  /** The gap between the sole and the bottom of the window. */
  foot: number
  fig: { l: number, r: number }
  world: World
  ownWindowId: number | undefined
}

type Mode = 'stand' | 'held' | 'air'

interface DragWatch {
  id: number
  first: Rect
  confirmed: boolean
  lastChange: number
  token: object
}

function layoutOf(info: WorldInfo): Layout {
  const wa = info.workArea
  const figure = info.figure
  const bottom = Math.min(info.windowHeight, figure.y + figure.height)
  const foot = Math.max(0, info.windowHeight - bottom)
  const boxHeight = Math.max(1, info.windowHeight - figure.y)
  const fig = { l: figure.x, r: figure.x + figure.width }
  const left = wa.x - fig.l
  const right = Math.max(left, wa.x + wa.width - fig.r)
  return {
    workArea: { x: wa.x, y: wa.y, w: wa.width, h: wa.height },
    windowWidth: info.windowWidth,
    windowHeight: info.windowHeight,
    boxHeight,
    foot,
    fig,
    world: { left, right, top: wa.y, bh: boxHeight, floor: wa.y + wa.height + foot },
    ownWindowId: info.ownWindowId,
  }
}

/** The speed, capped in length to `K.maxV`. A value that is not finite is zero. */
export function capSpeed(vx: number, vy: number): [number, number] {
  const x = Number.isFinite(vx) ? vx : 0
  const y = Number.isFinite(vy) ? vy : 0
  const v = Math.hypot(x, y)
  if (v > K.maxV)
    return [x * K.maxV / v, y * K.maxV / v]
  return [x, y]
}

function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  return a !== undefined && b !== undefined && same(a, b, MOVE_EPSILON)
}

export function createCharacter(deps: CharacterDeps) {
  let layout: Layout | undefined
  const b: BodyState = { x: 0, y: 0, vx: 0, vy: 0 }
  let mode: Mode = 'stand'
  let ground: GroundState = { kind: 'dock' }
  /** The distance from the left edge of the window to the left edge of the box, while she stands on it. */
  let seat = 0
  let game = false
  let away = false
  let stopped = false

  // The windows that she may stand on or that may cover her: the normal windows, front first.
  let wins: WindowRect[] = []
  let frames = new Map<number, Rect>()

  let loop: Timer | undefined
  let acc = 0
  let lastTick = 0
  let pending: FrameEvent[] = []
  let seq: { x: number, y: number, kind: string, id: number | undefined } | undefined
  let drag: DragWatch | undefined
  let dragTimer: Timer | undefined
  const frameHooks = new Set<() => void>()

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  function standingOn(): StandingOn {
    if (mode !== 'stand')
      return { kind: 'air' }
    if (ground.kind === 'window' && ground.id !== undefined)
      return { kind: 'window', windowId: ground.id }
    return ground.kind === 'dock' ? { kind: 'dock' } : { kind: 'air' }
  }

  /**
   * Sends the place of the window. A frame without a change and without an event is not sent,
   * except when `force` is set: the main layer waits for an answer to a grab and a release.
   */
  function emitFrame(events: FrameEvent[] = [], force = false) {
    if (!layout || stopped)
      return
    const all = [...pending, ...events]
    pending = []
    const x = b.x
    const y = b.y - layout.windowHeight
    const on = standingOn()
    const id = on.kind === 'window' ? on.windowId : undefined
    const unchanged = seq !== undefined && seq.x === x && seq.y === y && seq.kind === on.kind && seq.id === id
    if (!force && unchanged && all.length === 0 && mode !== 'air')
      return
    seq = { x, y, kind: on.kind, id }
    const frame: FrameOut = { x, y, standingOn: on, events: [...new Set(all)].slice(0, 8) }
    if (mode === 'air') {
      frame.vx = b.vx
      frame.vy = b.vy
    }
    deps.emit(frame)
  }

  function syncRate() {
    let hz = SCAN_IDLE_HZ
    if (mode !== 'stand' || drag)
      hz = SCAN_ACTIVE_HZ
    else if (ground.kind === 'window')
      hz = SCAN_ON_WINDOW_HZ
    deps.scanRate(hz)
  }

  // ---------------------------------------------------------------------------
  // The ground
  // ---------------------------------------------------------------------------

  function platformSegments(): Segment[] {
    if (!layout)
      return []
    const top = layout.workArea.y
    const platforms = wins.map(w => ({ ...w, stand: w.w >= MINW, top }))
    return segments(platforms, {
      k: 1,
      bh: layout.boxHeight,
      foot: layout.foot,
      fig: layout.fig,
      left: LEFT,
      right: RIGHT,
    }).filter(s => s.y <= layout!.world.floor)
  }

  function clampX(x: number): number {
    return layout ? Math.max(layout.world.left, Math.min(layout.world.right, x)) : x
  }

  function figureRect(): Rect {
    if (!layout)
      return { x: b.x, y: b.y, w: 0, h: 0 }
    return figureOf(b.x, b.y, { k: 1, bh: layout.boxHeight, foot: layout.foot, fig: layout.fig })
  }

  function stopLoop() {
    loop?.stop()
    loop = undefined
    acc = 0
  }

  function startLoop() {
    if (loop || stopped)
      return
    acc = 0
    lastTick = deps.now()
    loop = deps.every(K.dt, tick)
  }

  function standOnDock(events: FrameEvent[] = []) {
    if (!layout)
      return
    stopLoop()
    mode = 'stand'
    b.vx = 0
    b.vy = 0
    b.on = undefined
    b.x = clampX(b.x)
    b.y = layout.world.floor
    ground = { kind: 'dock' }
    tracker.onGround('dock')
    syncRate()
    emitFrame(events, true)
  }

  function standOnSegment(segment: Segment, events: FrameEvent[] = []) {
    if (!layout)
      return
    const f = segment.id !== undefined ? frames.get(segment.id) : undefined
    if (!f || segment.id === undefined)
      return standOnDock(events)
    stopLoop()
    mode = 'stand'
    b.vx = 0
    b.vy = 0
    b.on = undefined
    b.x = Math.max(segment.lo, Math.min(segment.hi, b.x))
    b.y = segment.y
    seat = b.x - f.x
    ground = { kind: 'window', id: segment.id, f: { ...f }, seatedByDrag: false }
    tracker.onGround('window', segment.id)
    syncRate()
    emitFrame(events, true)
  }

  function land(landing: Landing) {
    if (landing.floor === true || landing.id === undefined)
      standOnDock(['landed'])
    else
      standOnSegment(landing, ['landed'])
  }

  function tick() {
    if (!layout || mode !== 'air')
      return stopLoop()
    const t = deps.now()
    const elapsed = Math.max(0, t - lastTick)
    lastTick = t
    const result = advance(b, acc, elapsed, layout.world, platformSegments())
    acc = result.acc
    if (result.landed) {
      land(result.landed)
      return
    }
    emitFrame()
  }

  function startFall(vx: number, vy: number, events: FrameEvent[]) {
    if (!layout)
      return
    if (game)
      return standOnDock(events)
    const [cx, cy] = capSpeed(vx, vy)
    // She leaves a top edge. The landing sweep takes an edge that she is on or above, so she starts one point
    // below it, or she would land on the same edge in the first step.
    if (mode === 'stand' && ground.kind === 'window')
      b.y += 1
    mode = 'air'
    ground = { kind: 'air' }
    b.vx = cx
    b.vy = cy
    b.on = undefined
    tracker.onGround('air')
    syncRate()
    startLoop()
    emitFrame(events, true)
  }

  // ---------------------------------------------------------------------------
  // What the tracker needs from her
  // ---------------------------------------------------------------------------

  const port: CharacterPort = {
    ground: () => ground,
    windows: () => wins,
    lifted: () => mode === 'held',
    body: figureRect,
    windowMoved(f: Rect): MoveResult {
      if (!layout || mode !== 'stand' || ground.kind !== 'window')
        return { ok: false, reason: 'not-standing' }
      if (f.w < MINW) {
        startFall(0, 0, ['left-window'])
        return { ok: false, reason: 'window-too-narrow' }
      }
      const moved = follow({ win: f, scr: layout.workArea, k: 1, bh: layout.boxHeight, foot: layout.foot }, seat)
      if (!moved.ok) {
        startFall(0, 0, ['left-window'])
        return moved
      }
      b.x = moved.x
      b.y = f.y + layout.foot
      ground = { ...ground, f: { ...f } }
      emitFrame()
      return { ok: true }
    },
    fall(vx = 0, vy = 0) {
      if (mode === 'stand')
        startFall(vx, vy, ['left-window'])
    },
    push(dx: number, vx: number) {
      if (!layout || mode !== 'stand')
        return
      const wanted = b.x + dx
      const next = clampX(wanted)
      if (ground.kind === 'window' && ground.id !== undefined && ground.f) {
        const f = frames.get(ground.id) ?? ground.f
        const lo = f.x + LEFT - layout.fig.l
        const hi = f.x + f.w - RIGHT - layout.fig.r
        if (next < lo || next > hi) {
          b.x = Math.max(lo, Math.min(hi, next))
          startFall(vx, 0, ['pushed', 'left-window'])
          return
        }
        seat = next - f.x
      }
      b.x = next
      emitFrame(['pushed'])
    },
    pushed() {},
    toDock() {
      if (mode === 'stand')
        standOnDock(['left-window'])
    },
    stay: { active: () => true },
    away: () => away,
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
    windowFrames: () => frames,
    findWindow(id) {
      if (!frames.has(id))
        return undefined
      return {
        frame: () => frames.get(id),
        isFullScreen: () => covers(frames.get(id), layout?.workArea),
      }
    },
    observe: () => () => {},
    say(line: WindowLine) {
      pending.push(line === 'close' ? 'say-close' : 'say-shake')
      if (mode === 'stand')
        emitFrame([], true)
    },
    log: deps.log,
  }, { read: 'list', game: false })

  // ---------------------------------------------------------------------------
  // From the snapshots to the calls of the tracker
  // ---------------------------------------------------------------------------

  function clearDrag() {
    dragTimer?.stop()
    dragTimer = undefined
    drag = undefined
  }

  function endDrag(why: string) {
    const current = drag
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
      const current = drag
      if (!current)
        return clearDrag()
      if (current.confirmed && deps.now() - current.lastChange > DRAG_END_SECONDS)
        endDrag('still')
    })
  }

  function beginDrag(id: number, first: Rect) {
    const token = {}
    drag = { id, first, confirmed: false, lastChange: deps.now(), token }
    syncRate()
    watchDrag()
    // One change only is a move by something else: the keyboard or a window manager.
    deps.after(DRAG_CONFIRM_SECONDS, () => {
      if (!drag || drag.token !== token || drag.confirmed)
        return
      const wasHers = ground.kind === 'window' && ground.id === id
      clearDrag()
      syncRate()
      if (wasHers)
        tracker.onWindowEvent('moved')
    })
  }

  function confirmDrag(current: DragWatch) {
    current.confirmed = true
    if (ground.kind === 'window' && ground.id === current.id) {
      // She follows the first change at once. The follower then starts from there, so its speed is real.
      port.windowMoved(current.first, false)
    }
    // The window that is pressed comes to the front. A window that moves behind the others is an animation.
    if (!(ground.kind === 'window' && ground.id === current.id) && wins[0]?.id !== current.id)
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

  function observe(prev: ReadonlyMap<number, Rect>, prevWins: readonly WindowRect[]) {
    if (mode !== 'stand')
      return
    if (ground.kind === 'window' && ground.id !== undefined && !frames.has(ground.id)) {
      clearDrag()
      windowGone(ground.id, prevWins, frames)
      return
    }
    const changed = wins.filter((w) => {
      const before = prev.get(w.id)
      return before !== undefined && !sameRect(before, w)
    })
    const front = wins[0]?.id
    const prevFront = prevWins[0]?.id

    if (drag) {
      const current = drag
      const moved = changed.some(w => w.id === current.id)
      if (moved) {
        current.lastChange = deps.now()
        if (!current.confirmed) {
          // A second change in a row: it is a drag.
          const rect = frames.get(current.id)
          if (rect && !sameRect(rect, current.first))
            confirmDrag(current)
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
      if (ground.kind === 'window' && changed.some(w => w.id === ground.id))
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
    const previous = layout
    layout = layoutOf(info)
    away = false
    if (!previous) {
      mode = 'stand'
      b.x = clampX(info.windowX)
      b.y = layout.world.floor
      b.vx = 0
      b.vy = 0
      ground = { kind: 'dock' }
      syncRate()
      emitFrame([], true)
      return
    }
    // The window may have another size. The feet and the middle of the window stay where they are.
    b.x = clampX(b.x + (previous.windowWidth - layout.windowWidth) / 2)
    if (mode === 'stand' && ground.kind === 'dock') {
      b.y = layout.world.floor
      emitFrame([], true)
    }
    else if (mode === 'stand' && ground.kind === 'window' && ground.id !== undefined) {
      const f = frames.get(ground.id)
      if (f)
        port.windowMoved(f, true)
      else
        startFall(0, 0, ['left-window'])
    }
    else {
      emitFrame([], true)
    }
  }

  function grab() {
    if (!layout || stopped)
      return
    clearDrag()
    mode = 'held'
    ground = { kind: 'air' }
    stopLoop()
    b.vx = 0
    b.vy = 0
    tracker.onGround('air')
    tracker.onLift(true)
    syncRate()
    emitFrame([], true)
  }

  function release(vx: number, vy: number, windowX?: number, windowY?: number) {
    const lay = layout
    if (!lay || stopped)
      return
    if (windowX !== undefined && windowY !== undefined) {
      b.x = clampX(windowX)
      b.y = windowY + lay.windowHeight
    }
    mode = 'air'
    tracker.onLift(false)
    if (game)
      return standOnDock(['landed'])
    const snapped = snap(platformSegments(), b.x, b.y)
    if (snapped)
      return standOnSegment(snapped, ['landed'])
    startFall(vx, vy, [])
  }

  function home(windowX?: number) {
    if (!layout || stopped)
      return
    clearDrag()
    if (windowX !== undefined)
      b.x = windowX
    tracker.onLift(false)
    standOnDock(['landed'])
  }

  function setGame(on: boolean) {
    game = on
    tracker.setGame(on)
    if (on && layout && mode !== 'held' && !(mode === 'stand' && ground.kind === 'dock'))
      standOnDock(['left-window'])
  }

  function onSnapshot(list: WindowSnapshot) {
    if (stopped)
      return
    const ownId = layout?.ownWindowId
    const nowAway = ownId !== undefined && !list.some(w => w.id === ownId)
    if (nowAway !== away) {
      away = nowAway
      deps.log('desktop', { away })
      tracker.onSpaceChange()
    }
    // Her desktop is not in front of the user: the list shows another desktop. She keeps her place.
    if (away)
      return
    const prev = frames
    const prevWins = wins
    const nextFrames = new Map<number, Rect>()
    const rows: WindowRect[] = []
    for (const w of list) {
      if (w.layer !== 0 || w.w < MIN_WINDOW_SIDE || w.h < MIN_WINDOW_SIDE)
        continue
      nextFrames.set(w.id, { x: w.x, y: w.y, w: w.w, h: w.h })
      rows.push({ id: w.id, pid: w.pid, x: w.x, y: w.y, w: w.w, h: w.h, opaque: true })
    }
    frames = nextFrames
    wins = rows
    observe(prev, prevWins)
    for (const hook of [...frameHooks])
      hook()
  }

  function stop() {
    stopped = true
    stopLoop()
    clearDrag()
    tracker.onGround('air')
    for (const timer of frameTimers)
      timer.stop()
    frameTimers.clear()
    frameHooks.clear()
  }

  return {
    setWorld,
    grab,
    release,
    home,
    setGame,
    onSnapshot,
    stop,
    /** For tests and logs. */
    status() {
      return {
        mode,
        ground: { ...ground },
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        away,
        game,
        dragging: drag !== undefined,
        windows: wins.length,
      }
    },
  }
}

export type Character = ReturnType<typeof createCharacter>
