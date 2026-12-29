/**
 * How the light is drawn (PRO-1261): in the one draw of a mesh, and not at all where the shader does not compile.
 * The renderer here has no context before its first draw, as the one of the library.
 */
import type { Material, SheenFrame } from './material-light'
import type { SheenRenderer } from './material-light-view'
import type { FakeGlOptions } from './fixtures/fake-gl'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { fakeGl, fakeSheenParts } from './fixtures/fake-gl'
import { SHEEN_FRAGMENT_SHADER, SHEEN_VERTEX_SHADER } from './material-light'
import { attachSheen } from './material-light-view'

/** The meshes by their numbers. */
const [HAIR, MORE_HAIR, PLAIN, BOW, SKIRT] = [0, 1, 2, 3, 4]
const MATERIALS: ReadonlyArray<Material | undefined> = ['hair', 'hair', undefined, 'bow', 'skirt']

const BOX = { x: 0, y: 0, halfW: 0.5, halfH: 0.5 }

function frameOf(part: Partial<SheenFrame> = {}): SheenFrame {
  return { head: { x: 0, y: 0.2, unit: 0.2 }, tilt: [1, 0], slide: [0, 0], hair: 1, fill: [0, 0, 0], skirt: 1, back: [0, 0, 0], glint: { amount: 1, sweep: 0 }, bowBox: BOX, skirtBox: BOX, ...part }
}

