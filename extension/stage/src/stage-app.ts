import type { StageInbound } from '../../shared/messages'
import type { StageBridge } from './bridge'
import type { Rect } from './geometry'
import type { PointerPlace } from './pointer'
import type { BodyShape } from './stage-scene'

import { LIMITS } from '../../shared/limits'
import { FOOT_GAP, frameIn, outlineFromWindow } from '../../shared/stage-frame'
import { reportFault } from './bridge'
import { BubbleView } from './bubble'
import { sideTowardCenter, visibleAreaInWindow } from './bubble-layout'
import { ChoicesView } from './choices-view'
import { rectsEqual } from './geometry'
import { StagePointer } from './pointer'
import { DEFAULT_POSE_ID, POSES } from './pose'
import { canvasResolution, watchResolution } from './resolution'
import { SeatHintView } from './seat-hint-view'
import { ShadowView } from './shadow-view'
import { StageScene } from './stage-scene'

function required(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!element)
    throw new Error(`missing-element:${id}`)
  return element
}

/** The work area of the screen that the window is on, in screen points. */
function workArea(): Rect {
  const screenInfo = window.screen as Screen & { availLeft?: number, availTop?: number }
  return {
    x: screenInfo.availLeft ?? 0,
    y: screenInfo.availTop ?? 0,
    width: window.screen.availWidth,
    height: window.screen.availHeight,
  }
}

function windowRect(): Rect {
  return { x: window.screenX, y: window.screenY, width: window.innerWidth, height: window.innerHeight }
}

/** How long the word of an action stays in the bubble. */
const SAY_MS = 900

/**
 * Starts the stage: the Live2D scene, the bubble, the hit region, and the pointer.
 *
 * The page says `stage.ready` only after the first direction is loaded, fitted, and drawn. So the
 * main layer shows the window with the body already in it, and hides the official character after that.
 */
