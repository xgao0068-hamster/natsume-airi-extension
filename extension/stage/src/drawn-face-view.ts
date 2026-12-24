/**
 * The pictures of the drawn features, as one texture: they are drawn on a canvas at the pixels that the
 * screen shows them with, so they stay sharp. A picture that does not move is drawn once, and nothing is made
 * or drawn while she has her own face.
 *
 * It has no unit test, because it needs a canvas and WebGL of a browser. The drawings are in
 * `drawn-face-art.ts`, and their places in `drawn-face-layer.ts`.
 */

import type { FaceSheet, FaceSprite, SheetRect } from './drawn-face-layer'

import { packSprites } from './drawn-face-layer'

/** The sheet has this much more than the screen shows, so that a turned picture stays smooth. */
const SHARPNESS = 1.25
const MIN_SCALE = 0.1
const MAX_SCALE = 2

export class DrawnFaceView {
  private canvas: HTMLCanvasElement | undefined
  private gl: WebGLRenderingContext | undefined
  private texture: WebGLTexture | null = null
  private drawnKey = ''
  private rects: readonly SheetRect[] = []

  /** The texture with these pictures. `pixels` is the screen pixels for a pixel of the model canvas. */
  sheet(gl: WebGLRenderingContext, sprites: readonly FaceSprite[], pixels: number): FaceSheet | undefined {
    if (sprites.length === 0)
      return undefined
    const scale = Math.round(Math.max(MIN_SCALE, Math.min(MAX_SCALE, pixels * SHARPNESS)) * 100) / 100
    const key = `${scale} ${sprites.map(({ piece, ms, round }) => `${piece.part}.${piece.anchor}${piece.animated ? `@${Math.round(ms)}` : ''}~${Math.round((round ?? 0) * 40)}`).join(' ')}`
    if (key !== this.drawnKey || gl !== this.gl || !this.texture)
      this.redraw(gl, sprites, scale, key)
    return { texture: this.texture, rects: this.rects }
  }

  private redraw(gl: WebGLRenderingContext, sprites: readonly FaceSprite[], scale: number, key: string): void {
    this.canvas ??= document.createElement('canvas')
    const context = this.canvas.getContext('2d')
    if (!context)
      throw new Error('canvas-unavailable')
    const packed = packSprites(sprites, scale)
    // A new size also clears the canvas.
    this.canvas.width = packed.width
    this.canvas.height = packed.height
    sprites.forEach(({ piece, ms, round }, index) => {
      const place = packed.places[index]!
      context.save()
      context.translate(place.x, place.y)
      context.scale(scale, scale)
      context.translate(piece.half[0], piece.half[1])
      piece.draw(context, ms, round)
      context.restore()
    })

    if (gl !== this.gl) {
      this.gl = gl
      this.texture = null
    }
    const fresh = !this.texture
    this.texture ??= gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    if (fresh) {
      // No mipmap and no repeat, so any size of sheet works.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    this.drawnKey = key
    this.rects = packed.rects
  }
}
