import type { Rect, WindowRect } from './geometry'
import type { CharacterPort, MoveResult, Timer, TrackedWindow, WindowTrackerHost } from './window-tracker'
import type { ClimbState, ScreenFacts, VideoState } from './window-rules'

import { describe, expect, it } from 'vitest'

import { climbOk, frontFullscreen, newFront, same, videoOk } from './window-rules'
import { createWindowTracker } from './window-tracker'

// The cases follow the window spec of the original code, in the same order. The cases of the tracker
// use a fake host in place of the operating system.

function base(extra: Partial<ClimbState> = {}): ClimbState {
  return { on: true, ground: 'dock', herIdle: 900, userIdle: 5, now: 100000, ...extra }
}

describe('jump up by herself', () => {
  it('full screen follows the window in use: a window on the second screen, a window that fills the second screen, and another screen that is full screen on its own', () => {
    const main: ScreenFacts = { inFullscreenSpace: true, fullFrame: { x: 0, y: 0, w: 1920, h: 1080 } }
    const second: ScreenFacts = { inFullscreenSpace: false, fullFrame: { x: 1920, y: 0, w: 1920, h: 1080 } }
    let f: Rect = { x: 2020, y: 80, w: 700, h: 500 }
    const check = () => frontFullscreen({
      frontFrame: f,
      screenAt: box => (box.x >= 1920 ? second : main),
      mainScreen: () => main,
    })
    expect(check(), 'the main screen is full screen: a small window on the second screen is still a plain window').toBe(false)
    main.inFullscreenSpace = false
    second.inFullscreenSpace = true
    expect(check(), 'the second screen is in a full-screen space').toBe(true)
    second.inFullscreenSpace = false
    f = second.fullFrame
    expect(check(), 'a borderless window on the second screen').toBe(true)
  })

  it('on, on the Dock, not touched for 10 minutes, the user is at the computer, not jumped this hour: jump', () => {
    expect(climbOk(base()).ok).toBe(true)
    expect(climbOk(base({ lastClimb: 100000 - 3600 })).ok).toBe(true)
  })

  it('the switch is off (the default): no jump', () => {
    expect(climbOk(base({ on: false }))).toEqual({ ok: false, reason: 'off' })
  })

  it('touched within 10 minutes, the user is away, jumped within this hour: no jump', () => {
    expect(climbOk(base({ herIdle: 599 })).ok).toBe(false)
    expect(climbOk(base({ userIdle: 300 })).ok).toBe(false)
    expect(climbOk(base({ lastClimb: 100000 - 3599 }))).toEqual({ ok: false, reason: 'climbed-this-hour' })
  })

  it('a meeting, do-not-disturb, full screen, a game, hidden, busy, not on the Dock any more: no jump', () => {
    for (const k of ['quiet', 'fullscreen', 'gaming', 'hidden', 'busy'] as const)
      expect(climbOk(base({ [k]: true })).ok, k).toBe(false)
    expect(climbOk(base({ ground: 'window' })).ok).toBe(false)
  })
})

function vid(extra: Partial<VideoState> = {}): VideoState {
  return { on: true, video: { playing: true, app: 'com.example.player' }, front: 'com.example.player', ground: 'dock', winId: 7, now: 100000, ...extra }
}

describe('sit on a video window', () => {
  it('the front application plays a video, not full screen, she is on the Dock or on another window: go', () => {
    expect(videoOk(vid()).ok).toBe(true)
    expect(videoOk(vid({ ground: 'window', onId: 3 })).ok).toBe(true)
  })

  it('not playing, the one that plays is not in front, full screen, a game, already on it, sat there within 10 minutes: do not go', () => {
    expect(videoOk(vid({ video: { playing: false, app: 'com.example.player' } })).ok).toBe(false)
    expect(videoOk(vid({ front: 'com.example.other' })).ok).toBe(false)
    expect(videoOk(vid({ fullscreen: true })).ok).toBe(false)
    expect(videoOk(vid({ gaming: true })).ok).toBe(false)
    expect(videoOk(vid({ ground: 'window', onId: 7 })).ok).toBe(false)
    expect(videoOk(vid({ seen: 100000 - 599 })).ok).toBe(false)
    expect(videoOk(vid({ ground: 'card' })).ok).toBe(false)
  })
})

