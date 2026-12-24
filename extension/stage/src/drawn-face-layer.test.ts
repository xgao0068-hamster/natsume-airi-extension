import type { DrawnFrame } from './drawn-face'
import type { FaceCore, FaceMeshes, FaceRenderer, FaceSheet, FaceSprite } from './drawn-face-layer'

import { describe, expect, it } from 'vitest'

import { createFaceLayer, FACE_TEXTURE_SLOT, fitAffine, measureFace, packSprites, quadsOf, spritesOf, writeFaceParameters } from './drawn-face-layer'

/** The meshes of a small face, in the order that the model draws them. The mouth, then a hand, then hair. */
const IDS = ['ArtMeshFace', 'ArtMeshNose', 'ArtMeshEyewhiteR', 'ArtMeshIridesR', 'ArtMeshEyelashR', 'ArtMeshEyeCloseR', 'ArtMeshEyeCloseL', 'ArtMeshMouthSmile', 'ArtMeshMouthClose', 'ArtMeshLayerR', 'ArtMeshFrontHair']
const MOUTH = IDS.indexOf('ArtMeshMouthClose')
const HAND = IDS.indexOf('ArtMeshLayerR')

/** A square of four corners about a middle, in model units. */
const square = (x: number, y: number) => new Float32Array([x - 0.05, y - 0.05, x + 0.05, y - 0.05, x + 0.05, y + 0.05, x - 0.05, y + 0.05])

function fakeCore(ids: readonly string[] = IDS) {
  const vertices = ids.map((_, index) => square(index * 0.01, 0.2))
  const opacities = new Float32Array(ids.length).fill(1)
  const parameters = ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY', 'ParamMouthForm']
  const rest = [1, 1, 0, 0]
  const values = [...rest]
  const writes: string[] = []
  const core: FaceCore = {
    getDrawableCount: () => ids.length,
    getDrawableId: drawable => ids[drawable],
    getDrawableVertices: drawable => vertices[drawable]!,
    getDrawableRenderOrders: () => Int32Array.from(ids, (_, index) => index),
    getModel: () => ({ drawables: { opacities }, canvasinfo: { CanvasOriginX: 500, CanvasOriginY: 500, PixelsPerUnit: 1000 } }),
    getParameterIndex: id => parameters.indexOf(id) < 0 ? parameters.length : parameters.indexOf(id),
    getParameterCount: () => parameters.length,
    getParameterDefaultValue: index => rest[index]!,
    getParameterValueById: id => values[parameters.indexOf(id)]!,
    setParameterValueById: (id, value) => {
      writes.push(id)
      values[parameters.indexOf(id)] = value
    },
  }
  return { core, vertices, opacities, values, writes }
}

function fakeRenderer() {
  /** What was drawn: a mesh by its name, or the pictures. */
  const drawn: string[] = []
  let clip: unknown = 'a mask'
  let culling = true
  const renderer: FaceRenderer = {
    drawMesh: (...args) => drawn.push(args[0] === FACE_TEXTURE_SLOT ? `pictures ${args[2]} ${clip} ${culling}` : String(args[0])),
    canShareBuffers: () => true,
    bindTexture: () => {},
    getClippingContextBufferForDraw: () => clip,
    setClippingContextBufferForDraw: next => clip = next,
    isCulling: () => culling,
    setIsCulling: next => culling = next,
  }
  /** Draws every mesh of the model, as the renderer does. */
  const drawAll = (): void => IDS.forEach((id, drawable) => renderer.drawMesh(id, 0, 0, [], [], [], 1, 0, false, drawable))
  return { renderer, drawn, drawAll, state: () => ({ clip, culling }) }
}

const frame = (part: Partial<DrawnFrame> = {}): DrawnFrame => ({ mouth: { size: 1 }, eyes: { size: 1 }, extras: [], ms: 0, ...part })
const OPEN = { eyeR: 1, eyeL: 1 }

function sheetFor(sprites: readonly FaceSprite[]): FaceSheet {
  return { texture: {}, rects: packSprites(sprites, 1).rects }
}

/** Where the corners of the pictures are, as the middle of them. */
function middle(positions: Float32Array): [number, number] {
  let [x, y] = [0, 0]
  for (let i = 0; i < positions.length; i += 2) {
    x += positions[i]! / (positions.length / 2)
    y += positions[i + 1]! / (positions.length / 2)
  }
  return [x, y]
}

