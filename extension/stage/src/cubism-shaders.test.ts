import { Matrix } from '@pixi/math'
import { afterAll, afterEach, expect, it, vi } from 'vitest'

import { fakeGl, fakeSheenParts } from './fixtures/fake-gl'

// Use the same ESM renderer as the stage. No moc or Core is needed for one triangle.
vi.stubGlobal('window', { Live2DCubismCore: {} })
const cubism = await import('pixi-live2d-display/cubism4')
// The renderer is exported at runtime but omitted from the package's public types.
const Renderer = Reflect.get(cubism, 'CubismRenderer_WebGL')
afterEach(() => Renderer.doStaticRelease())
afterAll(() => vi.unstubAllGlobals())

function model() {
  const renderer = new Renderer()
  renderer.setIsPremultipliedAlpha(true)
  renderer.getModel = fakeSheenParts().getModel
  renderer.drawModel = () => renderer.drawMesh(0, 3, 3, new Uint16Array([0, 1, 2]), new Float32Array(6), new Float32Array(6), 1, 0, false, 0)
  return viewOf(renderer)
}

function viewOf(renderer: InstanceType<typeof Renderer>) {
  const internal = Object.assign(Object.create(cubism.Cubism4InternalModel.prototype), {
    renderer, drawingMatrix: new Matrix(), updateTransform() {},
  })
  const start = vi.spyOn(renderer, 'startUp')
  const view = { internalModel: internal, registerInteraction() {}, textures: [], glContextID: -1, worldTransform: new Matrix() }
  const reset = { reset() {} }
  function draw(gl: WebGLRenderingContext, id: number | undefined) {
    Reflect.apply(cubism.Live2DModel.prototype['_render'], view, [{
      gl, CONTEXT_UID: id, plugins: {}, batch: reset, geometry: reset, shader: reset, state: reset, texture: reset,
      framebuffer: { viewport: {} }, globalUniforms: { uniforms: { projectionMatrix: new Matrix() } },
    }])
  }
  return { draw, start, renderer }
}

// Each pair is an eye mask and its clipped lashes. The second eye in B makes
// Cubism allocate a different channel for the lashes we switch back from.
function eyes(gl: WebGLRenderingContext, shapes: Float32Array[]) {
  const renderer = new Renderer()
  renderer.setIsPremultipliedAlpha(true)
  const meshes = [...shapes, ...shapes]
  const textures = meshes.map(() => gl.createTexture()!)
  textures.forEach((texture, i) => renderer.bindTexture(i, texture))
  const masks = meshes.map((_, i) => i < shapes.length ? [] : [i - shapes.length])
  const indices = meshes.map(points => new Uint16Array(points.length === 6 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]))
  renderer.initialize({
    ...fakeSheenParts().getModel(),
    isUsingMasking: () => true,
    getDrawableCount: () => meshes.length,
    getDrawableMasks: () => masks,
    getDrawableMaskCounts: () => masks.map(mask => mask.length),
    getDrawableRenderOrders: () => meshes.map((_, i) => i),
    getDrawableDynamicFlagVertexPositionsDidChange: () => true,
    getDrawableDynamicFlagIsVisible: (i: number) => masks[i].length > 0,
    getDrawableTextureIndices: (i: number) => i,
    getDrawableVertexCount: (i: number) => meshes[i].length / 2,
    getDrawableVertices: (i: number) => meshes[i],
    getDrawableVertexUvs: (i: number) => new Float32Array(meshes[i].length),
    getDrawableVertexIndexCount: (i: number) => indices[i].length,
    getDrawableVertexIndices: (i: number) => indices[i],
    getDrawableCulling: () => false,
    getDrawableOpacity: () => 1,
    getDrawableBlendMode: () => 0,
    getDrawableInvertedMaskBit: (i: number) => shapes.length === 2 && i === shapes.length,
  })
  return { ...viewOf(renderer), textures, indices, meshes }
}