describe('glance at a new window', () => {
  it('only a front window that was not in the last list counts; the first call, with no last list, does not', () => {
    const wins = [{ id: 9 }, { id: 1 }]
    expect(newFront(undefined, wins)).toBeUndefined()
    expect(newFront(new Set([1]), wins)?.id).toBe(9)
    expect(newFront(new Set([1, 9]), wins)).toBeUndefined()
  })
})

describe('the "moved" notice after the release', () => {
  it('within 2 points of the last position read: it is the late notice of the drag, and it does not count; far away: it was moved by the keyboard', () => {
    const a = { x: 100, y: 200, w: 800, h: 600 }
    expect(same(a, { x: 101, y: 198, w: 800, h: 600 })).toBe(true)
    expect(same(a, { x: 400, y: 200, w: 800, h: 600 })).toBe(false)
    expect(same(a, undefined)).toBe(false)
  })
})

// ---------------------------------------------------------------- the tracker

interface FakeTimer extends Timer {
  sec: number
  fn: () => void
  running: boolean
}

interface FakeHost {
  host: WindowTrackerHost
  /** The functions that `after` collected, in order. */
  pending: Array<() => void>
  timers: FakeTimer[]
  reads: { count: number }
  frames: { current: Map<number, Rect> }
  clock: { now: number }
}

/** The newest timer of the period, running or not. A test calls it as the timer would. */
function latest(timers: readonly FakeTimer[], sec: number): () => void {
  const t = [...timers].reverse().find(x => x.sec === sec)
  if (!t)
    throw new Error(`no timer of ${sec} seconds`)
  return t.fn
}

/** Runs the running timers of a period `ticks` times and returns how many callbacks ran. */
function tickEvery(timers: readonly FakeTimer[], sec: number, ticks: number): number {
  let count = 0
  for (let i = 0; i < ticks; i++) {
    for (const t of timers) {
      if (t.running && t.sec === sec) {
        count++
        t.fn()
      }
    }
  }
  return count
}

function fakeHost(n: CharacterPort, win?: TrackedWindow): FakeHost {
  const pending: Array<() => void> = []
  const timers: FakeTimer[] = []
  const reads = { count: 0 }
  const frames = { current: new Map<number, Rect>() }
  const clock = { now: 0 }
  const host: WindowTrackerHost = {
    character: () => n,
    now: () => clock.now,
    after: (_seconds, fn) => { pending.push(fn) },
    every: (sec, fn) => {
      const t: FakeTimer = { sec, fn, running: true, stop() { this.running = false } }
      timers.push(t)
      return t
    },
    windowFrames: () => {
      reads.count++
      return frames.current
    },
    findWindow: id => (id === 7 ? win : undefined),
    observe: () => () => {},
    say: () => {},
    log: () => {},
  }
  return { host, pending, timers, reads, frames, clock }
}

const idleWindow: TrackedWindow = { frame: () => undefined, isFullScreen: () => false }

