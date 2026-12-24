/**
 * The controls of the offline preview. They send the stage the messages that the main layer would send.
 * The names and the numbers are those of `scripts/preview-acts.ts`.
 */

import type { StageInbound } from '../../shared/messages'

import { ACTION_MS, ACTION_NAMES, FACE_NAMES } from '../../shared/performances'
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

window.addEventListener('message', (event) => {
  if (event.source !== stage.contentWindow)
    return
  const message = event.data as { type?: string, message?: string }
  if (message.type === 'stage.ready')
    status.textContent = '舞台已就绪'
  else if (message.type === 'stage.fault')
    status.textContent = `舞台报错：${message.message}`
})
