import type { Rect } from './geometry'
import type { BoardBox, ScreenHint, Shape } from './seat-hint'
import type { SeatKind } from './seat-hint-time'

import { boardBox, ghostBox, hintLineInWindow, motionStyle } from './seat-hint'
import { seatHintShapes, seatShapes } from './seat-hint-drawing'
import { SEAT_TIME_EVENT } from './seat-hint-events'
import { SeatChoice, seatKindAt } from './seat-hint-time'

const SVG = 'http://www.w3.org/2000/svg'

/**
 * How long the see-through board stays after a sure seat is gone. When she is let go, the line goes off just
 * before she sits, and the swing takes the place of the board without a gap.
 */
const GHOST_LINGER_MS = 150

/** The drawing is taken away after the fade, so nothing moves and nothing is painted while she does not sit. */
const CLEAR_AFTER_MS = 250


function element(shape: Shape, reducedMotion: boolean): SVGElement {
  const node = document.createElementNS(SVG, shape.tag)
  for (const [name, value] of Object.entries(shape.attrs))
    node.setAttribute(name, String(value))
  const motion = shape.motion && motionStyle(shape.motion, reducedMotion)
  if (motion) {
    node.classList.add(motion.className)
    for (const [name, value] of Object.entries(motion.properties))
      node.style.setProperty(name, value)
  }
  for (const child of shape.children ?? [])
    node.append(element(child, reducedMotion))
  return node
}

function drawing(width: number, height: number, shapes: readonly Shape[]): SVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  for (const shape of shapes)
    svg.append(element(shape, reducedMotion))
  return svg
}

export interface SeatHintViewOptions {
  /** The dashed line of a seat that is not sure yet. */
  line: HTMLElement
  /** The see-through hint of a sure seat. It gets an SVG drawing. */
  ghost: HTMLElement
  /** The drawn body in the window, for the size of the board. */
  figure: () => Rect | undefined
  /** The seat under her. It gets an SVG drawing. */
  board: HTMLElement
  /**
   * The frame in the stage window (see `stage-frame.ts`). The line and the seat are placed and cut as in a
   * window of that size, so the room at the sides of the window does not change them.
   */
  frame: () => Rect
}

/**
 * The line of the seat, its see-through hint, and the seat under her, on the page.
 *
 * The places come from `seat-hint.ts`. This class only sets them on two elements, and follows the window while a line
 * is shown: the line is kept in screen points, and the window moves with the pointer, so the line is placed again
 * in each frame. It has no unit test, because it needs a browser.
 */
export class SeatHintView {
  private hint: ScreenHint | undefined
  private frame: number | undefined
  private boardOn = false
  private boardLeft = 0
  private turned = false
  private drawn = ''
  private ghostDrawn = ''
  private linger: ReturnType<typeof setTimeout> | undefined
  private clearing: ReturnType<typeof setTimeout> | undefined
  private readonly choice = new SeatChoice()
  private ghostKind: SeatKind = 'day'
  private forced: SeatKind | undefined

  constructor(private readonly options: SeatHintViewOptions) {
    window.addEventListener(SEAT_TIME_EVENT, (event) => {
      const { detail } = event as CustomEvent<unknown>
      this.forced = detail === 'day' || detail === 'night' ? detail : undefined
    })
  }

  private now(): SeatKind {
    return this.forced ?? seatKindAt(new Date())
  }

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

  /** While she is calm, nothing on the seat moves. */
  setCalm(calm: boolean): void {
    this.options.board.classList.toggle('calm', calm)
  }

  /** Turns the seat by the angle that she is turned by, about the point that it hangs from. */
  tilt(radians: number, hang: { x: number, y: number } | undefined): void {
    const { style } = this.options.board
    if (radians === 0 || !hang) {
      if (this.turned)
        style.rotate = style.transformOrigin = ''
      this.turned = false
      return
    }
    this.turned = true
    style.transformOrigin = `${hang.x - this.boardLeft}px ${hang.y}px`
    // `rotate` stays apart from the `transform` of the drop.
    style.rotate = `${radians}rad`
  }

  /** Brings the seat to the seat line under her, or takes it away. */
  setBoard(on: boolean, figure: Rect | undefined, seatY: number | undefined): void {
    const { board } = this.options
    if (!on || !figure || seatY === undefined) {
      if (this.boardOn)
        this.clearing = setTimeout(() => this.clearBoard(), CLEAR_AFTER_MS)
      this.boardOn = false
      this.choice.leave()
      board.classList.remove('shown', 'taken')
      return
    }
    clearTimeout(this.clearing)
    const box = boardBox(this.options.frame(), this.inFrame(figure), seatY)
    // The seat that takes the place of the hint is the one that the hint showed.
    const kind = this.choice.sit(new Date(), this.hint?.state === 'sure' ? this.ghostKind : this.forced)
    board.classList.toggle('night', kind === 'night')
    this.draw(box, kind)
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

  /** A rectangle of the window, from the left side of the frame. */
  private inFrame(rect: Rect): Rect {
    return { ...rect, x: rect.x - this.options.frame().x }
  }

  private draw(box: BoardBox, kind: SeatKind): void {
    const size = this.options.frame()
    this.boardLeft = box.left + size.x
    const key = JSON.stringify([box, size, kind])
    if (key === this.drawn)
      return
    this.drawn = key
    const { board } = this.options
    board.style.left = `${this.boardLeft}px`
    board.style.width = `${box.width}px`
    board.style.height = `${box.top + box.height}px`
    board.replaceChildren(drawing(box.width, box.top + box.height, seatShapes(kind, box, size, 'seat-board')))
  }

  private clearBoard(): void {
    this.drawn = ''
    this.options.board.replaceChildren()
  }

  private place(): void {
    const hint = this.hint
    if (!hint)
      return
    const origin = { x: window.screenX + this.options.frame().x, y: window.screenY }
    if (hint.state === 'sure')
      this.placeGhost(hint, origin)
    else
      this.placeLine(hint, origin)
  }

  private placeLine(hint: ScreenHint, origin: { x: number, y: number }): void {
    const { line } = this.options
    const frame = this.options.frame()
    const placed = hintLineInWindow(hint, origin, frame)
    if (!placed) {
      line.style.visibility = 'hidden'
      return
    }
    line.style.visibility = ''
    line.style.left = `${placed.left + frame.x}px`
    line.style.top = `${placed.top}px`
    line.style.width = `${placed.width}px`
  }

  private placeGhost(hint: ScreenHint, origin: { x: number, y: number }): void {
    const { ghost } = this.options
    const frame = this.options.frame()
    const drawn = this.options.figure()
    const figure = drawn && this.inFrame(drawn)
    const box = ghostBox(hint, origin, frame, figure)
    if (!box) {
      ghost.style.visibility = 'hidden'
      return
    }
    ghost.style.visibility = ''
    ghost.style.left = `${box.left + frame.x}px`
    ghost.style.top = `${box.top}px`
    this.ghostKind = this.now()
    ghost.classList.toggle('night', this.ghostKind === 'night')
    const key = JSON.stringify([box.width, box.height, frame, this.ghostKind])
    if (key !== this.ghostDrawn) {
      this.ghostDrawn = key
      // The moon is placed as it will be under her: by the box of the board in the window, not where the hint is now.
      const seated = { ...box, left: figure ? boardBox(frame, figure, 0).left : (frame.width - box.width) / 2 }
      ghost.replaceChildren(drawing(box.width, box.height, seatHintShapes(this.ghostKind, seated, frame, 'seat-ghost')))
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