describe('seat by hand and a desktop switch', () => {
  it('after a desktop switch the same window is checked again, and she leaves the seat only if the window is really gone', () => {
    const original: WindowRect = { id: 7, w: 800, h: 700, x: 120, y: 100 }
    let visible: WindowRect[] = [original]
    let revised: Rect | undefined
    const falls: unknown[] = []
    const n: CharacterPort = {
      ground: () => ({ kind: 'window', id: 7, f: original, seatedByDrag: true }),
      windows: () => visible,
      lifted: () => false,
      windowMoved: (f, final, wins): MoveResult => {
        revised = f
        expect(final).toBe(true)
        expect(wins).toBe(visible)
        return { ok: true }
      },
      body: () => ({ x: 300, y: 120, w: 120, h: 140 }),
      fall: () => { falls.push(true) },
      push: () => {},
      pushed: () => {},
      toDock: () => {},
    }
    const { host, pending } = fakeHost(n, idleWindow)
    const tracker = createWindowTracker(host)
    tracker.onGround('window', 7)
    visible = []
    tracker.onSpaceChange()
    expect(falls, 'the desktops are switching: keep the seat').toHaveLength(0)
    const fullscreen: WindowRect = { id: 7, x: 0, y: 0, w: 1512, h: 982 }
    visible = [fullscreen]
    pending[pending.length - 1]!()
    expect(revised, 'the same window went full screen: adjust to the new frame').toBe(fullscreen)
    expect(falls).toHaveLength(0)
    visible = []
    tracker.onSpaceChange()
    expect(falls).toHaveLength(0)
    pending[pending.length - 1]!()
    expect(falls, 'she leaves the seat only when the window is gone after the switch').toHaveLength(1)
  })

  it('a push watcher that has started stops reading windows when she is picked up', () => {
    // The original case is titled "held for more than 50 ms before she is picked up", but its body
    // does not test the 50 ms. It tests that a held pointer without a drag does not start the frame
    // timer, and that a pick-up stops the push watcher even when one more frame is already queued.
    const frame: WindowRect = { id: 9, x: 10, y: 100, w: 600, h: 400 }
    let held = false
    let pushedCalls = 0
    const n: CharacterPort = {
      lifted: () => held,
      ground: () => ({ kind: 'dock' }),
      windows: () => [frame],
      body: () => frame,
      pushed: () => { pushedCalls++ },
      push: () => {},
      windowMoved: () => ({ ok: true }),
      fall: () => {},
      toDock: () => {},
    }
    const { host, timers, reads, frames, clock } = fakeHost(n)
    frames.current = new Map([[9, { x: 10, y: 100, w: 600, h: 400 }]])
    const tracker = createWindowTracker(host)
    tracker.onMouse('down')
    clock.now += 1
    expect(timers.filter(t => t.sec === 1 / 60), 'held for a second without a drag: no frame timer').toHaveLength(0)
    tracker.onMouse('dragged')
    const tick = latest(timers, 1 / 60)
    tick()
    expect(reads.count, 'holding a window near her reads its position once').toBe(1)
    held = true
    tracker.onLift(true)
    expect(timers.find(t => t.sec === 1 / 60)?.running).toBe(false)
    tick() // even if a frame was already queued
    expect(reads.count).toBe(1)
    expect(pushedCalls).toBe(0)
  })
})

interface Standing {
  away: boolean
  visible: WindowRect[]
  frames: { current: Map<number, Rect> }
  falls: unknown[]
  pushed: number | undefined
  pending: Array<() => void>
  timers: FakeTimer[]
  reads: { count: number }
  tracker: ReturnType<typeof createWindowTracker>
  moved: (fn: CharacterPort['windowMoved']) => void
  switchSpace: () => void
  settle: () => void
  tick: () => void
  down: () => void
  drag: () => void
  frame: () => void
  press: () => void
  release: () => void
}

/**
 * She stands on window 7. `stay`: the feature "stay on her own desktop" exists, and it starts with
 * her desktop away from the user. `drag`: she was put there by hand. `fullscreen`: a full-screen seat.
 */