export async function startStage(bridge: StageBridge): Promise<void> {
  const host = required('stage')
  let scene: StageScene | undefined
  let shape: BodyShape | undefined
  let sentRects: readonly Rect[] | undefined
  let sentFigure: object | undefined
  /** The bubble that is up lets the clicks through: it is over a full-screen window. */
  let bubbleThrough = false

  const bubble = new BubbleView({
    element: required('bubble'),
    view: required('bubble-view'),
    context: () => {
      const area = workArea()
      const win = windowRect()
      // The bubble stays over the frame: the room at the sides of the window is for her hair only.
      const frame = frameIn(win)
      const over = { x: win.x + frame.x, y: win.y, width: frame.width, height: frame.height }
      const visible = visibleAreaInWindow(over, area)
      return {
        visible: { ...visible, x: visible.x + frame.x },
        keepClear: scene?.body.face,
        towardCenter: sideTowardCenter(over, area),
      }
    },
    onRectChange: () => {
      publishRegion()
      choices.relayout()
    },
  })

  const choices: ChoicesView = new ChoicesView({
    element: required('choices'),
    context: () => {
      const area = workArea()
      const win = windowRect()
      // Beside her is the room at the sides of the window, so the card may use all of it.
      return {
        visible: visibleAreaInWindow(win, area),
        body: scene?.body.body,
        bubble: bubble.currentRect,
        towardCenter: sideTowardCenter(win, area),
      }
    },
    onRectChange: () => publishRegion(),
  })

  const seatView = new SeatHintView({
    line: required('seat-hint'),
    ghost: required('seat-ghost'),
    figure: () => scene?.body.body,
    board: required('seat-board'),
    frame: () => frameIn({ width: window.innerWidth, height: window.innerHeight }),
  })

  const shadowView = new ShadowView(required('shadow'))

  // The swing is placed again when the window or the figure changes.
  let swinging = false
  function placeSwing(): void {
    seatView.setBoard(swinging, scene?.body.body, scene?.poses?.sit.seatY)
  }

  /**
   * Tells the main layer where the drawn body is, at the size 1 from her feet. The body process stands her feet on
   * a window edge by it. A body that could not be measured gets a guess from the size of the window.
   * The seat line of the sit pose and the grip point of the carried pose go with it once the anchors are read.
   */
  function publishFigure(): void {
    const measured = scene?.body.body
    // The size that the scene laid her out in. The window may have another one before the scene hears of it.
    const { width, height } = scene?.layoutSize ?? { width: window.innerWidth, height: window.innerHeight }
    const frame = frameIn({ width, height })
    const rect = measured ?? { x: frame.x + frame.width * 0.2, y: height * 0.18, width: frame.width * 0.6, height: height * 0.82 - FOOT_GAP }
    const poses = scene?.poses
    const chin = scene?.chin
    const stride = scene?.stride
    const next = outlineFromWindow({
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      ...(chin === undefined ? {} : { chin }),
      ...(stride === undefined ? {} : { stride }),
      ...(poses ? { sit: { seatY: poses.sit.seatY, bottom: poses.sit.bottom }, grip: { x: poses.grip.x, y: poses.grip.y } } : {}),
    }, { width, height })
    if (sentFigure && JSON.stringify(sentFigure) === JSON.stringify(next))
      return
    if (bridge.send({ v: 1, type: 'stage.figure', ...next }))
      sentFigure = next
  }

  /** Sends the rectangles that take the mouse: her body, and the bubble and the card while they are shown. */
  function publishRegion(): void {
    const rects = [...(shape?.rects ?? [])]
    const bubbleRect = bubble.currentRect
    if (bubbleRect && !bubbleThrough)
      rects.push(bubbleRect)
    const cardRect = choices.currentRect
    if (cardRect)
      rects.push(cardRect)
    if (sentRects && rectsEqual(sentRects, rects))
      return
    if (bridge.send({ v: 1, type: 'hit.region', rects }))
      sentRects = rects
  }

  scene = await StageScene.create({
    host,
    pageUrl: window.location.href,
    pose: POSES[DEFAULT_POSE_ID],
    size: { width: window.innerWidth, height: window.innerHeight },
    resolution: canvasResolution(window.devicePixelRatio),
    // One rectangle is kept for the bubble, and one for the card of choices.
    maxRects: LIMITS.hitRects - 2,
    onShape: (next) => {
      shape = next
      publishRegion()
    },
    onFault: code => reportFault(bridge, code),
    onSay: (text) => {
      // Words that she is showing stay.
      if (!bubble.currentRect) {
        bubbleThrough = false
        bubble.show(text, SAY_MS)
      }
    },
    marks: required('marks') as HTMLCanvasElement,
    bubbleRect: () => bubble.currentRect,
    onSwing: (radians, hang) => seatView.tilt(radians, hang),
    onSeatFrame: (deltaMs, moves) => {
      seatView.step(deltaMs, moves)
      choices.follow()
    },
    onShadow: shadow => shadowView.draw(shadow),
    // Her window ends at the bottom of the work area when she stands there, and higher up on a window.
    surface: () => {
      const area = workArea()
      return window.screenY + window.innerHeight >= area.y + area.height - 2 ? 'floor' : 'ledge'
    },
    onGeometry: () => {
      publishFigure()
      placeSwing()
      bubble.relayout()
      choices.relayout()
    },
  })
  const stage = scene
  stage.start()

  const resolutionWatch = watchResolution(
    { devicePixelRatio: () => window.devicePixelRatio, matchMedia: query => window.matchMedia(query) },
    resolution => stage.setResolution(resolution),
  )
  window.addEventListener('pagehide', () => resolutionWatch.dispose())

  // -------------------------------------------------------------------------
  // Messages from the main layer
  // -------------------------------------------------------------------------

  let wantVisible = true
  const pointer = new StagePointer((message) => {
    if (message.type !== 'drag')
      return bridge.send(message)
    const time = message.t ?? performance.now()
    if (message.phase !== 'end') {
      stage.dragPointer(message.x, time)
      return bridge.send(message)
    }
    // The swing of her body goes with her when she is let go.
    const sway = stage.releaseDrag()
    return bridge.send(sway.vx === 0 && sway.vy === 0 ? message : { ...message, sway })
  })
  function pointerDown(point: PointerPlace, x: number, y: number, double?: boolean): boolean {
    // The card is above her and the bubble. A click on it goes to it alone.
    if (choices.contains(x, y)) {
      const pick = choices.press(x, y)
      if (pick)
        bridge.send({ v: 1, type: 'choice.pick', ...pick })
      return false
    }
    const onBubble = bubble.contains(x, y)
    const onBody = !onBubble && stage.contains(x, y)
    const hadBubble = bubble.currentRect !== undefined
    if (onBubble || onBody)
      bubble.hide()
    const part = onBody && !hadBubble ? stage.tapPart(y) : undefined
    pointer.down(point, onBody, part ? () => {
      if (part === 'head')
        stage.pressHead(x, y)
      if (bubble.currentRect)
        bubble.hide()
      else {
        stage.noteTap()
        bridge.send({ v: 1, type: 'body.tap', part })
      }
    } : undefined, double)
    return onBody
  }
  const syncPaused = (): void => stage.setPaused(!wantVisible || document.hidden)
  document.addEventListener('visibilitychange', syncPaused)

  bridge.onMessage((message) => {
    // Counted for `stage-stats`, with the time that the handling takes. The content is not looked at.
    const handled = stage.noteMessage(message.type)
    try {
      handle(message)
    }
    finally {
      handled()
    }
  })

  function handle(message: StageInbound): void {
    switch (message.type) {
      case 'pointer.native': {
        const point = { screenX: message.x, screenY: message.y, timeStamp: message.t }
        if (message.button === 'right') {
          if (message.phase === 'up' && stage.contains(message.localX, message.localY))
            bridge.send({ v: 1, type: 'menu.open', x: message.x, y: message.y })
          return
        }
        if (message.phase === 'down')
          pointerDown(point, message.localX, message.localY, message.double)
        else if (message.phase === 'move')
          pointer.move(point)
        else
          pointer.up(point, message.double, message.doubleClickMs)
        return
      }
      case 'bubble.show':
        bubbleThrough = message.through === true
        bubble.show(message.text, message.ttlMs)
        // The same size and place as the last one would not be sent again by the bubble itself.
        publishRegion()
        return
      case 'bubble.hide':
        bubble.hide()
        return
      case 'choices.show':
        bubble.hold(message.ttlMs)
        choices.show(message.ticket, message.items)
        return
      case 'choices.hide':
        choices.hide()
        bubble.release(message.keepBubble ? 1000 : 0)
        return
      case 'expression.set':
        stage.setExpression(message.name, message.intensity, message.holdMs, message.idle, message.symbols)
        return
      case 'action.play':
        stage.playAction(message.name, message.idle, { rate: message.rate, preview: message.preview })
        return
      case 'action.end':
        stage.endAction(message.name)
        return
      case 'perform.stop':
        stage.stopPerformance()
        return
      case 'symbol.show':
        stage.showMark(message.name)
        return
      case 'gaze.set':
        stage.lookAt(message.x, message.y, message.durationMs, message.eyesOnly)
        return
      case 'facing.set':
        stage.setYaw(message.degrees)
        return
      case 'groove.set': {
        const { v: _v, type: _type, ...input } = message
        stage.setGroove(input)
        return
      }
      case 'groove.beat':
        stage.syncGroove(message.beat)
        return
      case 'stage.mode':
        stage.setGameMode(message.game)
        return
      case 'speech.start':
        stage.startSpeech(message.durationMs)
        return
      case 'speech.stop':
        stage.stopSpeech()
        return
      case 'visibility.set':
        wantVisible = message.visible
        if (!wantVisible)
          pointer.cancel()
        syncPaused()
        return
      case 'motion.set':
        if (message.state === 'standing')
          pointer.cancelDrag()
        stage.setMotion(message.state, message.vx, message.vy, message.impact, message.calm, message.eta)
        // The swing is under her while she sits below the top edge of a window. It fades when she leaves.
        swinging = message.state === 'sitting' && message.board === true
        stage.setSwing(swinging, message.calm === true)
        placeSwing()
        // The line is only for a body that is held. The swing took the place of the board above.
        if (message.state !== 'held')
          seatView.clearHint()
        return
      case 'walk.set':
        stage.setWalk(message.dir, message.phase, message.speed, message.loop, message.pace)
        return
      case 'motion.jolt':
        stage.jolt(message.vx, message.vy)
        return
      case 'seat.hint':
        if (message.state === 'off' || message.x1 === undefined || message.x2 === undefined || message.y === undefined)
          seatView.setHint(undefined)
        else
          seatView.setHint({ state: message.state, x1: message.x1, x2: message.x2, y: message.y })
        return
      case 'stats.measure':
        void stage.measure(message.ms).then((stats) => {
          if (stats)
            bridge.send({ v: 1, type: 'stats.report', stats })
        })
    }
  }

  window.addEventListener('resize', () => {
    resolutionWatch.check()
    stage.resize({ width: window.innerWidth, height: window.innerHeight })
    placeSwing()
    bubble.relayout()
    choices.relayout()
    publishFigure()
  })

  // -------------------------------------------------------------------------
  // The pointer: a press on her body starts a drag, a double click opens the chat
  // -------------------------------------------------------------------------

  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0)
      return
    if (pointerDown(event, event.clientX, event.clientY))
      document.documentElement.setPointerCapture(event.pointerId)
  })

  document.addEventListener('pointermove', event => pointer.move(event))
  document.addEventListener('pointerup', event => pointer.up(event, event.detail === 2))
  document.addEventListener('pointercancel', event => pointer.cancel(event))

  // Right clicks on macOS arrive through the native input panel.
  document.addEventListener('contextmenu', event => event.preventDefault())

  // -------------------------------------------------------------------------
  // Faults
  // -------------------------------------------------------------------------

  // A page that fails again and again must not flood the main layer. It reports a few times.
  let faultsLeft = 3
  const onFault = (code: string): void => {
    if (faultsLeft <= 0)
      return
    faultsLeft -= 1
    reportFault(bridge, code)
  }
  window.addEventListener('error', () => onFault('page-error'))
  window.addEventListener('unhandledrejection', () => onFault('page-rejection'))

  publishRegion()
  publishFigure()
  bridge.send({ v: 1, type: 'stage.ready' })
}