describe('the meshes that the drawn features go by', () => {
  it('are found by name, and a direction that lacks one has no drawn features', () => {
    expect(measureFace(fakeCore().core)!.anchors.mouth.drawable).toBe(MOUTH)
    for (const missing of ['ArtMeshEyeCloseR', 'ArtMeshEyeCloseL', 'ArtMeshNose', 'ArtMeshMouthClose'])
      expect(measureFace(fakeCore(IDS.filter(id => id !== missing)).core), missing).toBeUndefined()
  })

  it('give the map of a turn, a tilt, and a narrowing', () => {
    const rest = square(0.1, 0.2)
    const [cos, sin] = [Math.cos(0.3), Math.sin(0.3)]
    const moved = rest.map((_, i) => {
      const x = rest[i - i % 2]! * 0.8
      const y = rest[i - i % 2 + 1]!
      return i % 2 === 0 ? x * cos - y * sin + 0.5 : x * sin + y * cos - 0.1
    })
    const fit = fitAffine(rest, moved)
    expect(fit.a).toBeCloseTo(0.8 * cos, 4)
    expect(fit.b).toBeCloseTo(0.8 * sin, 4)
    expect(fit.c).toBeCloseTo(-sin, 4)
    expect(fit.d).toBeCloseTo(cos, 4)
    expect(fit.tx).toBeCloseTo(0.5, 4)
    expect(fit.ty).toBeCloseTo(-0.1, 4)
  })

  it('carry the pictures with them when the head moves', () => {
    const { core, vertices } = fakeCore()
    const meshes: FaceMeshes = measureFace(core)!
    const sprites = spritesOf(frame({ mouth: { part: 'cat', size: 1 }, eyes: { part: 'star', size: 1 } }), OPEN)
    const { rects } = sheetFor(sprites)
    const before = quadsOf(core, meshes, sprites, rects).positions
    for (const points of vertices) {
      for (let i = 0; i < points.length; i += 2) {
        points[i] = points[i]! + 0.03
        points[i + 1] = points[i + 1]! - 0.02
      }
    }
    const after = quadsOf(core, meshes, sprites, rects).positions
    for (let i = 0; i < before.length; i += 2) {
      expect(after[i]! - before[i]!).toBeCloseTo(0.03, 4)
      expect(after[i + 1]! - before[i + 1]!).toBeCloseTo(-0.02, 4)
    }
  })

  it('narrow the pictures with a turned face', () => {
    const { core, vertices } = fakeCore()
    const meshes = measureFace(core)!
    const sprites = spritesOf(frame({ mouth: { part: 'cat', size: 1 } }), OPEN)
    const { rects } = sheetFor(sprites)
    const width = () => {
      const { positions } = quadsOf(core, meshes, sprites, rects)
      return positions[2]! - positions[0]!
    }
    const full = width()
    const centre = middle(vertices[MOUTH]!)[0]
    for (let i = 0; i < vertices[MOUTH]!.length; i += 2)
      vertices[MOUTH]![i] = centre + (vertices[MOUTH]![i]! - centre) * 0.6
    expect(width()).toBeCloseTo(full * 0.6, 4)
  })
})

