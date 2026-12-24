/**
 * The follower of the window she stands on. It keeps her on the top edge of the window she was put
 * on, and decides when she falls: the window is shaken, closed, hidden, covered, or moved by
 * something else. It also reads the windows that other people drag, and pushes her aside when the
 * side of such a window sweeps into her.
 *
 * The tracker does not touch the operating system. The host gives it the clock, timers, the window
 * list, and the character, and sends it the events of the system through the `on...` methods. The
 * host also removes the system watchers that `observe` set up when the tracker stops following.
 *
 * The reasons are short codes for the log. They never contain a window title or an application name.
 */
import type { Rect, WindowRect } from './geometry'
import type { Shaker } from './ground'

import { every, shaker } from './ground'
import { covered, push as pushOffset } from './physics'
import { ownToolbar, same } from './window-rules'

/** The seconds to wait, while she stays on her own desktop, before a missing window counts as gone. */
export const SETTLE_SECONDS = 0.8

export type GroundKind = 'dock' | 'window' | (string & {})

export interface GroundState {
  kind: GroundKind
  id?: number
  /** The frame of the window that she stands on, as of the last update. */
  f?: Rect
  /** She was put there by hand. */
  seatedByDrag?: boolean
  fullscreen?: boolean
  /**
   * She sits on the board below the top edge: a full-screen window, or one at the top of the screen. The character
   * then decides itself when she falls, and the follower neither shakes her off nor checks what covers her.
   */
  board?: boolean
}

export type MoveResult
  = | { ok: true }
    | { ok: false, reason: string }

/** The character, as the tracker needs it. */
export interface CharacterPort {
  ground: () => GroundState
  /** The visible windows, front first. */
  windows: () => WindowRect[]
  /** She is held in the air by the pointer. */
  lifted: () => boolean
  /** The rectangle of the figure. */
  body: () => Rect
  /**
   * The window she stands on moved or changed its size. `final` is true after the drag ends. `wins` is the
   * window list to use. `hold` asks to keep her where she is when the new seat does not fit, until the
   * caller has checked again. `rows` is the frame map of this tick.
   */
  windowMoved: (f: Rect, final: boolean, wins?: readonly WindowRect[], hold?: boolean, rows?: ReadonlyMap<number, Rect>) => MoveResult
  /** She falls. The velocity is the one that she takes with her. */
  fall: (vx?: number, vy?: number, toFloor?: boolean) => void
  /** She is pushed sideways by `dx` points, by a window that moves at `vx` points per second. */
  push: (dx: number, vx: number) => void
  /** The push is over. */
  pushed: () => void
  /** She goes to the Dock without a fall. */
  toDock: () => void
  /** Present when the feature "stay on her own desktop" exists. */
  stay?: { active: () => boolean }
  /** She is on a desktop that is not in front of the user. Present with `stay`. */
  away?: () => boolean
}

export interface TrackedWindow {
  /** The frame, read through the accessibility API. */
  frame: () => Rect | undefined
  isFullScreen: () => boolean
}

export interface Timer {
  stop: () => void
}

/** The line that the character may say. The host decides the text. */
export type WindowLine = 'close' | 'shake'

export interface WindowTrackerHost {
  character: () => CharacterPort | undefined
  /** The clock, in seconds. */
  now: () => number
  /** Runs `fn` once after `seconds`. */
  after: (seconds: number, fn: () => void) => void
  /** Runs `fn` every `seconds` until it is stopped. */
  every: (seconds: number, fn: () => void) => Timer
  /** The frame of every visible window, by id. It is read at most once per frame tick. */
  windowFrames: () => ReadonlyMap<number, Rect>
  /** The window that she stands on, as the accessibility API sees it. */
  findWindow: (id: number, pid: number | undefined) => TrackedWindow | undefined
  /**
   * Starts the system watchers for the window, its application, the front application, the desktops
   * and the pointer. The host calls the tracker's `on...` methods. The returned function stops them.
   */
  observe: (id: number, pid: number | undefined) => () => void
  say: (line: WindowLine) => void
  log: (event: string, detail?: Record<string, unknown>) => void
}

export interface WindowTrackerOptions {
  /** `list` reads the window list. `ax` reads the frame of the accessibility API. Defaults to `list`. */
  read?: 'list' | 'ax'
  /** Seconds. Defaults to `SETTLE_SECONDS`. */
  settle?: number
  /** A game is running now. The watcher for pushing is off. */
  game?: boolean
}

export type MouseKind = 'down' | 'dragged' | 'up'
export type WindowEvent = 'destroyed' | 'minimized' | 'moved' | 'resized'
export type AppEvent = 'hidden' | 'focused-window-changed'