it('shares programs but restores the eye mask and clipped lashes across A, B, A', () => {
  const { gl, calls, of } = fakeGl()
  gl.createTexture = () => ({} as WebGLTexture)
  gl.createFramebuffer = () => ({} as WebGLFramebuffer)
  gl.getParameter = () => null
  const attachments = new Map<unknown, unknown>()
  const a = eyes(gl, [new Float32Array([1, 1, 2, 1, 1, 2])])
  const b = eyes(gl, [new Float32Array([2, 1, 3, 1, 2, 2]), new Float32Array([4, 2, 6, 2, 6, 4, 4, 4])])

  function draw(view: ReturnType<typeof eyes>) {
    const from = calls.length
    view.draw(gl, 1)
    // Track the texture attached to each mask framebuffer, including on return to A.
    const frame = calls.slice(from)
    let framebuffer: unknown = null
    const draws: { end: number, framebuffer: unknown }[] = []
    frame.forEach(([name, args], end) => {
      if (name === 'bindFramebuffer')
        framebuffer = args[1]
      if (name === 'framebufferTexture2D')
        attachments.set(framebuffer, args[3])
      if (name === 'drawElements')
        draws.push({ end, framebuffer })
    })
    expect(draws).toHaveLength(view.meshes.length)
    const target = attachments.get(draws[0].framebuffer)
    expect(target).toBeTruthy()
    const passes = draws.map(({ end, framebuffer }, i) => {
      // The draw's program binding separates its texture writes from allocation.
      const start = frame.slice(0, end).findLastIndex(([name]) => name === 'useProgram')
      const commands = frame.slice(start, end + 1)
      const args = (name: string) => commands.filter(([op]) => op === name).map(([, values]) => values)
      const mask = i < draws.length / 2
      const channel = i % (draws.length / 2)
      expect(args('activeTexture').flat()).toEqual(mask ? [gl.TEXTURE0] : [gl.TEXTURE1, gl.TEXTURE0])
      const binds = args('bindTexture')
      expect(binds).toHaveLength(mask ? 1 : 2)
      expect(binds.at(-1)![1]).toBe(view.textures[i])
      if (mask) {
        expect(attachments.get(framebuffer)).toBe(target)
      }
      else {
        expect(framebuffer).toBeNull()
        expect(binds[0]![1]).toBe(target)
        expect(args('uniform1i')).toContainEqual(['s_texture1', 1])
      }
      expect(args('uniform1i')).toContainEqual(['s_texture0', 0])
      const flag = channel === 0 ? [1, 0, 0, 0] : [0, 1, 0, 0]
      expect(args('uniform4f')).toContainEqual(['u_channelFlag', ...flag])
      const clip = args('uniformMatrix4fv').find(([key]) => key === 'u_clipMatrix')!
      expect(clip[1]).toBe(false)
      const matrix = (clip[2] as Float32Array).slice()
      // The center of the clipped bounds maps to the center of the mask
      // in clip space for the mask pass and in texture space for the lashes.
      const points = view.meshes[i]
      for (const axis of [0, 1]) {
        const coords = points.filter((_, j) => j % 2 === axis)
        const center = (Math.min(...coords) + Math.max(...coords)) / 2
        expect(matrix[axis * 5] * center + matrix[12 + axis]).toBeCloseTo(mask ? 0 : 0.5)
      }
      expect(args('bufferData')).toContainEqual([gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW])
      expect(args('bufferData')).toContainEqual([gl.ELEMENT_ARRAY_BUFFER, view.indices[i], gl.DYNAMIC_DRAW])
      expect(args('drawElements')).toEqual([[gl.TRIANGLES, view.indices[i].length, gl.UNSIGNED_SHORT, 0]])
      const program = args('useProgram')[0][0]
      const fragment = of('attachShader').find(([p, shader]) =>
        p === program && (shader as WebGLShader & { type: number }).type === gl.FRAGMENT_SHADER)
      const source = of('shaderSource').find(([shader]) => shader === fragment?.[1])?.[1]
      const inverted = view === b && i === 2
      const shaderName = mask ? 'fragmentShaderSrcsetupMask'
        : inverted ? 'fragmentShaderSrcMaskInvertedPremultipliedAlpha' : 'fragmentShaderSrcMaskPremultipliedAlpha'
      expect(source).toEqual(expect.any(String))
      expect(source).toBe(Reflect.get(cubism, shaderName))
      return { program, matrix }
    })
    return { target, passes }
  }

  const first = draw(a)
  const other = draw(b)
  const back = draw(a)
  expect(attachments.size).toBe(2)
  expect(other.target).not.toBe(first.target)
  expect(back.target).toBe(first.target)
  expect(back.passes.map(p => p.matrix)).toEqual(first.passes.map(p => p.matrix))
  expect(other.passes[1].matrix).not.toEqual(first.passes[0].matrix)
  expect(other.passes[3].matrix).not.toEqual(first.passes[1].matrix)

  // With the previous patch the GL arguments above still match, but a second set is linked.
  expect(of('linkProgram')).toHaveLength(4)
  const [mask, lashes] = first.passes
  expect(mask.program).not.toBe(lashes.program)
  expect(other.passes[0].program).toBe(mask.program)
  expect(other.passes[1].program).toBe(mask.program)
  expect(other.passes[2].program).not.toBe(lashes.program) // inverted mask
  expect(other.passes[3].program).toBe(lashes.program)
  expect(back.passes[0].program).toBe(mask.program)
  expect(back.passes[1].program).toBe(lashes.program)
})

it('initializes each model but builds the four programs just once for six views', () => {
  const { gl, of } = fakeGl()
  const views = Array.from({ length: 6 }, model)
  for (const view of [...views, ...views])
    view.draw(gl, 1)
  for (const view of views)
    expect(view.start).toHaveBeenCalledTimes(1)
  expect(of('drawElements')).toHaveLength(12)
  expect(of('createBuffer')).toHaveLength(6 * 3)
  expect(of('createProgram')).toHaveLength(4)
  expect(of('linkProgram')).toHaveLength(4)
})

