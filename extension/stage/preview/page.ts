/**
 * The controls of the offline preview. They send the stage the messages that the main layer would send.
 * The names and the numbers are those of `scripts/preview-acts.ts`.
 */

import type { BodyState, World } from '../../body/physics'
import type { StageInbound } from '../../shared/messages'

import { advance } from '../../body/physics'
import { Director } from '../../main/director'
import { DAILY_SCENES } from '../../main/life/scenes'
import { ACTION_MS, ACTION_NAMES, FACE_NAMES, GESTURE_NAMES, GESTURES } from '../../shared/performances'
import { HAIR_PREVIEW_EVENT } from '../src/hair-preview'
import type { HairPreviewName } from '../src/hair-preview'
import { ACTIONS, FACES } from '../src/performance-data'
import { SEAT_TIME_EVENT } from '../src/seat-hint-events'

/** The time between two of a row, in milliseconds. It is longer than a mark stays. */
const STEP_MS = 4200

const stage = document.getElementById('stage') as HTMLIFrameElement
const screen = document.getElementById('screen')!
const status = document.getElementById('status')!
const controls = document.getElementById('controls')!
let timer: number | undefined

function send(message: StageInbound): void {
  stage.contentWindow?.postMessage(message, window.location.origin)
}

function showFace(name: typeof FACE_NAMES[number]): void {
  // A neutral one first, so that the same face appears again with its mark.
  send({ v: 1, type: 'perform.stop' })
  send({ v: 1, type: 'expression.set', name, holdMs: 3500 })
}

function playAction(name: typeof ACTION_NAMES[number]): void {
  send({ v: 1, type: 'action.play', name })
}

function stopRow(): void {
  window.clearTimeout(timer)
  timer = undefined
}

function playRow<T>(items: readonly T[], show: (item: T) => number, index = 0): void {
  const item = items[index]
  if (item === undefined)
    return
  timer = window.setTimeout(() => playRow(items, show, index + 1), show(item))
}

function section(title: string, buttons: Array<[string, () => void]>): void {
  const element = document.createElement('section')
  const heading = document.createElement('h3')
  heading.textContent = title
  element.append(heading)
  for (const [label, run] of buttons) {
    const button = document.createElement('button')
    button.textContent = label
    button.addEventListener('click', () => {
      stopRow()
      run()
    })
    element.append(button)
  }
  controls.append(element)
}

function size(className: string): void {
  stage.className = className
}

section('画面', [
  ['216×312', () => size('')],
  ['288×416', () => size('size-80')],
  ['360×520', () => size('size-100')],
  ['浅底', () => { screen.className = 'light' }],
  ['深底', () => { screen.className = 'dark' }],
  ['停', () => send({ v: 1, type: 'perform.stop' })],
  ['气泡', () => send({ v: 1, type: 'bubble.show', text: '这是一条气泡。', ttlMs: 8000 })],
  ['说话', () => send({ v: 1, type: 'speech.start', durationMs: 2000 })],
  ['全部表情', () => playRow(FACE_NAMES, (name) => {
    showFace(name)
    status.textContent = FACES[name].label
    return STEP_MS
  })],
  ['全部动作', () => playRow(ACTION_NAMES, (name) => {
    playAction(name)
    status.textContent = ACTIONS[name].label
    return ACTION_MS[name] + 800
  })],
])
section('姿势', [
  ['站', () => send({ v: 1, type: 'motion.set', state: 'standing' })],
  ['坐', () => send({ v: 1, type: 'motion.set', state: 'sitting' })],
  ['拎', () => send({ v: 1, type: 'motion.set', state: 'held' })],
  ...[['正面', 0], ['左斜', -45], ['左侧', -90], ['背面', 180], ['右侧', 90], ['右斜', 45]].map(
    ([label, degrees]): [string, () => void] => [String(label), () => send({ v: 1, type: 'facing.set', degrees: Number(degrees) })],
  ),
])
section('手势', GESTURE_NAMES.map((name): [string, () => void] => [GESTURES[name].label, () => {
  send({ v: 1, type: 'motion.set', state: 'standing' })
  send({ v: 1, type: 'facing.set', degrees: 0 })
  playAction(name)
}]))
section('表情', FACE_NAMES.map((name, index) => [`${index + 1} ${FACES[name].label}`, () => showFace(name)]))
section('动作', ACTION_NAMES.map((name, index) => [`${FACE_NAMES.length + index + 1} ${ACTIONS[name].label}`, () => playAction(name)]))

