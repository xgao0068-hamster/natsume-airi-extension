import type { Rect, Size } from './geometry'
import type { BoardBox, ScreenHint } from './seat-hint'

import { boardBox, hintLineInWindow, swingShapes } from './seat-hint'

const SVG = 'http://www.w3.org/2000/svg'

export interface SeatHintViewOptions {
  /** The dashed or solid line. */
  line: HTMLElement
  /** The swing under her. It gets an SVG drawing. */
  board: HTMLElement
  /** The size of the stage window. */
  windowSize: () => Size
}

/**
 * The line of the seat and the swing, on the page.
 *
 * The places come from `seat-hint.ts`. This class only sets them on two elements, and follows the window while a line
 * is shown: the line is kept in screen points, and the window moves with the pointer, so the line is placed again
 * in each frame. It has no unit test, because it needs a browser.
 */
export class SeatHintView {
  private hint: ScreenHint | undefined
  private frame: number | undefined
  private boardOn = false
  private drawn = ''

  constructor(private readonly options: SeatHintViewOptions) {}

  /** Shows the line, or hides it when `hint` is `undefined`. */
  setHint(hint: ScreenHint | undefined): void {
    this.hint = hint
    if (!hint) {
      this.stop()
      this.options.line.classList.remove('shown', 'sure')
      return
    }
    this.place()
    this.options.line.classList.add('shown')
    this.options.line.classList.toggle('sure', hint.state === 'sure')
    this.frame ??= requestAnimationFrame(this.tick)
  }

  /** Lets the swing down to the seat line under her, or takes it away. */
  setBoard(on: boolean, figure: Rect | undefined, seatY: number | undefined): void {
    const { board } = this.options
    if (!on || !figure || seatY === undefined) {
      this.boardOn = false
      board.classList.remove('shown')
      return
    }
    const box = boardBox(this.options.windowSize(), figure, seatY)
    this.draw(box)
    if (!this.boardOn) {
      this.boardOn = true
      // The class goes on after the first layout, so that the drop starts from above.
      void board.offsetWidth
      board.classList.add('shown')
    }
  }

  private draw(box: BoardBox): void {
    const key = JSON.stringify(box)
    if (key === this.drawn)
      return
    this.drawn = key
    const { board } = this.options
    board.style.left = `${box.left}px`
    board.style.width = `${box.width}px`
    board.style.height = `${box.top + box.height}px`
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('width', String(box.width))
    svg.setAttribute('height', String(box.top + box.height))
    for (const shape of swingShapes(box)) {
      const element = document.createElementNS(SVG, shape.tag)
      for (const [name, value] of Object.entries(shape.attrs))
        element.setAttribute(name, String(value))
      svg.append(element)
    }
    board.replaceChildren(svg)
  }

  private place(): void {
    const hint = this.hint
    const { line } = this.options
    if (!hint)
      return
    const placed = hintLineInWindow(hint, { x: window.screenX, y: window.screenY }, this.options.windowSize())
    if (!placed) {
      line.style.visibility = 'hidden'
      return
    }
    line.style.visibility = ''
    line.style.left = `${placed.left}px`
    line.style.top = `${placed.top}px`
    line.style.width = `${placed.width}px`
  }

  private readonly tick = (): void => {
    this.frame = undefined
    if (!this.hint)
      return
    this.place()
    this.frame = requestAnimationFrame(this.tick)
  }

  private stop(): void {
    if (this.frame !== undefined)
      cancelAnimationFrame(this.frame)
    this.frame = undefined
  }
}
