/**
 * How the light is drawn (PRO-1261): in the one draw of a mesh, and not at all where the shader does not compile.
 */
import type { Material, SheenFrame } from './material-light'
import type { SheenRenderer } from './material-light-view'
import type { FakeGlOptions } from './fixtures/fake-gl'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { fakeGl, fakeSheenParts } from './fixtures/fake-gl'
import { SHEEN_FRAGMENT_SHADER } from './material-light'
import { attachSheen } from './material-light-view'

/** The meshes by their numbers. */
const [HAIR, MORE_HAIR, PLAIN, BOW, SKIRT] = [0, 1, 2, 3, 4]
const MATERIALS: ReadonlyArray<Material | undefined> = ['hair', 'hair', undefined, 'bow', 'skirt']

const BOX = { x: 0, y: 0, halfW: 0.5, halfH: 0.5 }

function frameOf(part: Partial<SheenFrame> = {}): SheenFrame {
  return { head: { x: 0, y: 0.2, unit: 0.2 }, tilt: [1, 0], slide: [0, 0], hair: 1, skirt: 1, back: [0, 0, 0], glint: { amount: 1, sweep: 0 }, bowBox: BOX, skirtBox: BOX, ...part }
}

function setup(options: FakeGlOptions & { patched?: boolean } = {}) {
  const context = fakeGl(options)
  /** The meshes that the library drew. */
  const library: unknown[] = []
  const faults: string[] = []
  const scene = { frame: frameOf() as SheenFrame | undefined, clip: null as unknown, mask: null as unknown }
  const renderer: SheenRenderer = {
    ...fakeSheenParts(context.gl),
    drawMesh: (...args) => {
      library.push(args[9])
      scene.clip = null
    },
    canShareBuffers: () => true,
    isCulling: () => false,
    getClippingContextBufferForDraw: () => scene.clip,
    setClippingContextBufferForDraw: clip => scene.clip = clip,
    getClippingContextBufferForMask: () => scene.mask,
  }
  const original = { drawMesh: renderer.drawMesh, canShareBuffers: renderer.canShareBuffers }
  if (options.patched === false)
    delete (renderer as Partial<SheenRenderer>).canShareBuffers
  const attach = (): void => attachSheen(renderer, { materials: MATERIALS, frame: () => scene.frame, onFault: error => faults.push((error as Error).message) })
  attach()
  /** Draws one mesh as the renderer does: the texture, the counts, the points, the opacity, the blend, the mesh. */
  const draw = (mesh: number, { texture = 0, blend = 0 } = {}): void =>
    renderer.drawMesh(texture, 6, 4, new Uint16Array(6), new Float32Array(8), new Float32Array(8), 1, blend, false, mesh)
  const share = (a: number, b: number): boolean => renderer.canShareBuffers(undefined, undefined, a, b)
  return { ...context, renderer, original, library, faults, scene, draw, share, attach }
}

describe('where the shader of the light cannot be built', () => {
  it.each([
    ['the vertex shader does not compile', { uncompiled: 'VERTEX_SHADER' as const }, 'sheen-shader-uncompiled'],
    ['the fragment shader does not compile', { uncompiled: 'FRAGMENT_SHADER' as const }, 'sheen-shader-uncompiled'],
    ['the program does not link', { unlinked: true }, 'sheen-program-unlinked'],
    ['the renderer is not patched', { patched: false }, 'sheen-renderer-unpatched'],
  ])('leaves the renderer as it was when %s', (_, options, fault) => {
    const { renderer, original, library, faults, of, draw } = setup(options)
    expect(renderer.drawMesh).toBe(original.drawMesh)
    if (!('patched' in options))
      expect(renderer.canShareBuffers).toBe(original.canShareBuffers)
    expect(() => draw(HAIR)).not.toThrow()
    expect(library).toEqual([HAIR])
    expect(of('drawElements')).toEqual([])
    expect(faults).toEqual([fault])
  })

  it('builds the shader once for the models of one context', () => {
    const { of, attach, renderer, original } = setup({ unlinked: true })
    attach()
    expect(of('linkProgram')).toHaveLength(1)
    expect(renderer.drawMesh).toBe(original.drawMesh)
  })

  it('goes back to the draw of the library when the light fails in a draw', () => {
    const { gl, library, faults, draw, share } = setup()
    ;(gl as unknown as Record<string, unknown>).drawElements = () => {
      throw new Error('draw-failed')
    }
    draw(HAIR)
    draw(MORE_HAIR)
    expect(library).toEqual([HAIR, MORE_HAIR])
    expect(faults).toEqual(['draw-failed'])
    expect(share(HAIR, PLAIN)).toBe(true)
  })
})