/** A line of the seat at a place in the stage window. The stage takes it in screen points. */
function seatHint(state: 'hint' | 'sure'): void {
  const box = stage.getBoundingClientRect()
  const inner = stage.contentWindow!
  send({ v: 1, type: 'seat.hint', state, x1: inner.screenX + box.width * 0.2, x2: inner.screenX + box.width * 0.8, y: inner.screenY + box.height * 0.785 })
}

/** Sits her again on the seat of a time of day. A hint after it shows that seat too. */
function seatTime(kind: 'day' | 'night'): void {
  stage.contentWindow?.dispatchEvent(new CustomEvent(SEAT_TIME_EVENT, { detail: kind }))
  send({ v: 1, type: 'motion.set', state: 'standing' })
  send({ v: 1, type: 'motion.set', state: 'sitting', board: true })
}

section('秋千', [
  ['坐秋千', () => send({ v: 1, type: 'motion.set', state: 'sitting', board: true })],
  ['下秋千', () => send({ v: 1, type: 'motion.set', state: 'standing' })],
  ['白天', () => seatTime('day')],
  ['晚上', () => seatTime('night')],
  ['浅底', () => { screen.className = 'light' }],
  ['深底', () => { screen.className = 'dark' }],
  ['找座位（虚线）', () => {
    send({ v: 1, type: 'motion.set', state: 'held' })
    seatHint('hint')
  }],
  ['确定（半透明木板）', () => {
    send({ v: 1, type: 'motion.set', state: 'held' })
    seatHint('sure')
  }],
])

/** Puts her in a pose that shows the hair, and holds her there. */
function hair(name: HairPreviewName): void {
  stage.contentWindow?.dispatchEvent(new CustomEvent(HAIR_PREVIEW_EVENT, { detail: name }))
}

section('头发', [
  ['歪头左', () => hair('left')],
  ['歪头右', () => hair('right')],
  ['低头', () => hair('down')],
  ['快速左右摇头', () => hair('shake')],
  ['弯腰', () => hair('bow')],
  ['回正', () => hair('off')],
])

window.addEventListener('message', (event) => {
  if (event.source !== stage.contentWindow)
    return
  const message = event.data as { type?: string, message?: string }
  if (message.type === 'stage.ready')
    status.textContent = '舞台已就绪'
  else if (message.type === 'stage.fault')
    status.textContent = `舞台报错：${message.message}`
})

// ---------------------------------------------------------------------------
// 丢起来. The flight is the one of the body process, with its constants, and the faces, the marks, and
// the reactions are the ones that the director picks for it. Her window here stays where it is.
// ---------------------------------------------------------------------------

/** A screen of 1440 by 900 points, and her window of 216 by 312 in it. */
const WORLD: World = { left: 0, right: 1440 - 216, top: 0, bh: 312, floor: 900 }
/** The main layer sends a flying body to the stage at most this often. */
const AIR_SEND_MS = 33
/** She is held this long before the hand lets go. */
const HELD_MS = 500
/** The time from a landing to the next throw of a row. It leaves room for what she does after it. */
const BETWEEN_THROWS_MS = 2200

let flightTimer: number | undefined
let nextTimer: number | undefined

const director = new Director({
  clock: {
    now: () => performance.now(),
    setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearTimeout: handle => window.clearTimeout(handle as number),
  },
  stage: {
    face: (name, options) => send({ v: 1, type: 'expression.set', name, ...options }),
    action: (name, idle) => send({ v: 1, type: 'action.play', name, ...(idle ? { idle } : {}) }),
    gaze: (x, y, durationMs, eyesOnly) => send({ v: 1, type: 'gaze.set', x, y, durationMs, ...(eyesOnly ? { eyesOnly } : {}) }),
    facing: degrees => send({ v: 1, type: 'facing.set', degrees }),
    mark: name => send({ v: 1, type: 'symbol.show', name }),
    stop: () => send({ v: 1, type: 'perform.stop' }),
  },
  calm: () => false,
  random: Math.random,
  hour: () => 12,
})

// ---------------------------------------------------------------------------
// 日常. The scenes that she plays by herself, one at a time, from the same table as the director.
// ---------------------------------------------------------------------------

function playScene(name: string, label: string): void {
  director.stop()
  director.playScene(name)
  status.textContent = label
}

