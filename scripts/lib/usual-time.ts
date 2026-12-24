/**
 * A quarter of a minute of her usual time, for `measure:stage`: the director of the main layer itself, with a
 * pointer that moves near her by a script. So the stage gets the messages that it gets on the desktop: blinks,
 * a small scene, her eyes and her turn after the pointer. It runs nothing by itself, so a test can run it.
 */

import type { Clock } from '../../extension/main/ports'
import type { StageInbound } from '../../extension/shared/messages'

import { Director } from '../../extension/main/director'

/** How long the script of the pointer is. It starts over after this. */
export const USUAL_MS = 15_000
/** A scene of hers, shorter than half of the script. Her own come minutes apart, too seldom to be seen here. */
const SCENE = 'peekAtYou'

/** Where the pointer is from her head, in points with `y` up, at a time of the script. */
export function pointerAt(ms: number): { x: number, y: number } {
  const at = ms % USUAL_MS
  /** Part of the way from one place to another, between two times. */
  const move = (from: { x: number, y: number }, to: { x: number, y: number }, start: number, end: number) => {
    const share = Math.max(0, Math.min(1, (at - start) / (end - start)))
    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }
  }
  const beside = { x: 260, y: 40 }
  const near = { x: 180, y: -20 }
  const across = { x: -300, y: 100 }
  // Beside her while the scene runs, then a slow move: she watches it.
  if (at < 7500)
    return move(beside, near, 6000, 7500)
  // It rests to one side long enough that she turns to it.
  if (at < 11_000)
    return near
  // It flies past her: her eyes only.
  if (at < 12_000)
    return move(near, across, 11_000, 11_600)
  // And it is gone: she lets go, blinks, and turns back.
  return { x: 900, y: 0 }
}

/** The same numbers in each run, so that two versions are measured with the same usual time. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Starts her usual time. Call what it returns to end it. */
export function startUsualTime(options: { clock: Clock, send: (message: StageInbound) => void }): () => void {
  const { clock, send } = options
  const from = clock.now()
  const pointer = () => pointerAt(clock.now() - from)
  const clamp = (value: number): number => Math.max(-1, Math.min(1, value))
  const director = new Director({
    clock,
    random: seeded(1275),
    hour: () => 14,
    calm: () => false,
    pointer,
    cursor: () => {
      const at = pointer()
      return { x: clamp(at.x / 500), y: clamp(at.y / 400) }
    },
    stage: {
      face: (name, more) => send({ v: 1, type: 'expression.set', name, ...more }),
      action: (name, idle) => send({ v: 1, type: 'action.play', name, ...(idle ? { idle } : {}) }),
      gaze: (x, y, durationMs, eyesOnly) => send({ v: 1, type: 'gaze.set', x, y, durationMs, ...(eyesOnly ? { eyesOnly } : {}) }),
      facing: degrees => send({ v: 1, type: 'facing.set', degrees }),
      mark: name => send({ v: 1, type: 'symbol.show', name }),
      stop: () => send({ v: 1, type: 'perform.stop' }),
    },
  })
  director.start()
  director.playScene(SCENE)
  return () => director.dispose()
}