function standing(o: { stay?: boolean, drag?: boolean, fullscreen?: boolean, body?: Rect }): Standing {
  const f: WindowRect = { id: 7, w: 800, h: 700, x: 120, y: 100 }
  const env = {
    away: true,
    visible: [f] as WindowRect[],
    falls: [] as unknown[],
    pushed: undefined as number | undefined,
    windowMoved: ((): MoveResult => ({ ok: true })) as CharacterPort['windowMoved'],
  }
  const n: CharacterPort = {
    ground: () => ({ kind: 'window', id: 7, f, seatedByDrag: o.drag, fullscreen: o.fullscreen }),
    windows: () => env.visible,
    lifted: () => false,
    pushed: () => {},
    push: (dx) => { env.pushed = dx },
    windowMoved: (...args) => env.windowMoved(...args),
    body: () => o.body ?? { x: 300, y: 300, w: 120, h: 140 },
    fall: () => { env.falls.push(true) },
    toDock: () => {},
    ...(o.stay ? { stay: { active: () => true }, away: () => env.away } : {}),
  }
  const h = fakeHost(n, idleWindow)
  const tracker = createWindowTracker(h.host)
  tracker.onGround('window', 7)
  const e: Standing = {
    get away() { return env.away },
    set away(v) { env.away = v },
    get visible() { return env.visible },
    set visible(v) { env.visible = v },
    frames: h.frames,
    falls: env.falls,
    get pushed() { return env.pushed },
    set pushed(v) { env.pushed = v },
    pending: h.pending,
    timers: h.timers,
    reads: h.reads,
    tracker,
    moved: (fn) => { env.windowMoved = fn },
    switchSpace: () => tracker.onSpaceChange(),
    settle: () => {
      const batch = h.pending.splice(0)
      for (const fn of batch)
        fn()
    },
    tick: () => latest(h.timers, 1)(),
    down: () => tracker.onMouse('down'),
    drag: () => tracker.onMouse('dragged'),
    frame: () => latest(h.timers, 1 / 60)(),
    press: () => { e.down(); e.drag(); e.frame() },
    release: () => tracker.onMouse('up'),
  }
  return e
}

// A native full-screen space shows the menu bar: the application opens a toolbar as a separate window
// in front of the full-screen window and over her figure. It is the title bar of her window, so it does not cover her.
function fullscreenSeat(front: WindowRect): number {
  const e = standing({ drag: true, fullscreen: true, body: { x: 600, y: 13, w: 121, h: 148 } })
  const seat: WindowRect = { id: 7, pid: 4242, x: 0, y: 0, w: 1440, h: 900, opaque: true, stand: true }
  e.visible = [front, seat]
  e.tick()
  return e.falls.length
}

describe('seat in a native full-screen space', () => {
  it('the menu bar comes out and the toolbar slides down: she stays on her seat', () => {
    for (const y of [-43, 0, 30]) { // from sliding to settled
      expect(fullscreenSeat({ id: 8, pid: 4242, x: 0, y, w: 1440, h: 52, opaque: true, stand: false }), `the toolbar at y=${y}`).toBe(0)
    }
  })

  it('a window of another application, or a dialog of the same application, lands on her: she still leaves the seat', () => {
    expect(fullscreenSeat({ id: 8, pid: 500, x: 0, y: 30, w: 1440, h: 52, opaque: true, stand: false }), 'a bar of another application').toBe(1)
    expect(fullscreenSeat({ id: 8, pid: 4242, x: 470, y: 30, w: 500, h: 300, opaque: true, stand: true }), 'a dialog of the same application').toBe(1)
    expect(fullscreenSeat({ id: 8, pid: 4242, x: 0, y: 0, w: 1440, h: 900, opaque: true, stand: true }), 'another full-size window of the same application').toBe(1)
  })
})

describe('follow the window under her', () => {
  it('holding does not start frames; one read of the window list per frame serves both the window under her and a pushing window; the release reads the final position', () => {
    const e = standing({})
    const followed: Array<{ x: number, final: boolean }> = []
    const rows = (a: number, b: number) => new Map<number, Rect>([
      [9, { x: a, y: 100, w: 300, h: 400 }],
      [7, { x: b, y: 100, w: 300, h: 400 }],
    ])
    e.visible = [{ id: 9, x: -20, y: 100, w: 300, h: 400 }]
    e.frames.current = rows(10, 120)
    e.moved((f, final) => {
      followed.push({ x: f.x, final })
      return { ok: true }
    })
    e.down()
    expect(tickEvery(e.timers, 1 / 60, 60), 'a second at rest: no follow or push callbacks').toBe(0)
    expect(e.reads.count).toBe(0)
    e.drag()
    e.drag()
    expect(e.timers.filter(t => t.sec === 1 / 60)).toHaveLength(1)
    e.frame()
    expect(e.reads.count, 'two targets share this read').toBe(1)
    expect(followed[0]!.x).toBe(120)
    expect(e.pushed !== undefined && e.pushed > 0, 'the right edge of the neighbour sweeps into the left of the figure').toBe(true)
    e.frames.current = rows(10, 124)
    e.release()
    expect(followed[followed.length - 1]!.final).toBe(true)
    expect(followed[followed.length - 1]!.x).toBe(124)
    expect(tickEvery(e.timers, 1 / 60, 60), 'frames stop after the release').toBe(0)
  })
})

