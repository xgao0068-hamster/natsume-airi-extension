import type { Rect, Size } from './geometry'
import type { ScreenHint } from './seat-hint'

import { boardBox, hintLineInWindow } from './seat-hint'

export interface SeatHintViewOptions {
  /** The dashed or solid line. */
  line: HTMLElement
  /** The board under her. */
  board: HTMLElement
  /** The size of the stage window. */
  windowSize: () => Size
}

/**
 * The line of the seat and the board, on the page.
 *
 * The places come from `seat-hint.ts`. This class only sets them on two elements, and follows the window while a line
 * is shown: the line is kept in screen points, and the window moves with the pointer, so the line is placed again
 * in each frame. It has no unit test, because it needs a browser.
 */
export class SeatHintView {
  private hint: ScreenHint | undefined
  private frame: number | undefined
  private boardOn = false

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

  /** Opens the board under her at the seat line, or closes it. */
  setBoard(on: boolean, figure: Rect | undefined, seatY: number | undefined): void {
    const { board } = this.options
    if (!on || !figure || seatY === undefined) {
      this.boardOn = false
      board.classList.remove('shown')
      return
    }
    const box = boardBox(this.options.windowSize(), figure, seatY)
    board.style.left = `${box.left}px`
    board.style.top = `${box.top}px`
    board.style.width = `${box.width}px`
    board.style.height = `${box.height}px`
    if (!this.boardOn) {
      this.boardOn = true
      // The class goes on after the first layout, so that the board opens from where it stands.
      void board.offsetWidth
      board.classList.add('shown')
    }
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
