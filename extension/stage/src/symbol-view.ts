import type { Size } from './geometry'
import type { Streak } from './speed-lines'
import type { PlacedSymbol } from './symbols'

import { drawSymbol } from './symbol-art'

/**
 * The canvas of the comic marks, over the canvas of her body and under the bubble.
 *
 * It only draws while a mark is shown, and clears once when the last one goes. While it shows none it is not
 * displayed, so that it is no layer of its own to composite. The rules are in `symbols.ts` and the drawings in
 * `symbol-art.ts`.
 */
export class SymbolView {
  private dirty = false

  constructor(private readonly canvas: HTMLCanvasElement) {
    canvas.style.display = 'none'
  }

  draw(marks: readonly PlacedSymbol[], window: Size, resolution: number, streaks: readonly Streak[] = []): void {
    if (marks.length === 0 && streaks.length === 0 && !this.dirty)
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
    for (const { from, to, alpha, width: thick } of streaks) {
      context.save()
      context.globalAlpha = alpha
      context.lineCap = 'round'
      // A dark edge under a light line shows on every wallpaper.
      for (const [color, size] of [['#5b4a6e', thick * 1.8], ['#ffffff', thick]] as const) {
        context.strokeStyle = color
        context.lineWidth = size
        context.beginPath()
        context.moveTo(from.x, from.y)
        context.lineTo(to.x, to.y)
        context.stroke()
      }
      context.restore()
    }
    for (const mark of marks) {
      context.save()
      context.globalAlpha = mark.alpha
      context.translate(mark.x, mark.y)
      context.scale(mark.scale, mark.scale)
      drawSymbol(context, mark.name, mark.size, mark.ms)
      context.restore()
    }
    this.dirty = marks.length > 0 || streaks.length > 0
    this.canvas.style.display = this.dirty ? '' : 'none'
  }

  clear(window: Size, resolution: number): void {
    this.draw([], window, resolution)
  }
}
