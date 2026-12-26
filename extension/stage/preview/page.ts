/**
 * The controls of the offline preview. They send the stage the messages that the main layer would send.
 * The names and the numbers are those of `scripts/preview-acts.ts`.
 */

import type { StageInbound, StageOutbound } from '../../shared/messages'
import type { AccompanyAct } from '../../shared/performances'

import { Director } from '../../main/director'
import { Accompany } from '../../main/life/accompany'
import { DAILY_SCENES } from '../../main/life/scenes'
import { STATS_EVENT, STATS_REPORT_EVENT } from '../src/frame-stats'
import type { StatsReport } from '../src/frame-stats'
import { ACTION_MS, ACTION_NAMES, FACE_NAMES, GESTURE_NAMES, GESTURES, isCute } from '../../shared/performances'
import { HAIR_PREVIEW_EVENT } from '../src/hair-preview'
import type { HairPreviewName } from '../src/hair-preview'
import { ACTIONS, FACES } from '../src/performance-data'
import { SEAT_TIME_EVENT } from '../src/seat-hint-events'
import { TEXTURE_EVENT, TEXTURE_PARTS } from '../src/texture-events'
import type { TexturePart } from '../src/texture-events'
import { createDesk } from './desk'
import { showWall } from './wall'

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
  ['0.6', () => size('')],
  ['0.8', () => size('size-80')],
  ['1.0', () => size('size-100')],
  ['浅底', () => { screen.className = 'light' }],
  ['深底', () => { screen.className = 'dark' }],
  ['停', () => send({ v: 1, type: 'perform.stop' })],
  ['笑脸对照墙', () => { window.location.search = '?wall=1' }],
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
/** Stands her to the front and plays a gesture there. */
function playStanding(name: typeof GESTURE_NAMES[number]): void {
  send({ v: 1, type: 'motion.set', state: 'standing' })
  send({ v: 1, type: 'facing.set', degrees: 0 })
  playAction(name)
}

