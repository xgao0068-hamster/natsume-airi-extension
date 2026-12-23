import type { Size } from './geometry'
import type { PlacedSymbol } from './symbols'

import { drawSymbol } from './symbol-art'

/**
 * The canvas of the comic marks, over the canvas of her body and under the bubble.
 *
 * It only draws while a mark is shown, and clears once when the last one goes. It has no unit test,
 * because it needs a canvas of a browser. The rules are in `symbols.ts` and the drawings in `symbol-art.ts`.
 */
export class SymbolView {
  private dirty = false

  constructor(private readonly canvas: HTMLCanvasElement) {}

  draw(marks: readonly PlacedSymbol[], window: Size, resolution: number): void {
    if (marks.length === 0 && !this.dirty)
      return
    const context = this.canvas.getContext('2d')
    if (!context)
      return
    const width = Math.round(window.width * resolution)
    const height = Math.round(window.height * resolution)
    // A new size also clears the canvas.
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    context.setTransform(resolution, 0, 0, resolution, 0, 0)
    context.clearRect(0, 0, window.width, window.height)
    for (const mark of marks) {
      context.save()
      context.globalAlpha = mark.alpha
      context.translate(mark.x, mark.y)
      context.scale(mark.scale, mark.scale)
      drawSymbol(context, mark.name, mark.size, mark.ms)
      context.restore()
    }
    this.dirty = marks.length > 0
  }

  clear(window: Size, resolution: number): void {
    this.draw([], window, resolution)
  }
}
