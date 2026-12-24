import type { Rect, Size } from './geometry'
import type { BoardBox, ScreenHint, Shape } from './seat-hint'

import { boardBox, ghostBox, hintLineInWindow, plankShapes, swingShapes } from './seat-hint'

const SVG = 'http://www.w3.org/2000/svg'

/**
 * How long the see-through board stays after a sure seat is gone. When she is let go, the line goes off just
 * before she sits, and the swing takes the place of the board without a gap.
 */
const GHOST_LINGER_MS = 150

function drawing(width: number, height: number, shapes: readonly Shape[]): SVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  for (const shape of shapes) {
    const element = document.createElementNS(SVG, shape.tag)
    for (const [name, value] of Object.entries(shape.attrs))
      element.setAttribute(name, String(value))
    svg.append(element)
  }
  return svg
}

export interface SeatHintViewOptions {
  /** The dashed line of a seat that is not sure yet. */
  line: HTMLElement
  /** The see-through board of a sure seat. It gets an SVG drawing. */
  ghost: HTMLElement
  /** The drawn body in the window, for the size of the board. */
  figure: () => Rect | undefined
  /** The swing under her. It gets an SVG drawing. */
  board: HTMLElement
  /** The size of the stage window. */
  windowSize: () => Size
}

/**
 * The line of the seat, its see-through board, and the swing, on the page.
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
  private ghostDrawn = ''
  private linger: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: SeatHintViewOptions) {}

  /**
   * Shows the line or the board, or hides both when `hint` is `undefined`. A sure board stays for a moment, so
   * that the swing can take its place.
   */
  setHint(hint: ScreenHint | undefined): void {
    if (!hint) {
      if (this.hint?.state !== 'sure')
        this.clearHint()
      else
        this.linger ??= setTimeout(() => this.clearHint(), GHOST_LINGER_MS)
      return
    }
    this.stopLinger()
    this.hint = hint
    const sure = hint.state === 'sure'
    this.place()
    this.options.line.classList.toggle('shown', !sure)
    this.options.ghost.classList.remove('taken')
    this.options.ghost.classList.toggle('shown', sure)
    this.frame ??= requestAnimationFrame(this.tick)
  }

  /** Hides the line and the board now. */
  clearHint(): void {
    this.stopLinger()
    this.hint = undefined
    this.stop()
    this.options.line.classList.remove('shown')
    this.options.ghost.classList.remove('shown')
  }

  /** Lets the swing down to the seat line under her, or takes it away. */
  setBoard(on: boolean, figure: Rect | undefined, seatY: number | undefined): void {
    const { board } = this.options
    if (!on || !figure || seatY === undefined) {
      this.boardOn = false
      board.classList.remove('shown', 'taken')
      return
    }
    const box = boardBox(this.options.windowSize(), figure, seatY)
    this.draw(box)
    if (!this.boardOn) {
      this.boardOn = true
      // The see-through board is at the place of the swing already: the swing takes over and does not drop.
      if (this.hint?.state === 'sure') {
        this.options.ghost.classList.add('taken')
        this.clearHint()
        board.classList.add('taken')
      }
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
    board.replaceChildren(drawing(box.width, box.top + box.height, swingShapes(box)))
  }

  private place(): void {
    const hint = this.hint
    if (!hint)
      return
    const origin = { x: window.screenX, y: window.screenY }
    if (hint.state === 'sure')
      this.placeGhost(hint, origin)
    else
      this.placeLine(hint, origin)
  }

  private placeLine(hint: ScreenHint, origin: { x: number, y: number }): void {
    const { line } = this.options
    const placed = hintLineInWindow(hint, origin, this.options.windowSize())
    if (!placed) {
      line.style.visibility = 'hidden'
      return
    }
    line.style.visibility = ''
    line.style.left = `${placed.left}px`
    line.style.top = `${placed.top}px`
    line.style.width = `${placed.width}px`
  }

  private placeGhost(hint: ScreenHint, origin: { x: number, y: number }): void {
    const { ghost } = this.options
    const box = ghostBox(hint, origin, this.options.windowSize(), this.options.figure())
    if (!box) {
      ghost.style.visibility = 'hidden'
      return
    }
    ghost.style.visibility = ''
    ghost.style.left = `${box.left}px`
    ghost.style.top = `${box.top}px`
    const size = `${box.width}x${box.height}`
    if (size !== this.ghostDrawn) {
      this.ghostDrawn = size
      ghost.replaceChildren(drawing(box.width, box.height, plankShapes(box.width, 0, box.height, false)))
    }
  }

  private readonly tick = (): void => {
    this.frame = undefined
    if (!this.hint)
      return
    this.place()
    this.frame = requestAnimationFrame(this.tick)
  }

  private stopLinger(): void {
    if (this.linger !== undefined)
      clearTimeout(this.linger)
    this.linger = undefined
  }

  private stop(): void {
    if (this.frame !== undefined)
      cancelAnimationFrame(this.frame)
    this.frame = undefined
  }
}
