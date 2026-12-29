import { afterEach, describe, expect, it, vi } from 'vitest'

import { tintAt } from './light'
import { StageScene } from './stage-scene'

vi.mock('pixi-live2d-display/cubism4', () => ({}))
vi.mock('./opacity-filter', () => ({ OpacityFilter: class {} }))

// Run the scene clock without a canvas. Supply just the vertices the light reads at draw time.
function sceneOf(hour = 12) {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: vi.fn() }))
  vi.stubGlobal('navigator', {})
  const options = { size: { width: 300, height: 500 }, marks: { style: {} }, onShadow: vi.fn(), onShape: vi.fn() }
  const app = { renderer: { textureGC: { count: 0 } }, stage: { addChild: vi.fn() }, render: vi.fn() }
  const scene = Reflect.construct(StageScene, [options, app]) as StageScene
  scene['lightHour'] = hour
  return scene
}

function modelOf(yawDeg = 0) {
  const coreModel = { getDrawableVertices: vi.fn(() => Float32Array.of(-1, -1, 1, 1)) }
  return {
    angle: { yawDeg },
    pose: 'standing',
    model: { internalModel: { coreModel } },
    sheen: { face: [0], headband: [], bow: [1], skirt: [2], angles: { x: 0, y: 0, z: 0, body: 0 } },
  } as unknown as Parameters<StageScene['sheenOf']>[0]
}

afterEach(() => vi.unstubAllGlobals())

describe('stage light', () => {
  it.each([12, 20, 1])('keeps the light and tint entering and leaving game and calm at hour %i', (hour) => {
    const scene = sceneOf(hour)
    const model = modelOf()
    scene['drawFrame'](33)
    const full = scene['sheenOf'](model)
    expect(full?.hair).toBe(1)
    for (const [game, calm] of [[true, false], [true, true], [false, true], [false, false]]) {
      scene.setGameMode(game)
      scene.setMotion('standing', 0, 0, undefined, calm)
      scene['lightAt'] = -Infinity
      scene['drawFrame'](33)
      expect(scene['tint']).toEqual(tintAt(hour))
      expect(scene['sheenOf'](model)).toEqual(full)
      if (game)
        expect(scene['rates'].moving).toBe(30)
    }
  })

  it('does not move the band on the outgoing model when the new direction is requested', () => {
    const scene = sceneOf()
    const model = modelOf()
    const front = scene['sheenOf'](model)
    scene.setYaw(90)
    expect(scene['sheenOf'](model)?.slide).toEqual(front?.slide)
  })

  it('fades in both directions over one second and skips the light draw at zero', () => {
    const scene = sceneOf()
    const model = modelOf()
    scene['drawFrame'](33)
    const full = scene['sheenOf'](model)!
    scene['governor'].setBattery({ charging: false, level: 0.5 })
    for (let i = 1; i <= 20; i++) {
      scene['drawFrame'](50)
      const frame = scene['sheenOf'](model)
      if (i === 20) {
        expect(frame).toBeUndefined()
        break
      }
      const amount = 1 - i / 20
      expect(frame?.hair).toBeCloseTo(amount)
      expect(frame?.skirt).toBeCloseTo(amount)
      expect(frame?.back[0]).toBeCloseTo(full.back[0] * amount)
    }
    scene['governor'].setBattery(undefined)
    for (let i = 1; i <= 40; i++) {
      scene['drawFrame'](25)
      expect(scene['sheenOf'](model)?.hair).toBeCloseTo(i / 40)
    }
  })

  it('shares one fade across models, pauses and a mid-fade reversal', () => {
    const scene = sceneOf()
    scene.setGameMode(true)
    scene['governor'].setBattery({ charging: false, level: 0.1 })
    for (let i = 0; i < 10; i++)
      scene['drawFrame'](40)
    const front = scene['sheenOf'](modelOf())
    const side = scene['sheenOf'](modelOf(90))
    expect(front?.skirt).toBeCloseTo(0.6)
    expect(side?.skirt).toBe(front?.skirt)
    expect(side?.hair).toBe(front?.hair)
    scene.setGameMode(false)
    scene['drawFrame'](60_000)
    const resumed = scene['sheenOf'](modelOf())
    expect(resumed!.skirt).toBeGreaterThanOrEqual(0.5)
    scene['governor'].setBattery(undefined)
    scene['drawFrame'](25)
    expect(scene['sheenOf'](modelOf())?.skirt).toBeCloseTo(resumed!.skirt + 0.025)
  })
})
