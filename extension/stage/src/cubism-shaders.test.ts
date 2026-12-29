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
  expect(() => view.draw(gl, 1)).toThrow()
  expect(of('drawElements')).toHaveLength(0)
  expect(of('deleteProgram')).toHaveLength(of('createProgram').length)
  options.unlinked = false
  options.uncompiled = undefined
  view.draw(gl, 1)
  expect(of('drawElements')).toHaveLength(1)
  expect(of('useProgram')[0]![0]).toBeTruthy()
})
