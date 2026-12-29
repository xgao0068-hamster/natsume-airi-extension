/**
 * Draws the light on her hair and cloth (see `material-light.ts`). It wraps the draw of a mesh of the Cubism
 * renderer: a mesh that has light in this frame is drawn once, by the shader of the light in place of the one of
 * the library. The order of the draws stays as it was, so what is over a mesh covers its light, and no picture is
 * drawn first. Every other mesh is drawn by the library.
 *
 * The renderer has no WebGL context until its first draw, so the shader is built at the first draw that has light,
 * and anew after the context was lost. Where it cannot be built, every draw is left to the library, and she is
 * drawn as without the light.
 */

import type { Material, SheenFrame } from './material-light'
import { litAs, MATERIAL_CODES, SHEEN_FRAGMENT_SHADER, SHEEN_VERTEX_SHADER } from './material-light'

/** The part of the model of the renderer that is used here. */
interface SheenModel {
  getDrawableTextureIndices: (drawable: number) => number
  getDrawableVertexCount: (drawable: number) => number
  getModel: () => { drawables: { multiplyColors: Float32Array, screenColors: Float32Array } }
}

/** The part of the Cubism renderer of `pixi-live2d-display`, as patched, that is used here. */
export interface SheenRenderer {
  /** Not there before the first draw of the model: the library gives the renderer its context then. */
  gl: WebGLRenderingContext | undefined
  drawMesh: (...args: any[]) => void
  /** Whether two drawables go into one batch. */
  canShareBuffers: (model: unknown, clips: unknown, a: number, b: number) => boolean
  /** `lit` is added here: the library makes the whole object anew with a new context. */
  _bufferData: { vertex: WebGLBuffer | null, uv: WebGLBuffer | null, index: WebGLBuffer | null, lit?: WebGLBuffer | null }
  /** The meshes in the order that they are drawn in: a batch is a run of them. */
  _sortedDrawableIndexList: number[]
  /** The textures of the model, by their numbers. */
  _textures: Record<number, WebGLTexture | null | undefined>
  getModel: () => SheenModel
  isCulling: () => boolean
  getClippingContextBufferForMask: () => unknown
  getClippingContextBufferForDraw: () => unknown
  setClippingContextBufferForMask: (clip: any) => void
  setClippingContextBufferForDraw: (clip: any) => void
  getModelColor: () => { R: number, G: number, B: number, A: number }
  getMvpMatrix: () => { getArray: () => Float32Array }
}

export interface SheenSource {
  materials: ReadonlyArray<Material | undefined>
  /** The points of a mesh that get no light: clothes that are painted into it. */
  unlit?: ReadonlyMap<number, ReadonlySet<number>>
  /** The light of the frame that is drawn now, or `undefined` when there is none. */
  frame: () => SheenFrame | undefined
  /** Called once when the light cannot be drawn. It stays off then, until the context is made anew. */
  onFault: (error: unknown) => void
}

/** The attribute that says how much of the light a point takes. It is 1 where nothing says otherwise. */
const LIT = 2

const UNIFORMS = ['u_matrix', 'u_texture', 'u_kind', 'u_baseColor', 'u_multiplyColor', 'u_screenColor', 'u_head', 'u_turn', 'u_box', 'u_amount', 'u_back', 'u_fill'] as const

interface Program {
  program: WebGLProgram
  at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
}

/** The program of each context, or why it has none: the models share a context, so it is tried once. */
const programs = new WeakMap<WebGLRenderingContext, Program | Error>()
/** The contexts whose loss is watched. */
const watched = new WeakSet<WebGLRenderingContext>()
/** The failures that were reported. The models of one context meet the same one. */
const reported = new WeakSet<Error>()

/** The log of the compiler on one line, for the fault report. */
function oneLine(log: string | null | undefined): string {
  return (log ?? '').replace(/[\0\s]+/g, ' ').trim()
}

