/**
 * Draws the light on her hair and cloth (see `material-light.ts`). It wraps the draw of a mesh of the Cubism
 * renderer: right after a mesh with a material is drawn, the same points and triangles are drawn once more, and
 * the light is added to them. So what is drawn later covers the light as it covers the mesh, and nothing is
 * drawn to a picture first. For that, a mesh with light goes into no batch (see `mayBatch`).
 *
 * It needs WebGL and the renderer of the library, so it has no test. It is on the black-box list.
 */

import type { Material, SheenFrame } from './material-light'
import { MATERIAL_CODES, mayBatch, SHEEN_FRAGMENT_SHADER, SHEEN_VERTEX_SHADER } from './material-light'

/** The part of the Cubism renderer of `pixi-live2d-display`, as patched, that is used here. */
export interface SheenRenderer {
  gl: WebGLRenderingContext
  drawMesh: (...args: any[]) => void
  /** Whether two drawables go into one batch. */
  canShareBuffers: (model: unknown, clips: unknown, a: number, b: number) => boolean
  _bufferData: { vertex: WebGLBuffer | null, uv: WebGLBuffer | null, index: WebGLBuffer | null }
  getClippingContextBufferForMask: () => unknown
  getClippingContextBufferForDraw: () => unknown
  getModelColor: () => { R: number, G: number, B: number, A: number }
  getMvpMatrix: () => { getArray: () => Float32Array }
}

export interface SheenSource {
  materials: ReadonlyArray<Material | undefined>
  /** The light of the frame that is drawn now, or `undefined` when there is none. */
  frame: () => SheenFrame | undefined
  /** Called once when the light cannot be drawn. It stays off then. */
  onFault: (error: unknown) => void
}

const UNIFORMS = ['u_matrix', 'u_texture', 'u_kind', 'u_scale', 'u_head', 'u_turn', 'u_box', 'u_amount', 'u_back'] as const

interface Program {
  program: WebGLProgram
  at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
}

const programs = new WeakMap<WebGLRenderingContext, Program>()

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error('sheen-shader-uncompiled')
  return shader
}

function programOf(gl: WebGLRenderingContext): Program {
  const known = programs.get(gl)
  if (known)
    return known
  const program = gl.createProgram()!
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, SHEEN_VERTEX_SHADER))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, SHEEN_FRAGMENT_SHADER))
  gl.bindAttribLocation(program, 0, 'a_position')
  gl.bindAttribLocation(program, 1, 'a_texCoord')
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error('sheen-program-unlinked')
  const at = Object.fromEntries(UNIFORMS.map(name => [name, gl.getUniformLocation(program, name)])) as Program['at']
  const made = { program, at }
  programs.set(gl, made)
  return made
}

/** Adds the light to the draws of one model. */
export function attachSheen(renderer: SheenRenderer, source: SheenSource): void {
  // Without the batches of the patched library, the arguments of a mesh are not these.
  if (typeof renderer.canShareBuffers !== 'function') {
    source.onFault(new Error('sheen-renderer-unpatched'))
    return
  }
  const base = renderer.drawMesh
  let broken = false

  const light = (args: any[], frame: SheenFrame): void => {
    const [, indexCount, , , , , opacity, , , drawable] = args as number[]
    const material = source.materials[drawable!]
    if (!material || (material === 'bow' && !(frame.bowBox && frame.glint.amount > 0)) || (material === 'skirt' && !(frame.skirtBox && frame.skirt > 0)))
      return
    const { gl } = renderer
    const { program, at } = programOf(gl)
    const buffers = renderer._bufferData
    // The mesh that was just drawn left its points in these buffers, and its texture in the first unit.
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.vertex)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.uv)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index)
    // The color is added, and the cover of the window stays as it is.
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE)
    const color = renderer.getModelColor()
    const cover = color.A * opacity!
    gl.uniformMatrix4fv(at.u_matrix, false, renderer.getMvpMatrix().getArray())
    gl.uniform1i(at.u_texture, 0)
    gl.uniform3f(at.u_scale, color.R * cover, color.G * cover, color.B * cover)
    gl.uniform3f(at.u_head, frame.head.x, frame.head.y, 1 / frame.head.unit)
    gl.uniform4f(at.u_turn, frame.tilt[0], frame.tilt[1], frame.slide[0], frame.slide[1])
    gl.uniform4f(at.u_amount, frame.hair, frame.glint.amount, frame.glint.sweep, frame.skirt)
    gl.uniform3f(at.u_back, frame.back[0], frame.back[1], frame.back[2])
    const box = material === 'bow' ? frame.bowBox : material === 'skirt' ? frame.skirtBox : undefined
    gl.uniform1f(at.u_kind, MATERIAL_CODES[material])
    if (box)
      gl.uniform4f(at.u_box, box.x, box.y, 1 / box.halfW, 1 / box.halfH)
    gl.drawElements(gl.TRIANGLES, indexCount!, gl.UNSIGNED_SHORT, 0)
    gl.useProgram(null)
  }

  const shares = renderer.canShareBuffers
  renderer.canShareBuffers = function canShareBuffersWithSheen(this: SheenRenderer, model, clips, a, b): boolean {
    if (!broken && source.frame() && !mayBatch(source.materials, a, b))
      return false
    return shares.call(this, model, clips, a, b)
  }

  renderer.drawMesh = function drawMeshWithSheen(this: SheenRenderer, ...args: any[]): void {
    // A mask and a clipped mesh get no light. The renderer forgets both at the end of the mesh.
    const plain = this.getClippingContextBufferForMask() == null && this.getClippingContextBufferForDraw() == null
    base.apply(this, args)
    // The blend mode is the eighth of the arguments: 0 is the normal one.
    if (broken || !plain || args[7] !== 0)
      return
    const frame = source.frame()
    if (!frame)
      return
    try {
      light(args, frame)
    }
    catch (error) {
      broken = true
      source.onFault(error)
    }
  }
}
