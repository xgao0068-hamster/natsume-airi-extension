/**
 * The small desktop of the offline preview: three displays of 1920 by 1080 side by side, a few windows, and
 * where she is on them, with her trail. She is the character of the body process, so a throw here flies, slides,
 * and lands as on the desktop. The stage in the frame above gets the messages that the main layer would send.
 */

import type { Character, FrameOut } from '../../body/character'
import type { Director } from '../../main/director'
import type { StageInbound, StageOutbound } from '../../shared/messages'

import { createCharacter } from '../../body/character'
import { CADENCE, loopAt, WALK } from '../../body/walk'
import { DragTracker, withSway } from '../../main/drag-tracker'
import { THROW_SPEED } from '../../shared/performances'
import type { Outline } from '../../shared/stage-frame'
import { feetIn, frameIn, outlineInWindow, windowSizeFor } from '../../shared/stage-frame'
import { createRoamDesk } from './roam'

const SCREENS = [
  { label: '左屏 60Hz', rate: 60, x: -1920, top: 25, bottom: 1080 },
  { label: '主屏 144Hz', rate: 144, x: 0, top: 25, bottom: 1010 },
  { label: '右屏 60Hz', rate: 60, x: 1920, top: 25, bottom: 1080 },
]
const BOUNDS = SCREENS.map(screen => ({ x: screen.x, y: 0, width: 1920, height: 1080 }))
const AREAS = SCREENS.map(screen => ({ x: screen.x, y: screen.top, width: 1920, height: screen.bottom - screen.top }))
const WINDOW = windowSizeFor(0.6)
/** Her feet in her window: the body process is told of those. */
const FEET = feetIn(WINDOW)
/** One point of the desktop on the canvas. */
const SCALE = 1 / 6
const TRAIL_SECONDS = 4
const SNAPSHOT_MS = 50
const AIR_SEND_MS = 33
/** The share of the usual speed that the slow motion of the walk runs at. */
const SLOW = 0.25

interface Win { id: number, x: number, y: number, w: number, h: number }

const WINDOWS: readonly Win[] = [
  { id: 11, x: -1500, y: 560, w: 800, h: 360 },
  { id: 12, x: 420, y: 620, w: 800, h: 320 },
  { id: 13, x: 2500, y: 480, w: 760, h: 420 },
  // At the top of its display: she sits on the swing below its top edge.
  { id: 14, x: 1360, y: 40, w: 460, h: 330 },
]

const STEP: Win = { id: 15, x: 1180, y: 780, w: 420, h: 200 }

export interface DeskOptions {
  canvas: HTMLCanvasElement
  send: (message: StageInbound) => void
  director: Director
  say: (text: string) => void
  /** The place of her window moved, or she was put at another. */
  moved: (x: number) => void
}