describe('the draw of a mesh with light', () => {
  it('is the only draw of that mesh, in its colors, and leaves no clip', () => {
    const { library, of, draw, scene } = setup()
    draw(MORE_HAIR)
    expect(library).toEqual([])
    expect(of('drawElements')).toEqual([['TRIANGLES', 6, 'UNSIGNED_SHORT', 0]])
    expect(of('blendFuncSeparate')).toEqual([['ONE', 'ONE_MINUS_SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA']])
    const colors = Object.fromEntries(of('uniform4fv').map(([name, value]) => [name, [...value as Float32Array]]))
    expect(colors).toEqual({ u_multiplyColor: [4, 5, 6, 7], u_screenColor: [-4, -5, -6, -7] })
    expect(scene.clip).toBeNull()
    expect(of('useProgram').at(-1)).toEqual([null])
  })

  it('is left to the library for a mesh without light, a clipped one, a mask, another blend, and another picture', () => {
    const { library, of, draw, scene } = setup()
    draw(PLAIN)
    draw(HAIR, { blend: 1 })
    // The drawn features of her face go in the name of a mesh, with their own picture.
    draw(HAIR, { texture: 64 })
    scene.clip = 'eye'
    draw(HAIR)
    scene.mask = 'mask'
    draw(HAIR)
    scene.mask = null
    scene.frame = undefined
    draw(HAIR)
    expect(library).toEqual([PLAIN, HAIR, HAIR, HAIR, HAIR, HAIR])
    expect(of('drawElements')).toEqual([])
  })

  it('is left to the library while the context is lost, and builds the shader anew when it is back', () => {
    const { canvas, state, library, of, draw } = setup()
    state.lost = true
    canvas.dispatchEvent(new Event('webglcontextlost'))
    draw(HAIR)
    expect(library).toEqual([HAIR])
    state.lost = false
    draw(HAIR)
    expect(library).toEqual([HAIR])
    expect(of('createProgram')).toHaveLength(2)
    expect(of('drawElements')).toHaveLength(1)
  })
})

describe('the batches', () => {
  it('keep meshes of one light together, and apart from the others', () => {
    const { share } = setup()
    expect(share(HAIR, MORE_HAIR)).toBe(true)
    expect(share(PLAIN, PLAIN)).toBe(true)
    expect(share(HAIR, PLAIN)).toBe(false)
    expect(share(PLAIN, BOW)).toBe(false)
    expect(share(BOW, SKIRT)).toBe(false)
  })

  it('are those of the library where no light falls: without a frame, and on a bow at rest', () => {
    const { share, scene, draw, library } = setup()
    // She stands still and her head does not turn, so the bow has no glint.
    scene.frame = frameOf({ glint: { amount: 0, sweep: 0 } })
    expect(share(PLAIN, BOW)).toBe(true)
    draw(BOW)
    expect(library).toEqual([BOW])
    scene.frame = undefined
    expect(share(HAIR, PLAIN)).toBe(true)
  })
})

describe('the shader of a mesh with light', () => {
  it('gives the color of a mesh as the shader of the library does', () => {
    const patch = readFileSync(new URL('../../../patches/pixi-live2d-display+0.4.0.patch', import.meta.url), 'utf8')
    const line = patch.split('\n').find(part => part.startsWith('+const fragmentShaderSrcPremultipliedAlpha'))!
    const statements = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')).split(/[;{}]/).map(part => part.trim())
    const color = statements.filter(part => part.startsWith('texColor.rgb'))
    expect(color).toHaveLength(2)
    for (const statement of color)
      expect(SHEEN_FRAGMENT_SHADER).toContain(statement)
    expect(statements).toContain('gl_FragColor = texColor * u_baseColor')
    expect(SHEEN_FRAGMENT_SHADER).toContain('gl_FragColor = texColor * u_baseColor + vec4(add * texel.a * u_baseColor.rgb, 0.0);')
  })
})