describe('stay on her own desktop', () => {
  it('she stands on a window and you switch to another desktop (the window list lacks her window): she does not fall; when you switch back and the window is there, she stays', () => {
    for (const drag of [true, false]) {
      const label = drag ? 'put there by hand' : 'jumped there by herself'
      const e = standing({ stay: true, drag })
      e.visible = []
      e.switchSpace()
      e.settle()
      e.tick()
      expect(e.falls, `${label}: switched away, no fall`).toHaveLength(0)
      e.away = false
      e.visible = [{ id: 7, w: 800, h: 700, x: 120, y: 100 }]
      e.switchSpace()
      e.settle()
      e.tick()
      expect(e.falls, `${label}: back again, the window is there, she stays`).toHaveLength(0)
    }
  })

  it('she is not in front of you while you hold the pointer (dragging something in a full-screen app): an unreadable window does not make her fall; in front of you it does', () => {
    const e = standing({ stay: true, drag: true })
    e.visible = []
    e.switchSpace()
    e.press()
    expect(e.falls, 'not in front: no fall judgement').toHaveLength(0)
    e.away = false
    e.press()
    e.release()
    e.settle()
    e.settle()
    expect(e.falls, 'in front, unreadable: the check after the release confirms and she falls').toHaveLength(1)
  })

  it('another application goes full screen (the window list already changed, the active desktop did not): holding, releasing, or the one-second check all wait; when it settles and she is not in front, she does not fall', () => {
    for (const how of ['hold', 'release', 'tick'] as const) {
      const e = standing({ stay: true, drag: true })
      e.away = false
      e.visible = []
      if (how === 'hold') {
        e.press()
        e.release()
      }
      else if (how === 'release') {
        e.release()
      }
      else {
        e.tick()
      }
      expect(e.falls, `${how}: wait during the animation`).toHaveLength(0)
      if (how !== 'tick') {
        e.settle() // the check 0.2 seconds after the release, still in the animation
        expect(e.falls, `${how}: the check in the animation waits too`).toHaveLength(0)
      }
      e.away = true // settled: her desktop is not in front
      e.settle()
      e.settle()
      expect(e.falls, `${how}: settled and not in front: no fall`).toHaveLength(0)
    }
  })

  it('in the animation the seat cannot be recalculated (the usable area of a full-screen desktop): no fall at first; when settled and not in front, none; when still in front and still not fitting, she falls', () => {
    for (const later of ['away', 'front'] as const) {
      const e = standing({ stay: true, drag: true })
      const fell = e.falls
      e.moved((_f, _final, _wins, hold) => {
        if (hold)
          return { ok: false, reason: 'seat-does-not-fit' }
        fell.push('windowMoved') // the real windowMoved makes her fall by itself when the seat does not fit
        return { ok: false, reason: 'seat-does-not-fit' }
      })
      e.away = false
      e.tick()
      expect(e.falls, 'wait in the animation').toHaveLength(0)
      if (later === 'away')
        e.away = true
      e.settle()
      e.settle()
      expect(e.falls, later === 'away' ? 'settled, not in front: no fall' : 'settled, in front, still not fitting: fall').toHaveLength(later === 'away' ? 0 : 1)
    }
  })

  it('the one-second check sees the same problem again and again: it does not push the confirmation back', () => {
    const e = standing({ stay: true, drag: true })
    e.away = false
    e.visible = []
    e.tick()
    e.tick()
    e.tick()
    e.settle()
    expect(e.falls, 'in front and the window is really gone: one confirmation, then she falls').toHaveLength(1)
  })

  it('without the feature: an unreadable window in front of you makes her fall at once, with no wait', () => {
    const e = standing({ stay: false, drag: true })
    e.away = false
    e.visible = []
    e.tick()
    expect(e.falls).toHaveLength(1)
  })

  it('switch back and the window is really gone: she falls as usual', () => {
    const e = standing({ stay: true, drag: true })
    e.visible = []
    e.switchSpace()
    e.settle()
    e.away = false
    e.switchSpace()
    e.settle()
    expect(e.falls, 'the check after switching back waits for the desktop to settle').toHaveLength(0)
    e.settle()
    expect(e.falls, 'a second look: the window is still not there, she falls').toHaveLength(1)
  })

  it('without the feature (she joins all desktops): one that she jumped on by herself falls at once on a desktop switch', () => {
    const e = standing({ stay: false, drag: false })
    e.switchSpace()
    expect(e.falls).toHaveLength(1)
  })
})