export function createDesk({ canvas, send, director, say, moved }: DeskOptions) {
  let windows = WINDOWS.map(window => ({ ...window }))
  let figure: Outline | undefined
  let character: Character | undefined
  let place = { x: 852 - frameIn(WINDOW).x, y: SCREENS[1]!.bottom - WINDOW.height }
  let trail: Array<{ x: number, y: number, at: number }> = []
  let hint: { x1: number, x2: number, y: number } | undefined
  let motion: string = 'standing'
  let airSentAt = 0
  /** The stage shows a walk now. */
  let walking = false
  const timers = new Set<number>()
  const drag = new DragTracker()
  /** From the screen of the browser to the desktop, for a drag with the mouse in the frame. */
  let hand = { x: 0, y: 0 }
  let dragged = false

  function later(ms: number, run: () => void): void {
    const id = window.setTimeout(() => {
      timers.delete(id)
      run()
    }, ms)
    timers.add(id)
  }

  /** The clock of the body, in milliseconds, which can go slower so that her steps can be looked at. */
  let clock = { real: performance.now(), body: performance.now(), rate: 1 }
  const bodyNow = (): number => clock.body + (performance.now() - clock.real) * clock.rate
  /** She walks on the spot, one cycle after another. Her window does not move. */
  let spot: { dir: -1 | 1, gone: number, cycles: number, at: number } | undefined
  let spotDir: -1 | 1 = 1

  function spotTick(now: number): void {
    if (!spot)
      return
    // Nothing moves before `at`: she turns to her side first.
    const elapsed = Math.min(0.1, Math.max(0, now - spot.at) / 1000)
    spot.at = Math.max(spot.at, now)
    const cadence = CADENCE.usual * clock.rate
    spot.gone = Math.min(spot.cycles, spot.gone + elapsed * cadence)
    const done = spot.gone >= spot.cycles
    const speed = done || elapsed === 0 ? 0 : spot.dir * (figure?.stride ?? 0) * cadence
    send({ v: 1, type: 'walk.set', dir: spot.dir, phase: done ? 0 : spot.gone % 1, speed, loop: !done && loopAt(spot.gone, spot.cycles), pace: 'usual' })
    if (done) {
      send({ v: 1, type: 'walk.set', dir: 0 })
      spot = undefined
      return
    }
    window.requestAnimationFrame(spotTick)
  }

  function walkOnSpot(dir: -1 | 1): void {
    const running = spot !== undefined
    spotDir = dir
    spot = { dir, gone: 0, cycles: Number.POSITIVE_INFINITY, at: performance.now() + WALK.lead * 1000 }
    if (!running)
      window.requestAnimationFrame(spotTick)
  }

  /** Toward a side: on the spot when she walks there already, else along her edge. */
  function walk(dir: -1 | 1): void {
    if (spot)
      walkOnSpot(dir)
    else
      roam.walk({ by: dir * 300 })
  }

  /** Starts to walk on the spot, or lets her end the cycle that she is in and stop. */
  function toggleSpot(): boolean {
    if (!spot || spot.cycles !== Number.POSITIVE_INFINITY) {
      roam.cancel()
      walkOnSpot(spotDir)
      return true
    }
    spot.cycles = Math.ceil(spot.gone + WALK.loopAt)
    return false
  }

  function toggleSlow(): boolean {
    clock = { real: performance.now(), body: bodyNow(), rate: clock.rate === 1 ? SLOW : 1 }
    return clock.rate !== 1
  }

  const roam = createRoamDesk({
    character: () => character,
    /** The drawn body on the desktop. */
    figure: () => figure && { x: place.x + figure.rect.x, y: place.y + figure.rect.y, width: figure.rect.width, height: figure.rect.height },
    posture: () => dragged || motion === 'held' ? 'held' : motion === 'air' ? 'air' : motion === 'sitting' ? 'sitting' : 'standing',
    screens: AREAS,
    windows: () => windows,
    send,
    director,
    say,
  })

  function setMotion(message: Omit<Extract<StageInbound, { type: 'motion.set' }>, 'v' | 'type'>, own = false): void {
    motion = message.state
    if (motion !== 'standing') {
      walking = false
      spot = undefined
    }
    director.motion(message.state, message.vx, message.vy, message.impact, own)
    send({ v: 1, type: 'motion.set', ...message })
  }

  function onFrame(frame: FrameOut): void {
    if (dragged)
      return
    place = { x: frame.x - FEET.x, y: frame.y - (frame.sitting && figure?.sit ? figure.sit.seatY : FEET.y) }
    moved(place.x)
    trail.push({ ...place, at: performance.now() })
    roam.frame(frame)
    if (frame.jolt)
      send({ v: 1, type: 'motion.jolt', vx: frame.jolt.vx, vy: frame.jolt.vy })
    if (frame.standingOn.kind === 'air') {
      const now = performance.now()
      if (frame.impact || motion !== 'air' || now - airSentAt >= AIR_SEND_MS) {
        airSentAt = now
        setMotion({ state: 'air', vx: frame.vx, vy: frame.vy, impact: frame.impact, eta: frame.eta }, frame.own)
        say(`${frame.impact ? (frame.impact.kind === 'wall' ? '撞墙' : '撞顶') : (frame.vy ?? 0) < 0 ? '上升' : '下落'}　横 ${Math.round(frame.vx ?? 0)}　竖 ${Math.round(frame.vy ?? 0)}`)
      }
    }
    else if (frame.sitting) {
      if (motion !== 'sitting')
        setMotion({ state: 'sitting', board: frame.sitting.below }, frame.own)
    }
    else if (frame.impact?.kind === 'land') {
      setMotion({ state: 'landing', impact: frame.impact }, frame.own)
      say(`落地，下落速度 ${Math.round(frame.impact.vy)}`)
    }
    else if (motion !== 'standing' && motion !== 'landing') {
      setMotion({ state: frame.events.includes('landed') ? 'landing' : 'standing' }, frame.own)
    }
    // The frame of the step goes with the place of the window, as from the main layer.
    // A walk of the body takes the place of the one on the spot.
    if (frame.walk) {
      spot = undefined
      send({ v: 1, type: 'walk.set', ...frame.walk })
    }
    else if (walking)
      send({ v: 1, type: 'walk.set', dir: 0 })
    walking = frame.walk !== undefined
    if (frame.events.includes('ledge-gone'))
      director.ledgeGone()
    if (frame.events.includes('left-window') && frame.standingOn.kind !== 'dock')
      director.trigger(frame.events.includes('pushed') ? 'shakenOff' : 'windowClosed')
  }

  function snapshot(): void {
    character?.onSnapshot(windows.map(win => ({ ...win, pid: win.id, layer: 0 })))
  }

  function start(): void {
    if (!figure)
      return
    const world = {
      workArea: AREAS[1]!,
      workAreas: AREAS,
      displayBounds: BOUNDS,
      displayRates: SCREENS.map(screen => screen.rate),
      windowWidth: WINDOW.width,
      windowHeight: WINDOW.height,
      feetX: place.x + FEET.x,
      feetY: place.y + FEET.y,
      figure: figure.rect,
      sit: figure.sit,
      stride: figure.stride,
    }
    if (!character) {
      character = createCharacter({
        now: () => bodyNow() / 1000,
        after: (seconds, run) => { window.setTimeout(run, seconds * 1000) },
        every: (seconds, run) => {
          const id = window.setInterval(run, seconds * 1000)
          return { stop: () => window.clearInterval(id) }
        },
        log: () => {},
        emit: onFrame,
        scanRate: () => {},
        hint: (next) => { hint = next.state === 'off' ? undefined : next },
        trip: report => roam.report(report),
        inTheWay: () => roam.inTheWay(),
      })
      window.setInterval(snapshot, SNAPSHOT_MS)
    }
    character.setWorld(world)
    snapshot()
  }

  /** The hand takes her at this place of her window, as a press on her would. */
  function grab(x: number, y: number): { x: number, y: number } {
    const grip = figure?.grip ?? { x: WINDOW.width / 2, y: 90 }
    const pointer = { x: x + grip.x, y: y + grip.y }
    place = { x, y }
    character?.grab(pointer.x, pointer.y, x + FEET.x, y + FEET.y)
    setMotion({ state: 'held', vx: 0, vy: 0 })
    return pointer
  }

  function stop(): void {
    for (const id of timers)
      window.clearTimeout(id)
    timers.clear()
  }

  /**
   * Puts her on a floor, or `height` points above it, lets go with a speed after `holdMs` in the hand, and can
   * catch her again.
   */
  function throwHer(x: number, vx: number, vy: number, catchAfterMs?: number, { height = 0, holdMs = 500 }: { height?: number, holdMs?: number } = {}): void {
    stop()
    if (!character)
      return
    const screen = SCREENS.find(s => x + WINDOW.width / 2 < s.x + 1920) ?? SCREENS[2]!
    const y = screen.bottom - WINDOW.height - height
    trail = []
    const pointer = grab(x, y)
    say('拎起')
    later(holdMs, () => {
      // The main layer sends the speed of the hand, and the body does the rest.
      character?.release(vx, vy, x + FEET.x, y + FEET.y, pointer.x, pointer.y)
      if (catchAfterMs !== undefined) {
        later(catchAfterMs, () => {
          grab(place.x, place.y)
          say('空中接住')
          later(900, () => character?.release(0, 0, place.x + FEET.x, place.y + FEET.y))
        })
      }
    })
  }

  /** Takes her to a top edge, stays there until the line is solid, and lets go. */
  function putOn(id: number): void {
    stop()
    const win = windows.find(w => w.id === id)
    if (!character || !win || !figure)
      return
    const x = win.x + win.w / 2 - WINDOW.width / 2
    const onBoard = win.y - AREAS[2]!.y < 100
    const y = win.y - (onBoard ? figure.rect.y : figure.sit?.seatY ?? figure.rect.y + figure.rect.height)
    const pointer = grab(x, y)
    for (let ms = 50; ms <= 500; ms += 50)
      later(ms, () => character?.drag(pointer.x, pointer.y, x + FEET.x, y + FEET.y))
    later(550, () => character?.release(0, 0, x + FEET.x, y + FEET.y, pointer.x, pointer.y))
  }

  function moveWindow(id: number, by: number): void {
    stop()
    for (let step = 1; step <= 40; step += 1) {
      later(step * 16, () => {
        const win = windows.find(w => w.id === id)
        if (win)
          win.x += by / 40
        snapshot()
      })
    }
  }

  function closeWindow(id: number): void {
    windows = windows.filter(win => win.id !== id)
    snapshot()
  }

  /** A low window, a step on the way up: only for the trips, so the throws stay as they were. */
  function addStep(): void {
    if (!windows.some(win => win.id === STEP.id))
      windows.push({ ...STEP })
    snapshot()
  }

  function reset(): void {
    stop()
    spot = undefined
    roam.cancel()
    windows = WINDOWS.map(win => ({ ...win }))
    trail = []
    snapshot()
    character?.home(852 - frameIn(WINDOW).x + FEET.x, SCREENS[1]!.bottom - WINDOW.height + FEET.y)
    send({ v: 1, type: 'perform.stop' })
    director.reset()
  }

  /** What the frame sends: the body that it drew, and a drag with the mouse. */
  function fromStage(message: StageOutbound): void {
    if (message.type === 'stage.figure') {
      figure = outlineInWindow(message, WINDOW)
      start()
      return
    }
    if (message.type !== 'drag' || !character)
      return
    const now = performance.now()
    if (message.phase === 'start') {
      stop()
      trail = []
      const grip = figure?.grip ?? { x: WINDOW.width / 2, y: 90 }
      hand = { x: place.x + grip.x - message.x, y: place.y + grip.y - message.y }
      drag.start({ x: message.x + hand.x, y: message.y + hand.y }, place, now, figure?.grip, message.t)
      dragged = true
      roam.dragStarted()
      grab(place.x, place.y)
      return
    }
    const pointer = { x: message.x + hand.x, y: message.y + hand.y }
    if (message.phase === 'move') {
      const origin = drag.move(pointer, now, message.t)
      if (!origin)
        return
      place = origin
      trail.push({ ...place, at: now })
      character.drag(pointer.x, pointer.y, place.x + FEET.x, place.y + FEET.y)
      const speed = drag.speed(now)
      setMotion({ state: 'held', vx: speed.x, vy: speed.y })
      return
    }
    const release = drag.end(pointer, now, message.t)
    dragged = false
    if (!release)
      return
    const velocity = withSway(release.velocity, message.sway, THROW_SPEED)
    roam.released(Math.hypot(velocity.x, velocity.y))
    character.release(velocity.x, velocity.y, release.position.x + FEET.x, release.position.y + FEET.y, pointer.x, pointer.y)
  }

  function draw(): void {
    const context = canvas.getContext('2d')!
    const now = performance.now()
    trail = trail.filter(point => now - point.at < TRAIL_SECONDS * 1000)
    const x = (value: number): number => (value - SCREENS[0]!.x) * SCALE
    const y = (value: number): number => value * SCALE
    context.clearRect(0, 0, canvas.width, canvas.height)
    for (const screen of SCREENS) {
      context.fillStyle = '#2b2f36'
      context.fillRect(x(screen.x) + 1, 0, 1920 * SCALE - 2, y(1080))
      context.fillStyle = '#4a505a'
      context.fillRect(x(screen.x) + 1, y(screen.bottom), 1920 * SCALE - 2, y(1080 - screen.bottom))
      context.fillStyle = '#aab0bb'
      context.font = '11px sans-serif'
      context.fillText(screen.label, x(screen.x) + 8, 16)
    }
    for (const win of windows) {
      context.fillStyle = 'rgba(214, 219, 228, 0.85)'
      context.fillRect(x(win.x), y(win.y), win.w * SCALE, win.h * SCALE)
      context.fillStyle = '#8b93a3'
      context.fillRect(x(win.x), y(win.y), win.w * SCALE, 4)
    }
    if (hint) {
      context.strokeStyle = '#ffd479'
      context.beginPath()
      context.moveTo(x(hint.x1), y(hint.y))
      context.lineTo(x(hint.x2), y(hint.y))
      context.stroke()
    }
    if (figure) {
      const { rect } = figure
      const foot = { x: rect.x + rect.width / 2, y: rect.y + rect.height }
      context.strokeStyle = 'rgba(255, 138, 168, 0.55)'
      context.beginPath()
      for (const [index, point] of trail.entries())
        context[index === 0 ? 'moveTo' : 'lineTo'](x(point.x + foot.x), y(point.y + foot.y))
      context.stroke()
      context.fillStyle = 'rgba(255, 138, 168, 0.7)'
      context.fillRect(x(place.x + rect.x), y(place.y + rect.y), rect.width * SCALE, rect.height * SCALE)
      context.fillStyle = '#ffffff'
      context.beginPath()
      context.arc(x(place.x + foot.x), y(place.y + foot.y), 3, 0, Math.PI * 2)
      context.fill()
    }
    roam.draw(context, x, y)
    window.requestAnimationFrame(draw)
  }

  /** A click on the desktop: the place of it on the desktop of the displays. */
  canvas.addEventListener('click', (event) => {
    const box = canvas.getBoundingClientRect()
    roam.walk({ x: SCREENS[0]!.x + (event.clientX - box.left) * (canvas.width / box.width) / SCALE })
  })

  window.requestAnimationFrame(draw)
  return { fromStage, throwHer, putOn, moveWindow, closeWindow, addStep, reset, roam, walk, toggleSpot, toggleSlow }
}
