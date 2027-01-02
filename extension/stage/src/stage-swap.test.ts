import { afterEach, expect, it, vi } from 'vitest'

import { TURN_LEAD_MS } from './crossfade'
import { StageScene } from './stage-scene'

vi.mock('pixi-live2d-display/cubism4', () => ({}))

afterEach(() => vi.unstubAllGlobals())

/** A scene with three standing directions, the first one on the screen, and no canvas. */
function setUp() {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: vi.fn() }))
  vi.stubGlobal('navigator', {})
  const options = { size: { width: 300, height: 500 }, marks: { style: {} }, onShadow: vi.fn(), onShape: vi.fn(), onGeometry: vi.fn() }
  const app = { renderer: {}, stage: { addChild: vi.fn() }, render: vi.fn() }
  const scene = Reflect.construct(StageScene, [options, app]) as StageScene
  const directions = [0, -90, 180].map((yawDeg, switchId) => ({
    pose: 'standing',
    angle: { switchId, yawDeg },
    model: { visible: switchId === 0, deltaTime: 0 },
  }))
  const suite = { selector: { current: directions[0]!.angle }, loaded: new Map(directions.map(item => [item.angle.switchId, item])) }
  Object.assign(scene, { suite, shown: directions[0] })
  /** Asks for a direction as the turn does, once its model is there. */
  const want = (index: number): void => {
    suite.selector.current = directions[index]!.angle
    scene['switchWhenPlaced'](directions[index] as never)
  }
  /** One frame, this long after now. */
  const frame = (afterMs: number): void => {
    scene['frameTime'] = performance.now() + afterMs
    scene['easeHandover'](16)
  }
  const visible = () => directions.flatMap((item, index) => item.model.visible ? [index] : [])
  return { want, frame, visible }
}

it.each([['the one that she was going to', 1], ['the one on the screen', 0]])(
  'shows only the last one after a change half way, a third one, and back to %s',
  (_, back) => {
    const { want, frame, visible } = setUp()
    want(1)
    frame(TURN_LEAD_MS / 2)
    want(2)
    frame(TURN_LEAD_MS / 2)
    expect(visible()).toEqual([0])
    want(back)
    frame(TURN_LEAD_MS / 2)
    frame(TURN_LEAD_MS * 2)
    expect(visible()).toEqual([back])
    // Nothing is left to come.
    frame(TURN_LEAD_MS * 4)
    expect(visible()).toEqual([back])
  },
)