section('日常', [
  ...[
    ...DAILY_SCENES.map(scene => [scene.name, scene.label] as const),
    ['nap', '站着打盹'],
    ['wake', '惊醒'],
    ['wakeShort', '抬一下头'],
    ['sulk', '被丢之后背过身'],
    ['sky', '傍晚看天'],
  ].map(([name, label]): [string, () => void] => [label!, () => playScene(name!, label!)]),
  ['脚下的窗口没了', () => director.ledgeGone()],
  ['摸头', () => director.pet('head')],
  ['摸脸', () => director.pet('face')],
  ['摸身体', () => director.pet('body')],
  ['摸裙子', () => director.pet('skirt')],
  ['摸脚', () => director.pet('feet')],
  ['停止日常', () => director.stop()],
])

function motion(state: 'held' | 'air' | 'landing', vx?: number, vy?: number, impact?: BodyState['hit']): void {
  director.motion(state, vx, vy, impact)
  send({
    v: 1,
    type: 'motion.set',
    state,
    ...(vx === undefined ? {} : { vx }),
    ...(vy === undefined ? {} : { vy }),
    ...(impact === undefined ? {} : { impact }),
  })
}

function stopThrow(): void {
  window.clearInterval(flightTimer)
  window.clearTimeout(nextTimer)
}

interface Throw {
  /** The left edge of her window on the screen when the hand lets go. She starts on the ground. */
  x: number
  /** The speed of the release, in points per second. Up is below 0. */
  vx: number
  vy: number
  /** The hand takes her again after this long in the air. */
  catchAfterMs?: number
}

/** Picks her up, lets go, and follows the flight to the ground. */
function throwHer({ x, vx, vy, catchAfterMs }: Throw, done?: () => void): void {
  stopThrow()
  motion('held', 0, 0)
  status.textContent = '拎起'
  nextTimer = window.setTimeout(() => {
    const body: BodyState = { x, y: WORLD.floor, vx, vy }
    const started = performance.now()
    let last = started
    let sent = started
    let left = 0
    motion('air', vx, vy)
    flightTimer = window.setInterval(() => {
      const now = performance.now()
      if (catchAfterMs !== undefined && now - started >= catchAfterMs) {
        stopThrow()
        motion('held', 0, 0)
        status.textContent = '空中接住'
        return
      }
      const result = advance(body, left, (now - last) / 1000, WORLD)
      last = now
      left = result.acc
      const impact = body.hit
      body.hit = undefined
      if (result.landed) {
        window.clearInterval(flightTimer)
        motion('landing', undefined, undefined, impact)
        status.textContent = `落地，下落速度 ${Math.round(impact?.vy ?? 0)}`
        done?.()
        return
      }
      if (impact || now - sent >= AIR_SEND_MS) {
        sent = now
        motion('air', body.vx, body.vy, impact)
        const hit = impact ? (impact.kind === 'wall' ? '撞墙' : '撞顶') : body.vy < 0 ? '上升' : '下落'
        status.textContent = `${hit}　横 ${Math.round(body.vx)}　竖 ${Math.round(body.vy)}`
      }
    }, 1000 / 60)
  }, HELD_MS)
}

function throwRow(times: number): void {
  if (times <= 0)
    return
  throwHer({ x: 612, vx: 300, vy: -900 }, () => {
    nextTimer = window.setTimeout(() => throwRow(times - 1), BETWEEN_THROWS_MS)
  })
}

section('丢起来', [
  ['轻轻一抛', () => throwHer({ x: 612, vx: 450, vy: -500 })],
  ['往上抛', () => throwHer({ x: 612, vx: 0, vy: -1100 })],
  ['高抛撞顶（重落地）', () => throwHer({ x: 612, vx: 250, vy: -2600 })],
  ['向右猛甩撞墙', () => throwHer({ x: 900, vx: 2800, vy: -900 })],
  ['向左猛甩', () => throwHer({ x: 600, vx: -3000, vy: -1100 })],
  ['空中接住', () => throwHer({ x: 612, vx: 300, vy: -1300, catchAfterMs: 500 })],
  ['连丢三次', () => throwRow(3)],
  ['停下', () => {
    stopThrow()
    send({ v: 1, type: 'perform.stop' })
    send({ v: 1, type: 'motion.set', state: 'standing' })
    director.reset()
  }],
])
