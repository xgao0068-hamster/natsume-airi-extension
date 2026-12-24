/** A WebGL context and a Cubism renderer that draw nothing and write down what was asked (PRO-1261). */
import type { SheenRenderer } from '../material-light-view'

export interface FakeGlOptions {
  /** The kind of shader that does not compile. */
  uncompiled?: 'VERTEX_SHADER' | 'FRAGMENT_SHADER'
  unlinked?: boolean
}

export function fakeGl(options: FakeGlOptions = {}) {
  const calls: Array<[name: string, args: unknown[]]> = []
  const state = { lost: false }
  const canvas = new EventTarget()
  const answers: Record<string, (...args: any[]) => unknown> = {
    createShader: (type: string) => ({ type }),
    createProgram: () => ({}),
    createBuffer: () => ({}),
    getShaderParameter: (shader: { type: string }) => shader.type !== options.uncompiled,
    getProgramParameter: () => !options.unlinked,
    // As a driver writes them: with lines, and a zero at the end.
    getShaderInfoLog: () => 'ERROR: 0:7: \'x\' : undeclared identifier\n\0',
    getProgramInfoLog: () => 'Varyings do not match\n\0',
    getUniformLocation: (_program: unknown, name: string) => name,
    isContextLost: () => state.lost,
  }
  const functions: Record<string, unknown> = {}
  // A name in capitals is a number of WebGL, and it stands for itself. Every other name is a call.
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (_target, name: string | symbol) => {
      // A failed assertion asks for symbols when it prints the context.
      if (typeof name !== 'string')
        return undefined
      if (name === 'canvas')
        return canvas
      if (/^[A-Z0-9_]+$/.test(name))
        return name
      functions[name] ??= (...args: unknown[]) => {
        calls.push([name, args])
        return answers[name]?.(...args)
      }
      return functions[name]
    },
    set: (_target, name: string, value) => {
      functions[name] = value
      return true
    },
  }) as unknown as WebGLRenderingContext
  /** The arguments of each call of one name. */
  const of = (name: string): unknown[][] => calls.filter(([called]) => called === name).map(([, args]) => args)
  return { gl, calls, of, state, canvas }
}

/**
 * What a renderer of the library has, over what a test gives it. Each mesh has the texture 0. As the real one, it
 * has no context until `startUp`, which the library calls at the first draw of the model.
 */
export function fakeSheenParts(drawables = 32) {
  const multiplyColors = Float32Array.from({ length: drawables * 4 }, (_, at) => at)
  const screenColors = Float32Array.from({ length: drawables * 4 }, (_, at) => -at)
  return {
    gl: undefined as WebGLRenderingContext | undefined,
    startUp(context: WebGLRenderingContext): void {
      this.gl = context
    },
    _bufferData: { vertex: null, uv: null, index: null },
    _textures: { 0: {} },
    _sortedDrawableIndexList: Array.from({ length: drawables }, (_, drawable) => drawable),
    getModel: () => ({ getDrawableTextureIndices: () => 0, getDrawableVertexCount: () => 4, getModel: () => ({ drawables: { multiplyColors, screenColors } }) }),
    getClippingContextBufferForMask: (): unknown => null,
    setClippingContextBufferForMask: () => {},
    getModelColor: () => ({ R: 0.5, G: 0.8, B: 1, A: 1 }),
    getMvpMatrix: () => ({ getArray: () => new Float32Array(16) }),
  } satisfies Partial<SheenRenderer> & { startUp: (context: WebGLRenderingContext) => void }
}