const CUTE_NAMES = GESTURE_NAMES.filter(isCute)
section('可爱姿势', [
  ...CUTE_NAMES.map((name): [string, () => void] => [GESTURES[name].label, () => playStanding(name)]),
  ['站姿 → 每个姿势 → 站姿', () => playRow(CUTE_NAMES, (name) => {
    playStanding(name)
    status.textContent = GESTURES[name].label
    // Long enough for its model to load before it, and to stand again after it.
    return ACTION_MS[name] + 2500
  })],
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

/** Puts her in a pose that shows the hair, and holds her there. */
function hair(name: HairPreviewName): void {
  stage.contentWindow?.dispatchEvent(new CustomEvent(HAIR_PREVIEW_EVENT, { detail: name }))
}

/** Turns one part of the look off or on, to record the two next to each other. */
function texture(part: TexturePart, on: boolean, hour?: number): void {
  stage.contentWindow?.dispatchEvent(new CustomEvent(TEXTURE_EVENT, { detail: { part, on, ...(hour === undefined ? {} : { hour }) } }))
  const at = hour === undefined ? '' : '（按 ' + hour + ' 点）'
  status.textContent = `${on ? '开' : '关'}：${TEXTURE_LABELS[part]}${at}`
}

const TEXTURE_LABELS: Readonly<Record<TexturePart, string>> = {
  shadow: '影子',
  face: '脸部过渡',
  rhythm: '快慢节奏',
  breath: '呼吸和换重心',
  skirt: '裙摆和长发跟随',
  soft: '分段变软',
  breeze: '站着时的气流',
  touch: '碰到会软',
  light: '时间的光',
  speed: '速度线',
  sheenHair: '头发柔光',
  sheenBow: '蝴蝶结缎光',
  sheenSkirt: '裙子绒光',
  sheenBack: '发梢透光',
}

section('质感', [
  ...TEXTURE_PARTS.flatMap((part): Array<[string, () => void]> => [
    [`${TEXTURE_LABELS[part]} 开`, () => texture(part, true)],
    [`${TEXTURE_LABELS[part]} 关`, () => texture(part, false)],
  ]),
  ['傍晚的光', () => texture('light', true, 20)],
  ['深夜的光', () => texture('light', true, 1)],
  ['白天的光', () => texture('light', true, 12)],
  ['浅底', () => { screen.className = 'light' }],
  ['深底', () => { screen.className = 'dark' }],
])

section('头发', [
  ['歪头左', () => hair('left')],
  ['歪头右', () => hair('right')],
  ['低头', () => hair('down')],
  ['快速左右摇头', () => hair('shake')],
  ['弯腰', () => hair('bow')],
  ['横飞的风', () => hair('gust')],
  ['下落的风', () => hair('fall')],
  ['回正', () => hair('off')],
])

const director = new Director({
  clock: {
    now: () => performance.now(),
    setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearTimeout: handle => window.clearTimeout(handle as number),
  },
  stage: {
    face: (name, options) => send({ v: 1, type: 'expression.set', name, ...options }),
    action: (name, idle) => send({ v: 1, type: 'action.play', name, ...(idle ? { idle } : {}) }),
    end: name => send({ v: 1, type: 'action.end', name }),
    gaze: (x, y, durationMs, eyesOnly) => send({ v: 1, type: 'gaze.set', x, y, durationMs, ...(eyesOnly ? { eyesOnly } : {}) }),
    facing: degrees => send({ v: 1, type: 'facing.set', degrees }),
    mark: name => send({ v: 1, type: 'symbol.show', name }),
    stop: () => send({ v: 1, type: 'perform.stop' }),
  },
  calm: () => false,
  random: Math.random,
  hour: () => 12,
  // Nothing else of hers begins while she is on a trip. `desk` is there by the time that the director asks.
  travelling: () => desk.roam.travelling(),
})

/** The ground moves under the stage as far as her window does, and starts again after this many points. */
const GROUND_LOOP = 300
let following = false
let startX: number | undefined

/** With the stage following the window, a planted foot that stays on one mark of the ground does not slip. */
function follow(x: number): void {
  if (!following)
    return
  startX ??= x
  const way = (((x - startX) % GROUND_LOOP) + GROUND_LOOP * 1.5) % GROUND_LOOP - GROUND_LOOP / 2
  stage.style.transform = `translateX(${way}px)`
}

const desk = createDesk({
  canvas: document.getElementById('desk') as HTMLCanvasElement,
  moved: follow,
  send,
  director,
  say: (text) => { status.textContent = text },
})

window.addEventListener('message', (event) => {
  if (event.source !== stage.contentWindow)
    return
  const message = event.data as StageOutbound
  if (message.type === 'stage.ready')
    status.textContent = '舞台已就绪'
  else if (message.type === 'stage.fault')
    status.textContent = `舞台报错：${message.message}`
  desk.fromStage(message)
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
    ['sulk', '被丢之后侧脸鼓腮'],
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

// ---------------------------------------------------------------------------
// 听歌 and osu!. The same rules as on the desktop (`main/life/accompany.ts`). Nothing forbids them here.
// There is no sound to hear, so the beat is made up at a fixed speed, and a mark shows when it falls: her
// lowest points can be checked against it.
// ---------------------------------------------------------------------------

/** How far apart she moves to the made-up beat, in milliseconds. 0: no beat is found. */
let beatMs = 600
let listening = false
let beatTimer: number | undefined
/** A strong beat fell here, and every second one after it is strong. */
const beatFrom = performance.now()
const beatMark = document.createElement('p')

function tellBeat(): void {
  const round = beatMs * 2
  accompany.beat(beatMs
    ? { in: Math.round(round - (performance.now() - beatFrom) % round), period: beatMs, accent: 0.2, size: 1 }
    : undefined)
}

function drawBeat(): void {
  const since = beatMs ? (performance.now() - beatFrom) % (beatMs * 2) : 0
  beatMark.textContent = !listening || !beatMs
    ? '拍点：无'
    : since % beatMs >= 120 ? '拍点：·' : since < beatMs ? '拍点：⬤ 强拍' : '拍点：● 拍'
  window.requestAnimationFrame(drawBeat)
}

const accompany = new Accompany({
  clock: {
    now: () => performance.now(),
    setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearTimeout: handle => window.clearTimeout(handle as number),
  },
  guard: (_name, callback) => callback,
  random: Math.random,
  still: () => false,
  osuStill: () => false,
  sitting: () => false,
  inward: () => -1,
  groove: state => send({ v: 1, type: 'groove.set', ...state }),
  listenBeats: (on) => {
    listening = on
    window.clearInterval(beatTimer)
    if (!on)
      return
    // Said again each second, as the watch process does.
    tellBeat()
    beatTimer = window.setInterval(tellBeat, 1000)
  },
  keepBeat: beat => send({ v: 1, type: 'groove.beat', ...(beat ? { beat } : {}) }),
  playing: on => send({ v: 1, type: 'stage.mode', game: on }),
  facing: degrees => send({ v: 1, type: 'facing.set', degrees }),
  perform: (performed, inGame) => void director.accompany(performed, inGame),
  glance: () => send({ v: 1, type: 'gaze.set', x: -0.7, y: 0.1, durationMs: 2200 }),
  bubble: text => send({ v: 1, type: 'bubble.show', text }),
  hideBubble: () => send({ v: 1, type: 'bubble.hide' }),
  goHome: () => {},
})

const accompanyButton = (act: AccompanyAct, label: string): [string, () => void] => [label, () => {
  accompany.demo(act)
  status.textContent = label
}]

section('听歌', [
  accompanyButton('music.start', '开始放歌'),
  accompanyButton('music.change', '切歌'),
  accompanyButton('music.pause', '暂停'),
  accompanyButton('music.big', '来一个大的'),
  accompanyButton('music.stop', '停'),
])

const beatButton = (ms: number, label: string): [string, () => void] => [label, () => {
  beatMs = ms
  if (listening)
    tellBeat()
  status.textContent = label
}]

section('假拍点（先开始放歌或打歌）', [
  beatButton(667, '90 拍/分'),
  beatButton(600, '100 拍/分'),
  beatButton(500, '120 拍/分'),
  // Faster than she moves to: every second beat, as the tracker gives it.
  beatButton(750, '160 拍/分（隔拍动）'),
  beatButton(0, '认不出节拍'),
])
controls.lastElementChild!.append(beatMark)
drawBeat()

section('osu', [
  accompanyButton('osu.select', '选歌'),
  accompanyButton('osu.peek', '换图探头'),
  accompanyButton('osu.wait', '停很久'),
  accompanyButton('osu.play', '打歌'),
  accompanyButton('osu.pass', '过了'),
  accompanyButton('osu.passLong', '过了长图'),
  accompanyButton('osu.fail', '掉了'),
  accompanyButton('osu.failQuiet', '连掉'),
  accompanyButton('osu.failCare', '第五次'),
  accompanyButton('osu.comeback', '终于过了'),
  accompanyButton('osu.stop', '退出 osu!'),
])

// ---------------------------------------------------------------------------
// 丢起来. The desktop under the stage: the body process flies her, and the director picks the faces.
// She can also be dragged with the mouse in the stage, and swings and flies as on the desktop.
// ---------------------------------------------------------------------------

section('丢起来', [
  ['从左屏丢到右屏', () => desk.throwHer(-1700, 3600, -1100)],
  ['轻轻一抛', () => desk.throwHer(600, 450, -500)],
  ['往上抛', () => desk.throwHer(852, 0, -1100)],
  ['高抛撞顶（重落地）', () => desk.throwHer(600, 250, -2600)],
  ['向右猛甩撞墙', () => desk.throwHer(3000, 2800, -900)],
  ['向左猛甩', () => desk.throwHer(600, -3000, -1100)],
  ['滑一下停住', () => desk.throwHer(200, 1000, -200)],
  ['快速落地小跳', () => desk.throwHer(-1500, 2600, -150)],
  ['空中接住', () => desk.throwHer(600, 700, -1300, 500)],
  ['放到窗口上', () => desk.putOn(12)],
  ['拖动脚下窗口', () => desk.moveWindow(12, 360)],
  ['关掉脚下窗口', () => desk.closeWindow(12)],
  ['放上秋千', () => desk.putOn(14)],
  ['回主屏', () => desk.reset()],
])

// ---------------------------------------------------------------------------
// 空中动作. The three poses of the air. She is held a while first, as in a real drag: their models load then.
// A throw before they are there flies with the make-do pose.
// ---------------------------------------------------------------------------

/** How long she is held before the throw of one of these buttons, in milliseconds. */
const HELD_MS = 1500

section('空中动作', [
  ['短抛', () => desk.throwHer(600, 200, -600, undefined, { holdMs: HELD_MS })],
  ['高抛', () => desk.throwHer(600, 120, -1800, undefined, { holdMs: HELD_MS })],
  ['长下落', () => desk.throwHer(600, 0, 0, undefined, { height: 700, holdMs: HELD_MS })],
  ['轻落', () => desk.throwHer(600, 0, 0, undefined, { height: 90, holdMs: HELD_MS })],
  ['重落', () => desk.throwHer(600, 0, 2200, undefined, { height: 500, holdMs: HELD_MS })],
  ['撞墙', () => desk.throwHer(3000, 2800, -900, undefined, { holdMs: HELD_MS })],
  ['空中被抓住', () => desk.throwHer(600, 300, -1400, 450, { holdMs: HELD_MS })],
])

// ---------------------------------------------------------------------------
// 自己换地方. The same rules as on the desktop: her places, where she goes next, and why. A drag with the mouse
// that puts her down three times at one place makes a place of hers. The diamonds on the desktop are the places.
// ---------------------------------------------------------------------------

section('自己换地方', [
  ['记住三个位子', () => {
    desk.addStep()
    desk.roam.remember()
  }],
  ['现在换一个', () => desk.roam.go('asked')],
  ['累了', () => desk.roam.go('tired')],
  ['歇够了', () => desk.roam.go('rested')],
  ['待久了', () => desk.roam.go('bored')],
  ['到晚上了', () => desk.roam.evening()],
  ['主人走开了', () => desk.roam.go('away')],
  ['待在这里别动（开关）', () => desk.roam.toggleStay()],
  ['忘掉记住的位子', () => desk.roam.forget()],
])

// ---------------------------------------------------------------------------
// 走路. Along the edge that she stands on. A click on the small desktop walks to that place.
// ---------------------------------------------------------------------------

section('走路', [
  ['向左走', () => desk.walk(-1)],
  ['向右走', () => desk.walk(1)],
  ['原地走不停（开关）', () => {
    status.textContent = desk.toggleSpot() ? '原地一圈接一圈地走。「向左走」「向右走」换方向，再按一次走完这一圈停下' : '走完这一圈就停'
  }],
  ['放慢到四分之一（开关）', () => {
    status.textContent = desk.toggleSlow() ? '步子放慢到四分之一，转身还是原来的快慢' : '步子恢复原速'
  }],
  ['舞台跟着走，看脚打不打滑（开关）', () => {
    following = !following
    startX = undefined
    stage.style.transform = ''
    screen.classList.toggle('ground', following)
    status.textContent = following ? '地面上的刻度不动：踩住的脚应当停在同一格上。点下面的桌面可以走到那里' : '舞台不再跟着走'
  }],
])

// ---------------------------------------------------------------------------
// 性能. What the stage itself does in a second: the frames, the refreshes that it sees, and what each part of a
// frame takes. This page draws its own small desktop in every refresh, so measure the CPU with
// `npm run measure:stage`, not here.
// ---------------------------------------------------------------------------

const statsLine = document.createElement('pre')

const PART_LABELS: ReadonlyArray<readonly [part: string, label: string]> = [
  ['frame', '整帧'],
  ['model', '模型更新'],
  ['mesh', '网格计算和补点'],
  ['draw', '分段变形和绘制'],
  ['gl', '其中绘制（含上传顶点、遮罩）'],
  ['masks', '其中遮罩重画'],
  ['hit', '点击范围'],
]

function showStats(event: Event): void {
  const { seconds, parts } = (event as CustomEvent<StatsReport>).detail
  const rate = (part: string): string => ((parts[part]?.calls ?? 0) / seconds).toFixed(0)
  statsLine.textContent = [
    `每秒 ${rate('frame')} 帧，看屏幕刷新 ${rate('refresh')} 次，定时器睡 ${rate('sleep')} 次，重算网格 ${rate('mesh')} 次`,
    ...PART_LABELS.flatMap(([part, label]) => {
      const found = parts[part]
      return found?.calls ? [`${label}：每次 ${(found.ms / found.calls).toFixed(2)} ms，每秒 ${(found.ms / seconds).toFixed(1)} ms`] : []
    }),
  ].join('\n')
}

function stats(on: boolean): void {
  // The same listener is added one time only.
  stage.contentWindow?.addEventListener(STATS_REPORT_EVENT, showStats)
  stage.contentWindow?.dispatchEvent(new CustomEvent(STATS_EVENT, { detail: on }))
  statsLine.textContent = on ? '一秒后出数……' : ''
}

section('性能', [
  ['看帧率和耗时', () => stats(true)],
  ['不看了', () => stats(false)],
])
controls.lastElementChild!.append(statsLine)

// Last, so that the rest of the page is set up: with `?wall` in the address the wall takes its place.
showWall()