function compile(gl: WebGLRenderingContext, type: number, source: string, kind: 'vertex' | 'fragment'): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader)
    throw new Error(`sheen-shader-unmade:${kind}`)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(`sheen-shader-uncompiled:${kind}:${oneLine(gl.getShaderInfoLog(shader))}`)
  return shader
}

function build(gl: WebGLRenderingContext): Program {
  const program = gl.createProgram()
  if (!program)
    throw new Error('sheen-program-unmade')
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, SHEEN_VERTEX_SHADER, 'vertex'))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, SHEEN_FRAGMENT_SHADER, 'fragment'))
  gl.bindAttribLocation(program, 0, 'a_position')
  gl.bindAttribLocation(program, 1, 'a_texCoord')
  gl.bindAttribLocation(program, LIT, 'a_lit')
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(`sheen-program-unlinked:${oneLine(gl.getProgramInfoLog(program))}`)
  const at = Object.fromEntries(UNIFORMS.map(name => [name, gl.getUniformLocation(program, name)])) as Program['at']
  return { program, at }
}

function programOf(gl: WebGLRenderingContext): Program | Error {
  let known = programs.get(gl)
  if (!known) {
    // A context that is lost takes its programs with it, and one that could not build may do so when it is back.
    if (!watched.has(gl)) {
      watched.add(gl)
      ;(gl.canvas as Partial<EventTarget> | undefined)?.addEventListener?.('webglcontextlost', () => programs.delete(gl))
    }
    try {
      known = build(gl)
    }
    catch (error) {
      known = error as Error
    }
    programs.set(gl, known)
  }
  return known
}

