import { GC_MODES } from '@pixi/constants'
import { afterEach, expect, it, vi } from 'vitest'

import { POSES } from './pose'
import { TEXTURE_KEEP_MS } from './release'
import { StageScene } from './stage-scene'

/** The renderers that the scene made. */
const renderers = vi.hoisted(() => [] as Array<{ textureGC: { mode: unknown } }>)

vi.mock('pixi-live2d-display/cubism4', () => ({
  Live2DFactory: { runtimes: [{ version: 4, ready: async () => {} }] },
}))
vi.mock('@pixi/app', () => ({
  Application: class {
    view = new EventTarget()
    renderer = { textureGC: { mode: undefined as unknown } }
    stage = { addChild: () => {} }
    constructor() { renderers.push(this.renderer) }
    render(): void {}
    destroy(): void {}
  },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const CONTEXT = 1

function stubPage() {
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    requestAnimationFrame: vi.fn(),
    Live2DCubismCore: { Memory: { initializeAmountOfMemory: () => {} } },
  }))
  vi.stubGlobal('navigator', {})
}

function optionsOf() {
  return { size: { width: 300, height: 500 }, resolution: 1, marks: { style: {} }, host: { appendChild: vi.fn() }, pageUrl: 'file:///stage/index.html', pose: POSES.standing, onShadow: vi.fn(), onShape: vi.fn(), onFault: vi.fn() }
}

it('has Pixi take no texture off the graphics card by itself', async () => {
  stubPage()
  // There is no install folder to read here, so the start stops after the renderer is made.
  await expect(StageScene.create(optionsOf() as never)).rejects.toThrow()
  expect(renderers.map(renderer => renderer.textureGC.mode)).toEqual([GC_MODES.MANUAL])
})

/** A scene with every direction of the standing pose and the sit pose loaded and on the card, the front on the screen. */
function setUp() {
  stubPage()
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const app = { renderer: { CONTEXT_UID: CONTEXT }, stage: { addChild: vi.fn() }, render: vi.fn() }
  const scene = Reflect.construct(StageScene, [optionsOf(), app]) as StageScene
  const modelOf = (pose: string, yawDeg: number, switchId: number) => {
    const dispose = vi.fn()
    const model = { visible: false, textures: [{ baseTexture: { dispose, _glTextures: { [CONTEXT]: {} } } }] }
    return { pose, angle: { switchId, yawDeg }, model, dispose }
  }
  const standing = [0, -45, -90, 180, 90, 45].map((yaw, switchId) => modelOf('standing', yaw, switchId))
  const sit = modelOf('sit', 0, 0)
  const suiteOf = (pose: string, items: typeof standing) => ({
    pose,
    selector: { current: items[0]!.angle },
    loaded: new Map(items.map(item => [item.angle.switchId, item])),
    loading: new Map(),
  })
  const suite = suiteOf('standing', standing)
  Object.assign(scene, { suite, shown: standing[0] })
  standing[0]!.model.visible = true
  scene['otherSuites'].set('sit', suiteOf('sit', [sit]) as never)
  /** One frame at this time. */
  const at = (time: number): void => {
    now = time
    scene['releaseIdle']()
  }
  const released = () => [...standing, sit].filter(item => item.dispose.mock.calls.length > 0).map(item => `${item.pose}:${item.angle.yawDeg}`)
  return { scene, suite, standing, at, released }
}

it('takes the textures of the idle sides, back, and sit pose off the card, and keeps the turn of a walk', () => {
  const { at, released } = setUp()
  at(1000)
  at(1000 + TEXTURE_KEEP_MS - 1)
  expect(released()).toEqual([])
  at(1000 + TEXTURE_KEEP_MS)
  expect(released()).toEqual(['standing:-90', 'standing:180', 'standing:90', 'sit:0'])
})

it('counts a load that finds the model there as a use, and keeps one that waits to show', async () => {
  const { scene, suite, standing, at, released } = setUp()
  const [left, back, right] = [standing[2]!, standing[3]!, standing[4]!]
  at(1000)
  // The walk or the turn asks for her left side again, and her back waits for the cut.
  at(1000 + TEXTURE_KEEP_MS - 10)
  await scene['loadAngle'](suite as never, left.angle as never, scene['generation'])
  scene['awaiting'] = { loaded: back as never, at: 0, lead: 0 }
  at(1000 + TEXTURE_KEEP_MS)
  expect(released()).toEqual([`standing:${right.angle.yawDeg}`, 'sit:0'])
})