describe('during a motion preview: no jump up to a window, no jump to a video window', () => {
  it('while previewing, climbOk and videoOk both refuse, and the reason is previewing', () => {
    expect(climbOk(base({ preview: true }))).toEqual({ ok: false, reason: 'previewing' })
    expect(videoOk(vid({ preview: true }))).toEqual({ ok: false, reason: 'previewing' })
    expect(videoOk(vid({ ground: 'window', onId: 3, preview: true }))).toEqual({ ok: false, reason: 'previewing' })
  })
})

// The cases below cover the parts of the tracker that the original spec does not reach.
describe('tracker: what the original spec leaves out', () => {
  it('a window that is shaken hard drops her with the speed of the window, and she speaks once in three times', () => {
    const f: WindowRect = { id: 7, w: 800, h: 700, x: 120, y: 100 }
    const falls: Array<[number | undefined, number | undefined]> = []
    const said: string[] = []
    const n: CharacterPort = {
      ground: () => ({ kind: 'window', id: 7, f }),
      windows: () => [f],
      lifted: () => false,
      body: () => ({ x: 300, y: 300, w: 120, h: 140 }),
      windowMoved: () => ({ ok: true }),
      fall: (vx, vy) => { falls.push([vx, vy]) },
      push: () => {},
      pushed: () => {},
      toDock: () => {},
    }
    const h = fakeHost(n, idleWindow)
    h.host.say = line => said.push(line)
    const tracker = createWindowTracker(h.host)
    for (let round = 0; round < 3; round++) {
      tracker.onGround('window', 7)
      tracker.onMouse('down')
      h.clock.now += 1
      tracker.onMouse('dragged')
      h.frames.current = new Map([[7, { x: 120, y: 100, w: 800, h: 700 }]])
      latest(h.timers, 1 / 60)()
      for (let step = 1; step <= 4 && falls.length === round; step++) {
        h.clock.now += 1 / 60
        h.frames.current = new Map([[7, { ...f, x: f.x + 100 * step }]]) // 6000 points per second
        latest(h.timers, 1 / 60)()
      }
    }
    expect(falls).toHaveLength(3)
    expect(falls[0]![0]).toBeGreaterThan(3000)
    expect(said, 'the first of three says it').toEqual(['shake'])
  })

  it('a game starts: the push watcher stops, and she on a window goes down to the Dock', () => {
    const f: WindowRect = { id: 7, w: 800, h: 700, x: 120, y: 100 }
    let toDock = 0
    const n: CharacterPort = {
      ground: () => ({ kind: 'window', id: 7, f }),
      windows: () => [f],
      lifted: () => false,
      body: () => ({ x: 300, y: 300, w: 120, h: 140 }),
      windowMoved: () => ({ ok: true }),
      fall: () => {},
      push: () => {},
      pushed: () => {},
      toDock: () => { toDock++ },
    }
    const h = fakeHost(n, idleWindow)
    const tracker = createWindowTracker(h.host)
    tracker.onGround('window', 7)
    expect(tracker.status().id).toBe(7)
    tracker.setGame(true)
    expect(toDock).toBe(1)
    expect(tracker.status().id).toBeUndefined()
  })
})