/** Why the tracker looks at the windows again. */
export type CheckReason = 'release' | 'window-moved' | 'window-switched' | 'app-activated' | 'space-change' | 'new-window'

const FRAME_SECONDS = 1 / 60

interface TrackState {
  id: number | undefined
  win: TrackedWindow | undefined
  disposers: Array<() => void>
  dragging: boolean
  shaker: Shaker | undefined
  down: boolean
  last: { x: number, y: number, t?: number } | undefined
  v: [number, number]
  /** Set while a desktop switch settles. */
  spaceCheck: object | undefined
  /** Set while the tracker waits to confirm that the window is gone. */
  confirm: object | undefined
}

export function createWindowTracker(host: WindowTrackerHost, options: WindowTrackerOptions = {}) {
  const readMode = options.read ?? 'list'
  const settleSeconds = options.settle ?? SETTLE_SECONDS
  const st: TrackState = {
    id: undefined,
    win: undefined,
    disposers: [],
    dragging: false,
    shaker: undefined,
    down: false,
    last: undefined,
    v: [0, 0],
    spaceCheck: undefined,
    confirm: undefined,
  }
  // A window that someone else drags and that may push her.
  const pushing: { id: number | undefined, f: Rect | undefined, t: number } = { id: undefined, f: undefined, t: 0 }
  let sayClose: (() => boolean) | undefined
  let sayShake: (() => boolean) | undefined
  let frameTimer: Timer | undefined
  let awaitingDrag = false
  let pushEnabled = !options.game

  function own(dispose: () => void) {
    st.disposers.push(dispose)
  }

  function stopUnusedFrames() {
    if (!st.dragging && pushing.id === undefined && frameTimer) {
      frameTimer.stop()
      frameTimer = undefined
    }
  }

  function stopTrack() {
    st.dragging = false
    stopUnusedFrames()
    for (const dispose of st.disposers) {
      try {
        dispose()
      }
      catch {}
    }
    st.disposers = []
    st.id = undefined
    st.win = undefined
    st.down = false
    st.last = undefined
    st.spaceCheck = undefined
    st.confirm = undefined
  }

  function readFrame(rows?: ReadonlyMap<number, Rect>): Rect | undefined {
    if (readMode === 'ax')
      return st.win?.frame()
    if (st.id === undefined)
      return undefined
    return (rows ?? host.windowFrames()).get(st.id)
  }

  function away(): boolean {
    return host.character()?.away?.() ?? false
  }

  function staying(): boolean {
    return host.character()?.stay?.active() ?? false
  }

  /** She falls. `vx` and `vy` are the velocity that she takes: the velocity of the window when it is shaken. */
  function drop(why: string, line?: WindowLine, vx?: number, vy?: number) {
    const n = host.character()
    if (!n || n.ground().kind !== 'window')
      return stopTrack()
    host.log('window', { fall: why, staying: staying() || undefined })
    stopTrack()
    n.fall(vx, vy, why === 'window-hidden-after-space-change')
    if (line) {
      sayClose ??= every(3)
      sayShake ??= every(3)
      if ((line === 'close' && sayClose()) || (line === 'shake' && sayShake()))
        host.say(line)
    }
  }

  /** The second look after the wait. It only logs, then lets her fall. */
  function confirmed(why: CheckReason): boolean {
    host.log('window', { confirm: why })
    return true
  }

  /**
   * The visible window list can lack her window because the desktops are switching, for example while another application
   * goes full screen. Then "gone" or "covered" may be wrong, so the tracker waits `settle` seconds and
   * looks once more (`again` is true then). A wait that has started is not started again, so the
   * check every second does not push the confirmation back. It returns true when she may fall now.
   * Without the feature, she follows to the desktop in front, and falls at once.
   */
  function settled(why: CheckReason, again?: boolean): boolean {
    if (!staying())
      return true
    if (again)
      return confirmed(why)
    if (st.confirm)
      return false
    const token = {}
    const id = st.id
    st.confirm = token
    host.log('window', { wait: why })
    host.after(settleSeconds, () => {
      if (st.confirm !== token || st.id !== id)
        return
      st.confirm = undefined
      checkCovered(why, true)
    })
    return false
  }

  /** Whether the top edge under her is still exposed: she falls when a window in front hides her figure. */
  function checkCovered(why: CheckReason, again?: boolean) {
    const n = host.character()
    const ground = n?.ground()
    if (!(n && ground && st.id !== undefined && ground.kind === 'window') || ground.board || st.spaceCheck)
      return
    if (away())
      return
    const wins = n.windows()
    const idx = wins.findIndex(w => w.id === st.id)
    const here = wins[idx]
    if (!here) {
      if (!settled(why, again))
        return
      return drop(why === 'space-change' ? 'window-hidden-after-space-change' : 'window-gone')
    }
    if (ground.seatedByDrag) {
      const hold = staying() && !again // the seat does not fit: do not fall yet, wait for the confirmation
      const moved = n.windowMoved(here, true, wins, hold)
      if (!moved.ok) {
        if (hold) {
          settled(why)
          return
        }
        if (again && staying())
          confirmed(why)
        host.log('window', { fall: moved.reason })
        return stopTrack()
      }
    }
    const front: WindowRect[] = [] // the windows in front of hers that can cover her
    for (let i = 0; i < idx; i++) {
      const w = wins[i]
      if (w && !(ground.fullscreen && ownToolbar(here, w)))
        front.push(w)
    }
    if (covered(n.body(), front, front.length)) {
      if (!settled(why, again))
        return
      return drop(`covered:${why}`)
    }
  }

  function frameTick(rows?: ReadonlyMap<number, Rect>) {
    const f = readFrame(rows)
    if (!f) {
      // An unreadable window may be a desktop switch in progress.
      // Skip this frame. The check after the release decides.
      if (staying())
        return
      return drop('unreadable')
    }
    const t = host.now()
    if (st.last && st.last.t !== undefined && t > st.last.t)
      st.v = [(f.x - st.last.x) / (t - st.last.t), (f.y - st.last.y) / (t - st.last.t)]
    st.last = { x: f.x, y: f.y, t }
    const n = host.character()
    if (!n)
      return stopTrack()
    const why = n.ground().board ? undefined : st.shaker?.feed(f.x, f.y, t)
    if (why)
      return drop(`shaken:${why}`, 'shake', st.v[0], Math.min(0, st.v[1]))
    const moved = n.windowMoved(f, false, undefined, undefined, rows)
    if (!moved.ok) {
      host.log('window', { fall: moved.reason })
      stopTrack()
    }
  }

  function followMouse(kind: MouseKind) {
    if (kind === 'down') {
      st.down = true
      st.dragging = false
      stopUnusedFrames()
      st.shaker?.reset()
      const f = host.character()?.ground().f
      st.last = f ? { x: f.x, y: f.y } : undefined
    }
    else if (kind === 'dragged') {
      if (st.down && !st.dragging) {
        st.dragging = true
        if (st.last) {
          st.last.t = host.now()
          st.shaker?.feed(st.last.x, st.last.y, st.last.t)
        }
        startFrames()
      }
    }
    else {
      st.down = false
      st.dragging = false
      stopUnusedFrames()
      const f = st.id !== undefined ? readFrame() : undefined
      // While she stays on her own desktop, a seat that does not fit is left to the check below.
      if (f && !st.spaceCheck && !away())
        host.character()?.windowMoved(f, true, undefined, staying())
      host.after(0.2, () => checkCovered('release'))
    }
  }

  function stopPush() {
    if (pushing.id !== undefined) {
      const n = host.character()
      if (n && !n.lifted())
        n.pushed()
    }
    pushing.id = undefined
    pushing.f = undefined
    stopUnusedFrames()
  }

  function pushTick(rows?: ReadonlyMap<number, Rect>) {
    const n = host.character()
    if (!n || n.lifted() || pushing.id === undefined)
      return stopPush()
    const f = (rows ?? host.windowFrames()).get(pushing.id)
    if (!f)
      return stopPush()
    const t = host.now()
    const g = n.ground().kind
    if ((g === 'dock' || g === 'window') && pushing.f) {
      const dx = pushOffset(n.body(), pushing.f, f)
      if (dx !== 0)
        n.push(dx, (f.x - pushing.f.x) / Math.max(0.001, t - pushing.t))
    }
    pushing.f = f
    pushing.t = t
  }

  /** One timer serves both: following the window under her, and reading a window that pushes. They share one read of the window list. */
  function startFrames() {
    if (frameTimer)
      return
    frameTimer = host.every(FRAME_SECONDS, () => {
      const follow = st.dragging && !st.spaceCheck && !away()
      let rows: ReadonlyMap<number, Rect> | undefined
      if (pushing.id !== undefined || (follow && readMode !== 'ax'))
        rows = host.windowFrames()
      if (follow)
        frameTick(rows)
      if (pushing.id !== undefined)
        pushTick(rows)
    })
  }

  function pushMouse(kind: MouseKind) {
    if (kind === 'down') {
      if (pushing.id !== undefined)
        stopPush()
      awaitingDrag = true
    }
    else if (kind === 'up') {
      awaitingDrag = false
      if (pushing.id !== undefined) {
        pushTick(host.windowFrames())
        stopPush()
      }
    }
    else if (awaitingDrag) {
      // The window that was pressed has the click now. Its frame is the start of the push.
      awaitingDrag = false
      const n = host.character()
      if (!n || n.lifted() || (n.ground().kind !== 'dock' && n.ground().kind !== 'window'))
        return
      const w = n.windows()[0]
      if (!w || w.id === st.id)
        return
      const b = n.body()
      if (!(w.y < b.y + b.h + 50 && w.y + w.h > b.y - 50))
        return
      if (Math.max(w.x - (b.x + b.w), b.x - (w.x + w.w)) > 400)
        return
      pushing.id = w.id
      pushing.f = w
      pushing.t = host.now()
      startFrames()
    }
  }

  function track(id: number) {
    stopTrack()
    const n = host.character()
    if (!n)
      return
    const pid = n.windows().find(w => w.id === id)?.pid
    const win = host.findWindow(id, pid)
    if (!win)
      return
    st.id = id
    st.win = win
    st.shaker = shaker(3000, 0.5, 2)
    own(host.observe(id, pid))
    // A safety check every second: a new window may cover her.
    const timer = host.every(1, () => {
      if (!st.down)
        checkCovered('new-window')
    })
    own(() => timer.stop())
    host.log('window', { stand: id })
  }

  return {
    /** The ground under her changed. */
    onGround(kind: GroundKind, id?: number) {
      if (kind === 'window' && id !== undefined)
        track(id)
      else
        stopTrack()
    },

    /** The pointer: one stream for both the follower and the pusher. */
    onMouse(kind: MouseKind) {
      if (pushEnabled)
        pushMouse(kind)
      if (st.id !== undefined)
        followMouse(kind)
    },

    /** A notification of the window that she stands on. */
    onWindowEvent(event: WindowEvent) {
      if (st.id === undefined)
        return
      if (event === 'destroyed')
        return drop('closed', 'close')
      if (event === 'minimized')
        return drop('minimized', 'close')
      if ((event === 'moved' || event === 'resized') && !st.down) {
        const g = host.character()?.ground()
        if (!g)
          return
        if (g.seatedByDrag) {
          const id = st.id
          host.after(0.2, () => {
            if (st.id === id)
              checkCovered('window-moved')
          })
          return
        }
        if (st.win?.isFullScreen())
          return drop('fullscreen')
        const f = st.win?.frame()
        if (f && !same(f, g.f))
          return drop('moved-by-other')
      }
    },

    /** A notification of the application of the window that she stands on. */
    onAppEvent(event: AppEvent) {
      if (st.id === undefined)
        return
      if (event === 'hidden')
        return drop('app-hidden')
      host.after(0.15, () => checkCovered('window-switched'))
    },

    /** Another application became the front application. The host leaves out the character's own application. */
    onAppActivated() {
      if (st.id === undefined)
        return
      host.after(0.15, () => checkCovered('app-activated'))
    },

    /** The active desktop of some screen changed. */
    onSpaceChange() {
      awaitingDrag = false
      st.down = false
      st.dragging = false
      stopPush()
      if (st.id === undefined)
        return
      const n = host.character()
      st.confirm = undefined
      if (away()) { // The stage is missing from the snapshot.
        st.spaceCheck = undefined
        return
      }
      // Without the feature she follows to the new desktop, so a window that she jumped on is not here: she falls.
      if (!n?.ground().seatedByDrag && !staying())
        return drop('space-change')
      // The watched window may be on another screen, or may be entering full screen. Wait until the
      // switch settles, then calculate again from the visible windows.
      const pending = {}
      st.spaceCheck = pending
      host.after(0.6, () => {
        if (st.spaceCheck !== pending)
          return
        st.spaceCheck = undefined
        checkCovered('space-change')
      })
    },

    /** She is picked up or put down. */
    onLift(up: boolean) {
      if (up) {
        awaitingDrag = false
        stopPush()
      }
    },

    /** A game starts or ends. The pusher is off during a game, and she goes down to the Dock. */
    setGame(on: boolean) {
      if (on) {
        awaitingDrag = false
        stopPush()
        pushEnabled = false
        const n = host.character()
        if (n && n.ground().kind === 'window') {
          stopTrack()
          n.toDock()
        }
      }
      else {
        pushEnabled = true
      }
    },

    /** For tests and logs: the window that is followed, and whether the pointer is down. */
    status() {
      return { id: st.id, down: st.down, read: readMode }
    },
  }
}

export type WindowTracker = ReturnType<typeof createWindowTracker>
