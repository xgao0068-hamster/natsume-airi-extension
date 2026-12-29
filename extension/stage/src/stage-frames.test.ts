import { afterEach, expect, it, vi } from 'vitest'

import { FRAME_EVENT, STATS_EVENT } from './frame-stats'
import { StageScene } from './stage-scene'

vi.mock('pixi-live2d-display/cubism4', () => ({}))
vi.mock('./opacity-filter', () => ({ OpacityFilter: class {} }))

afterEach(() => vi.unstubAllGlobals())

it('samples completed draws only during a frame trace and reports the next rest budget', () => {
  let tick: FrameRequestCallback
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    requestAnimationFrame: (callback: FrameRequestCallback) => { tick = callback },
  }))
  vi.stubGlobal('navigator', {})
  const options = { size: { width: 300, height: 500 }, marks: { style: {} }, onShadow: vi.fn(), onShape: vi.fn() }
  const app = { renderer: { textureGC: { count: 0 } }, stage: { addChild: vi.fn() }, render: vi.fn() }
  const render = app.render
  const scene = Reflect.construct(StageScene, [options, app]) as StageScene
  scene['governor'].setBattery({ charging: false, level: 0.5 })
  scene.setGameMode(true)
  const samples: unknown[] = []
  window.addEventListener(FRAME_EVENT, event => samples.push((event as CustomEvent).detail))
  scene.start()
  tick!(0)
  window.dispatchEvent(new CustomEvent(STATS_EVENT, { detail: true }))
  tick!(50)
  expect(samples).toEqual([])
  window.dispatchEvent(new CustomEvent(STATS_EVENT, { detail: 'frames' }))
  tick!(100)
  expect(samples).toEqual([{ pace: 'rest', budgetMs: expect.closeTo(50, 6), renderMs: expect.any(Number), end: expect.any(Number) }])
  window.dispatchEvent(new CustomEvent(STATS_EVENT, { detail: false }))
  tick!(150)
  expect(render).toHaveBeenCalledTimes(4)
  expect(samples).toHaveLength(1)
})