/** Adds the light to the draws of one model. */
export function attachSheen(renderer: SheenRenderer, source: SheenSource): void {
  // Without the batches of the patched library, the arguments of a mesh are not these.
  if (typeof renderer.canShareBuffers !== 'function') {
    source.onFault(new Error('sheen-renderer-unpatched'))
    return
  }
  const base = renderer.drawMesh
  /**
   * How much of the light each point of a draw takes, or `undefined` when every one takes it all. The points are
   * those of one mesh, or of the meshes of a batch one after another, as the renderer lays them out.
   */
  const weightsOf = (vertexCount: number, drawable: number, start?: number, end?: number): Float32Array | undefined => {
    const { unlit } = source
    if (!unlit)
      return undefined
    const meshes = start !== undefined && end !== undefined && end > start + 1
      ? renderer._sortedDrawableIndexList.slice(start, end)
      : [drawable]
    if (!meshes.some(mesh => unlit.has(mesh)))
      return undefined
    const weights = new Float32Array(vertexCount).fill(1)
    let from = 0
    for (const mesh of meshes) {
      for (const vertex of unlit.get(mesh) ?? [])
        weights[from + vertex] = 0
      from += renderer.getModel().getDrawableVertexCount(mesh)
    }
    return weights
  }

  const report = (failure: Error): void => {
    if (reported.has(failure))
      return
    reported.add(failure)
    source.onFault(failure)
  }

  /** The light and the program of this draw, or `undefined` when she is drawn without light. */
  const lit = (): { frame: SheenFrame, gl: WebGLRenderingContext, program: Program } | undefined => {
    const frame = source.frame()
    const { gl } = renderer
    if (!frame || !gl || gl.isContextLost())
      return undefined
    const program = programOf(gl)
    if (program instanceof Error) {
      report(program)
      return undefined
    }
    return { frame, gl, program }
  }

  const draw = (args: any[], { frame, gl, program: { program, at } }: NonNullable<ReturnType<typeof lit>>, material: Material): void => {
    const [textureNo, indexCount, vertexCount, indices, positions, uvs, opacity, , , drawable, start, end] = args
    const buffers = renderer._bufferData
    if (renderer.isCulling())
      gl.enable(gl.CULL_FACE)
    else
      gl.disable(gl.CULL_FACE)
    gl.frontFace(gl.CCW)
    gl.useProgram(program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, renderer._textures[textureNo] ?? null)
    buffers.vertex ??= gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.vertex)
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    buffers.uv ??= gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.uv)
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0)
    const weights = weightsOf(vertexCount, drawable, start, end)
    if (weights) {
      buffers.lit ??= gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.lit)
      gl.bufferData(gl.ARRAY_BUFFER, weights, gl.DYNAMIC_DRAW)
      gl.enableVertexAttribArray(LIT)
      gl.vertexAttribPointer(LIT, 1, gl.FLOAT, false, 0, 0)
    }
    else {
      gl.disableVertexAttribArray(LIT)
      gl.vertexAttrib1f(LIT, 1)
    }
    buffers.index ??= gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW)
    // The blend of a normal mesh, with premultiplied colors.
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    const color = renderer.getModelColor()
    const cover = color.A * opacity
    const { multiplyColors, screenColors } = renderer.getModel().getModel().drawables
    gl.uniformMatrix4fv(at.u_matrix, false, renderer.getMvpMatrix().getArray())
    gl.uniform1i(at.u_texture, 0)
    gl.uniform4f(at.u_baseColor, color.R * cover, color.G * cover, color.B * cover, cover)
    gl.uniform4fv(at.u_multiplyColor, multiplyColors.subarray(drawable * 4, drawable * 4 + 4))
    gl.uniform4fv(at.u_screenColor, screenColors.subarray(drawable * 4, drawable * 4 + 4))
    gl.uniform3f(at.u_head, frame.head.x, frame.head.y, 1 / frame.head.unit)
    gl.uniform4f(at.u_turn, frame.tilt[0], frame.tilt[1], frame.slide[0], frame.slide[1])
    gl.uniform4f(at.u_amount, frame.hair, frame.glint.amount, frame.glint.sweep, frame.skirt)
    gl.uniform3f(at.u_back, frame.back[0], frame.back[1], frame.back[2])
    gl.uniform3f(at.u_fill, frame.fill[0], frame.fill[1], frame.fill[2])
    const box = material === 'bow' ? frame.bowBox : material === 'skirt' ? frame.skirtBox : undefined
    gl.uniform1f(at.u_kind, MATERIAL_CODES[material])
    if (box)
      gl.uniform4f(at.u_box, box.x, box.y, 1 / box.halfW, 1 / box.halfH)
    gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0)

    // As the renderer leaves things after a mesh.
    if (weights)
      gl.disableVertexAttribArray(LIT)
    gl.useProgram(null)
    renderer.setClippingContextBufferForDraw(null)
    renderer.setClippingContextBufferForMask(null)
  }

  /**
   * The light that a draw of the renderer takes. A mask, a clipped mesh, and a mesh with another blend take
   * none, and neither does a draw of another picture in the name of a mesh (the drawn features of her face).
   */
  const materialOf = (args: any[], frame: SheenFrame): Material | undefined => {
    const [textureNo, , , , , , , blend, , drawable] = args
    // The blend mode 0 is the normal one.
    if (drawable === undefined || blend !== 0 || renderer.getClippingContextBufferForMask() != null || renderer.getClippingContextBufferForDraw() != null)
      return undefined
    const material = litAs(source.materials, frame, drawable)
    return material && renderer.getModel().getDrawableTextureIndices(drawable) === textureNo ? material : undefined
  }

  const shares = renderer.canShareBuffers
  renderer.canShareBuffers = function canShareBuffersWithSheen(this: SheenRenderer, model, clips, a, b): boolean {
    // One batch is drawn by one shader, with one kind of light.
    const frame = lit()?.frame
    if (litAs(source.materials, frame, a) !== litAs(source.materials, frame, b))
      return false
    return shares.call(this, model, clips, a, b)
  }

  renderer.drawMesh = function drawMeshWithSheen(this: SheenRenderer, ...args: any[]): void {
    const light = lit()
    const material = light && materialOf(args, light.frame)
    if (light && material) {
      try {
        draw(args, light, material)
        return
      }
      catch (error) {
        const failure = error instanceof Error ? error : new Error('sheen-draw-failed')
        programs.set(light.gl, failure)
        report(failure)
      }
    }
    base.apply(this, args)
  }
}