describe('the drawn frame on the model', () => {
  it('draws the pictures once, after the mouth and under a hand before it and the hair', () => {
    const { core } = fakeCore()
    const { renderer, drawn, drawAll, state } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = frame({ mouth: { part: 'cat', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    layer.around(now, sprites, sheetFor(sprites), drawAll)
    const at = drawn.indexOf('pictures 4 null false')
    expect(drawn[at - 1]).toBe('ArtMeshMouthClose')
    expect(drawn[at + 1]).toBe('ArtMeshLayerR')
    expect(drawn.filter(item => item.startsWith('pictures'))).toHaveLength(1)
    expect(state()).toEqual({ clip: 'a mask', culling: true })
    // The next draw of the model, with her own face, is as before.
    drawn.length = 0
    drawAll()
    expect(drawn).toEqual(IDS)
  })

  it('does not let one draw of several meshes go across that place', () => {
    const { core } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = frame({ mouth: { part: 'cat', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    const share: boolean[] = []
    layer.around(now, sprites, sheetFor(sprites), () => {
      share.push(renderer.canShareBuffers!({}, undefined, MOUTH, HAND), renderer.canShareBuffers!({}, undefined, 0, 1))
    })
    expect(share).toEqual([false, true])
    expect(renderer.canShareBuffers!({}, undefined, MOUTH, HAND)).toBe(true)
  })

  it('hides what a drawn feature takes the place of, and puts it back', () => {
    const { core, opacities } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const hidden = (now: DrawnFrame): string[] => {
      const seen: string[] = []
      const sprites = spritesOf(now, OPEN)
      layer.around(now, sprites, sheetFor(sprites), () => seen.push(...IDS.filter((_, index) => opacities[index] === 0)))
      expect([...opacities]).toEqual(IDS.map(() => 1))
      return seen
    }
    const mouth = ['ArtMeshMouthSmile', 'ArtMeshMouthClose']
    expect(hidden(frame({ mouth: { part: 'cat', size: 1 } }))).toEqual(mouth)
    expect(hidden(frame({ eyes: { part: 'star', size: 1 } }))).toEqual(['ArtMeshIridesR'])
    expect(hidden(frame({ eyes: { part: 'bean', size: 1 } }))).toEqual(['ArtMeshEyewhiteR', 'ArtMeshIridesR', 'ArtMeshEyelashR', 'ArtMeshEyeCloseR', 'ArtMeshEyeCloseL'])
    expect(hidden(frame({ eyes: { part: 'teary', size: 1 } }))).toEqual([])
    expect(hidden(frame({ extras: [{ part: 'bubble', size: 1, ms: 0 }] }))).toEqual([])
  })

  it('shrinks the mouth of the art as it goes, and puts it back also when the draw fails', () => {
    const { core, vertices } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const before = vertices[MOUTH]!.slice()
    let width = 0
    expect(() => layer.around(frame({ mouth: { size: 0.5 } }), [], undefined, () => {
      width = vertices[MOUTH]![2]! - vertices[MOUTH]![0]!
      throw new Error('lost context')
    })).toThrow('lost context')
    expect(width).toBeCloseTo(0.05, 4)
    expect(vertices[MOUTH]).toEqual(before)
  })

  it('is not there for a renderer that does not say which mesh it draws', () => {
    const { core } = fakeCore()
    const { renderer } = fakeRenderer()
    delete renderer.canShareBuffers
    expect(createFaceLayer(core, renderer, measureFace(core)!)).toBeUndefined()
  })
})

describe('the parameters under a drawn face', () => {
  it('rests the mouth under a drawn mouth, and leaves it to the speech without one', () => {
    const { core, values, writes } = fakeCore()
    values[2] = 0.7
    writeFaceParameters(core, frame({ extras: [{ part: 'blush', size: 1, ms: 0 }] }))
    expect(writes).toEqual([])
    writeFaceParameters(core, frame({ mouth: { part: 'cat', size: 1 } }))
    expect(values[2]).toBe(0)
  })

  it('shuts her eyes while others take their place, and says how far they were open', () => {
    const { core, values } = fakeCore()
    values[0] = 0.8
    const open = writeFaceParameters(core, frame({ eyes: { size: 0.5 } }))
    expect(open.eyeL).toBeCloseTo(0.8)
    expect(open.eyeR).toBe(1)
    expect(values[0]).toBeCloseTo(0.4)
    expect(values[1]).toBeCloseTo(0.5)
  })

  it('shuts the drawn eyes with her blink, when they have lids', () => {
    const tall = (part: 'star' | 'spiral') => spritesOf(frame({ eyes: { part, size: 1 } }), { eyeR: 0.2, eyeL: 0.2 }).map(sprite => sprite.scaleY)
    expect(tall('star')).toEqual([0.2, 0.2])
    expect(tall('spiral')).toEqual([1, 1])
  })

  it('gives each picture a place of its own in the sheet', () => {
    const sprites = spritesOf(frame({ mouth: { part: 'cat', size: 1 }, eyes: { part: 'bean', size: 1 } }), OPEN)
    const { places } = packSprites(sprites, 0.5)
    expect(places).toHaveLength(sprites.length)
    for (let i = 1; i < places.length; i += 1)
      expect(places[i]!.x).toBeGreaterThan(places[i - 1]!.x + places[i - 1]!.width)
  })
})