function setup(options: FakeGlOptions & { patched?: boolean, started?: boolean, unlit?: ReadonlyMap<number, ReadonlySet<number>> } = {}) {
  const context = fakeGl(options)
  /** The meshes that the library drew. */
  const library: unknown[] = []
  const faults: string[] = []
  const scene = { frame: frameOf() as SheenFrame | undefined, clip: null as unknown, mask: null as unknown }
  const renderer: SheenRenderer & { startUp: (gl: WebGLRenderingContext) => void } = {
    ...fakeSheenParts(),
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
  const original = { drawMesh: renderer.drawMesh }
  if (options.patched === false)
    delete (renderer as Partial<SheenRenderer>).canShareBuffers
  const attach = (): void => attachSheen(renderer, { materials: MATERIALS, unlit: options.unlit, frame: () => scene.frame, onFault: error => faults.push((error as Error).message) })
  // The stage takes the renderer over while it gets the model ready, before the first draw.
  attach()
  const untouched = context.calls.length
  if (options.started !== false)
    renderer.startUp(context.gl)
  /** Draws one mesh as the renderer does: the texture, the counts, the points, the opacity, the blend, the mesh. */
  const draw = (mesh: number, { texture = 0, blend = 0 } = {}): void =>
    renderer.drawMesh(texture, 6, 4, new Uint16Array(6), new Float32Array(8), new Float32Array(8), 1, blend, false, mesh)
  const share = (a: number, b: number): boolean => renderer.canShareBuffers(undefined, undefined, a, b)
  return { ...context, renderer, original, library, faults, scene, untouched, draw, share, attach }
}

describe('before the first draw of a model', () => {
  it('takes the renderer over without a context, and builds the shader at the first draw', () => {
    const { renderer, gl, faults, of, untouched, library, draw, share } = setup({ started: false })
    expect(untouched).toBe(0)
    expect(renderer.gl).toBeUndefined()
    expect(share(HAIR, PLAIN)).toBe(true)
    draw(HAIR)
    expect(library).toEqual([HAIR])
    expect(of('createProgram')).toEqual([])
    renderer.startUp(gl)
    draw(HAIR)
    draw(MORE_HAIR)
    expect(library).toEqual([HAIR])
    expect(of('createProgram')).toHaveLength(1)
    expect(faults).toEqual([])
  })
})

describe('where the shader of the light cannot be built', () => {
  const log = 'ERROR: 0:7: \'x\' : undeclared identifier'

  it.each([
    ['the vertex shader does not compile', { uncompiled: 'VERTEX_SHADER' as const }, `sheen-shader-uncompiled:vertex:${log}`],
    ['the fragment shader does not compile', { uncompiled: 'FRAGMENT_SHADER' as const }, `sheen-shader-uncompiled:fragment:${log}`],
    ['the program does not link', { unlinked: true }, 'sheen-program-unlinked:Varyings do not match'],
  ])('leaves every draw to the library, and reports the log once, when %s', (_, options, fault) => {
    const { library, faults, of, draw, share } = setup(options)
    expect(share(HAIR, PLAIN)).toBe(true)
    draw(HAIR)
    draw(MORE_HAIR)
    expect(library).toEqual([HAIR, MORE_HAIR])
    expect(of('drawElements')).toEqual([])
    expect(faults).toEqual([fault])
  })

  it('leaves the renderer as it was when it is not patched', () => {
    const { renderer, original, faults } = setup({ patched: false })
    expect(renderer.drawMesh).toBe(original.drawMesh)
    expect(faults).toEqual(['sheen-renderer-unpatched'])
  })

  it('builds and reports once for the models of one context', () => {
    const { gl, of, faults, draw, renderer } = setup({ unlinked: true })
    draw(HAIR)
    const other = setup({ started: false })
    other.renderer.startUp(gl)
    other.draw(HAIR)
    expect(other.library).toEqual([HAIR])
    expect(other.faults).toEqual([])
    expect(of('linkProgram')).toHaveLength(1)
    expect(faults).toHaveLength(1)
    expect(renderer.gl).toBe(gl)
  })

  it('tries again when the context was lost and is back', () => {
    const { canvas, of, faults, draw } = setup({ unlinked: true })
    draw(HAIR)
    canvas.dispatchEvent(new Event('webglcontextlost'))
    draw(HAIR)
    expect(of('linkProgram')).toHaveLength(2)
    expect(faults).toHaveLength(2)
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
  it('passes the hair fill to the shader and returns to the library after the fade', () => {
    const { draw, of, scene, library } = setup()
    scene.frame = frameOf({ fill: [0.06, 0.04, 0.02] })
    draw(HAIR)
    expect(of('uniform3f')).toContainEqual(['u_fill', 0.06, 0.04, 0.02])
    scene.frame = undefined
    draw(HAIR)
    expect(library).toEqual([HAIR])
    expect(of('drawElements')).toHaveLength(1)
  })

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
    const { canvas, state, renderer, gl, library, of, draw } = setup()
    // The shader of the first context is built at this draw.
    draw(HAIR)
    state.lost = true
    canvas.dispatchEvent(new Event('webglcontextlost'))
    draw(MORE_HAIR)
    expect(library).toEqual([MORE_HAIR])
    state.lost = false
    // The library gives the renderer the context once more, with new buffers.
    renderer._bufferData = { vertex: null, uv: null, index: null }
    renderer.startUp(gl)
    draw(HAIR)
    expect(library).toEqual([MORE_HAIR])
    expect(of('createProgram')).toHaveLength(2)
    expect(of('drawElements')).toHaveLength(2)
    const [first, second] = of('useProgram').flatMap(([program]) => program ? [program] : [])
    expect(second).not.toBe(first)
  })
})

// Clothes that are painted into a hair mesh, which follow the clothes of a turned direction (PRO-1272).
describe('the points that get no light', () => {
  /** The weights that were uploaded: a buffer of one number for each point. */
  const weights = (of: (name: string) => unknown[][]): number[][] =>
    of('bufferData').flatMap(([, data]) => data instanceof Float32Array && data.length % 4 === 0 && [...data].every(value => value === 0 || value === 1) && data.includes(1) ? [[...data]] : [])

  it('are left out of the light of their mesh, and of the same mesh in a batch', () => {
    const unlit = new Map([[MORE_HAIR, new Set([1, 2])]])
    const one = setup({ unlit })
    one.draw(MORE_HAIR)
    expect(weights(one.of)).toEqual([[1, 0, 0, 1]])
    expect(one.of('vertexAttribPointer').map(([at]) => at)).toEqual([0, 1, 2])

    // A batch lays the points of its meshes one after another, so the second one starts after the first.
    const batch = setup({ unlit })
    batch.renderer.drawMesh(0, 12, 8, new Uint16Array(12), new Float32Array(16), new Float32Array(16), 1, 0, false, HAIR, 0, 2)
    expect(weights(batch.of)).toEqual([[1, 1, 1, 1, 1, 0, 0, 1]])
  })

  it('cost the other meshes nothing: they take the whole light without a buffer', () => {
    const { of, draw } = setup({ unlit: new Map([[MORE_HAIR, new Set([1])]]) })
    draw(HAIR)
    expect(of('vertexAttribPointer').map(([at]) => at)).toEqual([0, 1])
    expect(of('vertexAttrib1f')).toEqual([[2, 1]])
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
    expect(SHEEN_FRAGMENT_SHADER).toContain('gl_FragColor = texColor * u_baseColor;')
  })

  it('keeps the light under the cover of the texel, as premultiplied colors must', () => {
    expect(SHEEN_FRAGMENT_SHADER).toContain('gl_FragColor.rgb = min(gl_FragColor.rgb + add * v_lit * texel.a * u_baseColor.rgb, vec3(gl_FragColor.a));')
  })

  // GLSL ES 1.00, as the shaders of the library, which a WebGL 1 and a WebGL 2 context both take.
  it('names no version, and asks for no precision that the GPU does not have', () => {
    for (const source of [SHEEN_VERTEX_SHADER, SHEEN_FRAGMENT_SHADER])
      expect(source).not.toContain('#version')
    expect(SHEEN_FRAGMENT_SHADER).toMatch(/#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif/)
  })
})
