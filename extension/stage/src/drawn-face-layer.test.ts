import type { FaceName } from '../../shared/performances'
import type { DrawnFrame } from './drawn-face'
import type { FaceCore, FaceMeshes, FaceRenderer, FaceSheet, FaceSprite } from './drawn-face-layer'

import { describe, expect, it } from 'vitest'

import { CLOSE_AT, createDrawnFace, MOUTH_FLOOR } from './drawn-face'
import { EYE_PARTS } from './drawn-face-art'
import { fakeGl, fakeSheenParts } from './fixtures/fake-gl'
import { attachSheen } from './material-light-view'
import { createFaceLayer, FACE_TEXTURE_SLOT, fitAffine, measureFace, packSprites, quadsOf, spritesOf, writeFaceParameters } from './drawn-face-layer'
import { REFINE } from './softness'

/** The meshes of a small face, in the order that the model draws them. The eyes, the mouth, a hand, then hair. */
const IDS = [
  'ArtMeshFace',
  'ArtMeshNose',
  'ArtMeshEyewhiteR',
  'ArtMeshIridesR5',
  'ArtMeshIridesR',
  'ArtMeshEyelashR',
  'ArtMeshEyelashR2',
  'ArtMeshEyeCloseR',
  'ArtMeshEyewhiteL',
  'ArtMeshIridesL5',
  'ArtMeshIridesL',
  'ArtMeshEyelashL',
  'ArtMeshEyelashL2',
  'ArtMeshEyeCloseL',
  'ArtMeshMouthSmile',
  'ArtMeshMouthClose',
  'ArtMeshLayerR',
  'ArtMeshFrontHair',
]
const MOUTH = IDS.indexOf('ArtMeshMouthClose')
const HAND = IDS.indexOf('ArtMeshLayerR')
const at = (id: string): number => IDS.indexOf(id)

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
  /** What was drawn: a mesh by its name, or the pictures with their triangles and their mask. */
  const drawn: string[] = []
  let clip: unknown = null
  let culling = true
  const renderer: FaceRenderer = {
    drawMesh: (...args) => {
      drawn.push(args[0] === FACE_TEXTURE_SLOT ? `pictures ${args[1] / 6} ${clip} ${culling}` : String(args[0]))
      // The renderer lets go of the mask after each draw.
      clip = null
    },
    canShareBuffers: () => true,
    bindTexture: () => {},
    getClippingContextBufferForDraw: () => clip,
    setClippingContextBufferForDraw: next => clip = next,
    isCulling: () => culling,
    setIsCulling: next => culling = next,
  }
  /** Draws every mesh of the model, as the renderer does. The irises have the mask of their eye white. */
  const drawAll = (): void => IDS.forEach((id, drawable) => {
    clip = id.includes('Irides') ? `mask of ${id.includes('IridesR') ? 'R' : 'L'}` : null
    culling = true
    renderer.drawMesh(id, 0, 0, [], [], [], 1, 0, false, drawable)
  })
  return { renderer, drawn, drawAll }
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
  // The draw order and the places go by the meshes of the face. The hair gets more points at load
  // (`mesh-refine.ts`), and none of the face may, or the places measured on them would change.
  it('goes by meshes that get no more points at load', () => {
    for (const id of IDS.filter(id => /Eye|Iris|Irides|Nose|Mouth/.test(id)))
      expect(REFINE.names.test(id), id).toBe(false)
  })

  it('draws the pictures once, after the mouth and under a hand before it and the hair', () => {
    const { core } = fakeCore()
    const { renderer, drawn, drawAll } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = frame({ mouth: { part: 'cat', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    layer.around(now, sprites, sheetFor(sprites), drawAll)
    const place = drawn.indexOf('pictures 1 null false')
    expect(drawn[place - 1]).toBe('ArtMeshMouthClose')
    expect(drawn[place + 1]).toBe('ArtMeshLayerR')
    expect(drawn.filter(item => item.startsWith('pictures'))).toHaveLength(1)
    // The next draw of the model, with her own face, is as before.
    drawn.length = 0
    drawAll()
    expect(drawn).toEqual(IDS)
  })

  // The light (PRO-1261) draws her hair by its own shader. The order stays, so the hair still covers the pictures.
  it('keeps the pictures under the hair that the light draws', () => {
    const { core } = fakeCore()
    const { renderer, drawn, drawAll } = fakeRenderer()
    const { gl } = fakeGl()
    ;(gl as unknown as Record<string, unknown>).drawElements = () => drawn.push('light')
    // The fake draws give a mesh its name for a texture.
    const model = fakeSheenParts().getModel()
    const lit = Object.assign(renderer, fakeSheenParts(), {
      canShareBuffers: () => true,
      getModel: () => ({ ...model, getDrawableTextureIndices: (drawable: number) => IDS[drawable] as unknown as number }),
    })
    const hair = at('ArtMeshFrontHair')
    attachSheen(lit, {
      materials: IDS.map(id => id === 'ArtMeshFrontHair' ? 'hair' : undefined),
      frame: () => ({ head: { x: 0, y: 0.2, unit: 0.2 }, tilt: [1, 0], slide: [0, 0], hair: 1, fill: [0, 0, 0], skirt: 0, back: [0, 0, 0], glint: { amount: 0, sweep: 0 }, bowBox: undefined, skirtBox: undefined }),
      onFault: (error) => { throw error },
    })
    const layer = createFaceLayer(core, lit, measureFace(core)!)!
    // The first draw of the model gives the renderer its context.
    lit.startUp(gl)
    const now = frame({ mouth: { part: 'cat', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    layer.around(now, sprites, sheetFor(sprites), drawAll)
    expect(drawn).toEqual([...IDS.slice(0, HAND), 'pictures 1 null false', ...IDS.slice(HAND, hair), 'light'])
    // The pictures that are drawn in the name of the hair get no light of the hair.
    drawn.length = 0
    renderer.drawMesh(FACE_TEXTURE_SLOT, 6, 4, [], [], [], 1, 0, false, hair)
    expect(drawn).toHaveLength(1)
    expect(drawn[0]).toMatch(/^pictures/)
  })

  it('draws each star right over its iris, in the mask of that eye, and under the lashes', () => {
    const { core } = fakeCore()
    const { renderer, drawn, drawAll } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = frame({ eyes: { part: 'star', size: 1 }, mouth: { part: 'cat', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    layer.around(now, sprites, sheetFor(sprites), drawAll)
    for (const side of ['R', 'L']) {
      const place = drawn.indexOf(`pictures 1 mask of ${side} false`)
      expect(drawn[place - 1], side).toBe(`ArtMeshIrides${side}`)
      expect(drawn[place + 1], side).toBe(`ArtMeshEyelash${side}`)
    }
    expect(drawn.filter(item => item.startsWith('pictures'))).toHaveLength(3)
  })

  it('draws the last mesh of an iris alone while a star lies on it', () => {
    const { core } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = frame({ eyes: { part: 'star', size: 1 } })
    const sprites = spritesOf(now, OPEN)
    const share: boolean[] = []
    layer.around(now, sprites, sheetFor(sprites), () => {
      const top = at('ArtMeshIridesR')
      share.push(renderer.canShareBuffers!({}, undefined, top - 1, top), renderer.canShareBuffers!({}, undefined, top, top + 1))
    })
    expect(share).toEqual([false, false])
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
    // The iris of the art stays under a star.
    expect(hidden(frame({ eyes: { part: 'star', size: 1 } }))).toEqual([])
    expect(hidden(frame({ eyes: { part: 'heart', size: 1 } }))).toEqual(IDS.filter(id => id.includes('Irides')))
    expect(hidden(frame({ eyes: { part: 'bean', size: 1 } }))).toEqual(IDS.filter(id => /Eyewhite|Irides|Eyelash|EyeClose/.test(id)))
    expect(hidden(frame({ eyes: { part: 'teary', size: 1 } }))).toEqual([])
    expect(hidden(frame({ extras: [{ part: 'bubble', size: 1, ms: 0 }] }))).toEqual([])
  })

  it('shrinks the mouth of the art as it goes, and puts it back also when the draw fails', () => {
    const { core, vertices } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const before = vertices[MOUTH]!.slice()
    let width = 0
    expect(() => layer.around(frame({ mouth: { size: 0 } }), [], undefined, () => {
      width = vertices[MOUTH]![2]! - vertices[MOUTH]![0]!
      throw new Error('lost context')
    })).toThrow('lost context')
    expect(width).toBeCloseTo(0.1 * MOUTH_FLOOR, 4)
    expect(vertices[MOUTH]).toEqual(before)
  })

  it('is not there for a renderer that does not say which mesh it draws', () => {
    const { core } = fakeCore()
    const { renderer } = fakeRenderer()
    delete renderer.canShareBuffers
    expect(createFaceLayer(core, renderer, measureFace(core)!)).toBeUndefined()
  })
})

describe('the cat eyes on the model', () => {
  const slit = (size = 1, pupil = 0) => frame({ eyes: { part: 'slit', size }, pupil })
  const onIris = (sprite: FaceSprite): boolean => sprite.piece.anchor.startsWith('iris')

  it('lie in the iris at their full size through a change, so the painted pupil never shows', () => {
    const sprites = spritesOf(slit(0.4, 0.8), OPEN)
    expect(sprites.filter(onIris).map(({ scaleX, scaleY, round }) => [scaleX, scaleY, round])).toEqual([[1, 1, 0.8], [1, 1, 0.8]])
    // The points of the lashes grow with the change.
    expect(sprites.filter(sprite => !onIris(sprite)).map(({ piece, scaleY }) => [piece.anchor, scaleY])).toEqual([['lashR', 0.4], ['lashL', 0.4]])
    expect(spritesOf(slit(0), OPEN)).toEqual([])
    // A blink takes the points; the lids of the art lie over the pupil.
    expect(spritesOf(slit(), { eyeR: 0.1, eyeL: 0.1 }).map(sprite => sprite.piece.anchor)).toEqual(['irisR', 'irisL'])
  })

  it('are drawn in the mask of each eye, and leave all of her own eyes there', () => {
    const { core, opacities } = fakeCore()
    const { renderer, drawn, drawAll } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const now = slit()
    const sprites = spritesOf(now, OPEN)
    const hidden: number[] = []
    layer.around(now, sprites, sheetFor(sprites), () => {
      hidden.push(...opacities.filter(value => value === 0))
      drawAll()
    })
    expect(hidden).toEqual([])
    for (const side of ['R', 'L'])
      expect(drawn[drawn.indexOf(`pictures 1 mask of ${side} false`) - 1], side).toBe(`ArtMeshIrides${side}`)
    // The two points of the lashes, after the mouth.
    expect(drawn[drawn.indexOf('pictures 2 null false') - 1]).toBe('ArtMeshMouthClose')
  })

  it('move the points with the lashes and the pupils with the eyeballs', () => {
    const { core, vertices } = fakeCore()
    const meshes = measureFace(core)!
    const sprites = spritesOf(slit(), OPEN)
    const { rects } = sheetFor(sprites)
    const before = quadsOf(core, meshes, sprites, rects).positions
    for (const id of ['ArtMeshEyelashR2', 'ArtMeshEyelashL2']) {
      const points = vertices[at(id)]!
      for (let i = 1; i < points.length; i += 2)
        points[i] = points[i]! + 0.02
    }
    const after = quadsOf(core, meshes, sprites, rects).positions
    sprites.forEach((sprite, index) => {
      expect(after[index * 8 + 1]! - before[index * 8 + 1]!, sprite.piece.anchor).toBeCloseTo(onIris(sprite) ? 0 : 0.02, 4)
    })
  })

  it('are there without the points on a model that lacks the lashes', () => {
    const { core } = fakeCore(IDS.filter(id => !id.endsWith('2')))
    const meshes = measureFace(core)!
    const sprites = spritesOf(slit(), OPEN)
    const { positions } = quadsOf(core, meshes, sprites, sheetFor(sprites).rects)
    sprites.forEach((sprite, index) => {
      expect(positions.slice(index * 8, index * 8 + 8).some(value => value !== 0), sprite.piece.anchor).toBe(onIris(sprite))
    })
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
    const tall = (part: 'heart' | 'spiral' | 'star', lids: number) => spritesOf(frame({ eyes: { part, size: 1 } }), { eyeR: lids, eyeL: lids }).map(sprite => sprite.scaleY)
    expect(tall('heart', 0.5)).toEqual([0.5, 0.5])
    // All but shut: the shut eye of the art shows.
    expect(tall('heart', CLOSE_AT / 2)).toEqual([])
    expect(tall('spiral', 0.2)).toEqual([1, 1])
    // The lids of the art lie over the star, so it keeps its shape.
    expect(tall('star', 0.2)).toEqual([1, 1])
  })

  it('gives each picture a place of its own in the sheet', () => {
    const sprites = spritesOf(frame({ mouth: { part: 'cat', size: 1 }, eyes: { part: 'bean', size: 1 } }), OPEN)
    const { places } = packSprites(sprites, 0.5)
    expect(places).toHaveLength(sprites.length)
    for (let i = 1; i < places.length; i += 1)
      expect(places[i]!.x).toBeGreaterThan(places[i - 1]!.x + places[i - 1]!.width)
  })
})

describe('a change from one face to another', () => {
  const FACES: ReadonlyArray<FaceName | undefined> = [undefined, 'scrunch', 'beanStare', 'catPlead', 'starEyes', 'heartEyes', 'dizzy', 'catSmile', 'tongueOut', 'flustered', undefined]

  it('has no frame without eyes or without a mouth', () => {
    const { core, vertices, opacities, values } = fakeCore()
    const { renderer } = fakeRenderer()
    const layer = createFaceLayer(core, renderer, measureFace(core)!)!
    const drawnFace = createDrawnFace()
    const width = () => vertices[MOUTH]![2]! - vertices[MOUTH]![0]!
    const full = width()
    const wrong: string[] = []
    let nowMs = 0
    for (const face of FACES) {
      for (let i = 0; i < 40; i += 1) {
        nowMs += 8
        const now = drawnFace.step({ nowMs, face, canShow: true, speaking: false })
        if (!now)
          continue
        values.splice(0, 2, 1, 1)
        const sprites = spritesOf(now, writeFaceParameters(core, now))
        layer.around(now, sprites, sprites.length > 0 ? sheetFor(sprites) : undefined, () => {
          for (const side of ['R', 'L']) {
            // The open or the shut eye of the art, and the drawn eyes that are tall enough to be seen.
            const art = opacities[at(`ArtMeshEyelash${side}`)]!
            const pictures = sprites.filter(({ piece, scaleY }) => (EYE_PARTS as readonly string[]).includes(piece.part) && piece.anchor === `eye${side}` && scaleY >= CLOSE_AT - 1e-9).length
            if (art + pictures < 1)
              wrong.push(`${face} ${nowMs} eye ${side}`)
          }
          const mouth = opacities[MOUTH]! * (width() / full)
          const drawnMouth = sprites.filter(({ piece }) => piece.anchor === 'mouth').reduce((sum, sprite) => sum + sprite.scaleX, 0)
          if (mouth + drawnMouth < MOUTH_FLOOR - 1e-6)
            wrong.push(`${face} ${nowMs} mouth`)
        })
      }
    }
    expect(wrong).toEqual([])
  })
})