it('selects the right context again even when a returning model needs no initialization', () => {
  const a = fakeGl()
  const b = fakeGl()
  const first = model()
  const second = model()
  first.draw(a.gl, 1)
  second.draw(b.gl, 1)
  first.draw(a.gl, 1)
  expect(first.start).toHaveBeenCalledTimes(1)
  expect(a.of('useProgram').filter(([program]) => program)).toHaveLength(2)
  expect(b.of('useProgram').filter(([program]) => program)).toHaveLength(1)
  expect(a.of('createProgram')).toHaveLength(8)
  expect(b.of('createProgram')).toHaveLength(4)
  first.draw(b.gl, 1)
  expect(first.start).toHaveBeenCalledTimes(2)
  expect(b.of('createProgram')).toHaveLength(8)
})

it('does not reuse programs after loss or after Pixi replaces the generation on the same object', () => {
  const { gl, of, state } = fakeGl()
  const view = model()
  view.draw(gl, 1)
  state.lost = true
  view.draw(gl, 1)
  expect(of('drawElements')).toHaveLength(1)
  state.lost = false
  view.draw(gl, 2)
  model().draw(gl, 2)
  expect(of('createProgram')).toHaveLength(8)
  view.draw(gl, 3)
  expect(of('createProgram')).toHaveLength(12)
})

it('does not share programs across views without a known context number', () => {
  const { gl, of } = fakeGl()
  model().draw(gl, undefined)
  model().draw(gl, undefined)
  expect(of('createProgram')).toHaveLength(8)
})

it('keeps shared programs on model release and rebuilds them after static release', () => {
  const { gl, of } = fakeGl()
  const first = model()
  const other = model()
  first.draw(gl, 0)
  other.draw(gl, 0)
  first.renderer.release()
  other.draw(gl, 0)
  expect(of('deleteProgram')).toHaveLength(0)
  Renderer.doStaticRelease()
  expect(of('deleteProgram')).toHaveLength(4)
  expect(new Set(of('deleteProgram').map(([program]) => program)).size).toBe(4)
  other.draw(gl, 0)
  model().draw(gl, 0)
  expect(of('createProgram')).toHaveLength(8)
})

it('retries a failed model start before drawing', () => {
  const { gl, of } = fakeGl()
  const view = model()
  view.start.mockImplementationOnce(() => { throw new Error('start failed') })
  expect(() => view.draw(gl, 1)).toThrow('start failed')
  view.draw(gl, 1)
  expect(view.start).toHaveBeenCalledTimes(2)
  expect(of('drawElements')).toHaveLength(1)
  const other = fakeGl()
  view.start.mockImplementationOnce(() => {
    view.renderer.gl = other.gl
    throw new Error('incomplete start')
  })
  expect(() => view.draw(other.gl, 1)).toThrow('incomplete start')
  view.draw(other.gl, 1)
  expect(view.start).toHaveBeenCalledTimes(4)
})

it('discards partially built programs and retries on the next draw', () => {
  const { gl, of } = fakeGl()
  const view = model()
  gl.getUniformLocation = vi.fn(gl.getUniformLocation).mockImplementationOnce(() => { throw new Error('setup failed') })
  expect(() => view.draw(gl, 1)).toThrow('setup failed')
  view.draw(gl, 1)
  expect(of('createProgram')).toHaveLength(8)
  model().draw(gl, 1)
  expect(of('createProgram')).toHaveLength(8)
  expect(of('drawElements')).toHaveLength(2)
})

it.each(['compile', 'link'])('retries after a %s failure without using incomplete programs', (failure) => {
  const options = { unlinked: failure === 'link', uncompiled: failure === 'compile' ? 'FRAGMENT_SHADER' as const : undefined }
  const { gl, of } = fakeGl(options)
  const view = model()
  expect(() => view.draw(gl, 1)).toThrow('Cubism shader program unavailable')
  expect(of('getShaderParameter').length).toBeGreaterThan(0)
  expect(of('linkProgram')).toHaveLength(failure === 'compile' ? 0 : 4)
  expect(of('useProgram')).toHaveLength(0)
  expect(of('drawElements')).toHaveLength(0)
  expect(of('deleteProgram')).toHaveLength(of('createProgram').length)
  options.unlinked = false
  options.uncompiled = undefined
  view.draw(gl, 1)
  expect(of('drawElements')).toHaveLength(1)
  const retried = of('useProgram')[0]![0]
  expect(retried).toBeTruthy()
  expect(of('deleteProgram').map(([program]) => program)).not.toContain(retried)
  expect(of('linkProgram').map(([program]) => program)).toContain(retried)
})
