import type { BubbleLayoutInput } from './bubble-layout'
import type { Rect, Size } from './geometry'

import { placeBubble } from './bubble-layout'
import { bubbleHoldMs, scrollOffsetAt } from './bubble-text'

/** What the bubble needs to know about the window each time it is laid out. */
export type BubbleContext = () => Pick<BubbleLayoutInput, 'visible' | 'keepClear' | 'towardCenter'>

export interface BubbleViewOptions {
  /** The box of the bubble. It has the border and clips the text. */
  element: HTMLElement
  /** The block of the text, with the padding. A long text moves it up. */
  view: HTMLElement
  context: BubbleContext
  /** Called with the rectangle of the bubble while it is shown, and with `undefined` when it goes. */
  onRectChange: (rect: Rect | undefined) => void
}

/**
 * The bubble: the text of a reply, near her head.
 *
 * The place and the time come from the rules of `bubble-layout.ts` and `bubble-text.ts`. This class
 * only puts them on the page. It has no unit test, because it needs a browser to lay the text out.
 */
export class BubbleView {
  private rect: Rect | undefined
  private holdTimer: ReturnType<typeof setTimeout> | undefined
  private frame: number | undefined
  private shownAt = 0
  private holdMs = 0
  private scrolls = false

  constructor(private readonly options: BubbleViewOptions) {}

  /** The rectangle of the bubble in the window, or `undefined` while it is not shown. */
  get currentRect(): Rect | undefined {
    return this.rect
  }

  contains(x: number, y: number): boolean {
    const rect = this.rect
    return rect !== undefined && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
  }

  /** Shows a text. A text that is shown already is replaced. An empty text hides the bubble. */
  show(text: string, ttlMs?: number): void {
    if (text.length === 0) {
      this.hide()
      return
    }
    this.clearTimers()
    const { element, view } = this.options
    view.textContent = text
    view.style.transform = ''
    this.holdMs = ttlMs ?? bubbleHoldMs(text)
    this.layout()
    // The class goes on after the first layout, so that the bubble fades in from where it stands.
    element.classList.add('shown')
    this.shownAt = performance.now()
    this.holdTimer = setTimeout(() => this.hide(), this.holdMs)
    if (this.scrolls)
      this.frame = requestAnimationFrame(this.tickScroll)
  }

  hide(): void {
    this.clearTimers()
    this.options.element.classList.remove('shown')
    this.setRect(undefined)
  }

  /** Lays the bubble out again, for example after the window changed its size. */
  relayout(): void {
    if (this.rect)
      this.layout()
  }

  private clearTimers(): void {
    if (this.holdTimer !== undefined)
      clearTimeout(this.holdTimer)
    this.holdTimer = undefined
    if (this.frame !== undefined)
      cancelAnimationFrame(this.frame)
    this.frame = undefined
  }

  /** The size of the bubble when its text wraps at a width. It is laid out while it is hidden. */
  private measure(maxWidth: number): Size {
    const { element } = this.options
    element.style.maxWidth = `${maxWidth}px`
    element.style.width = 'max-content'
    element.style.height = 'auto'
    const box = element.getBoundingClientRect()
    return { width: Math.ceil(box.width), height: Math.ceil(box.height) }
  }

  private layout(): void {
    const { element, view, context } = this.options
    const placement = placeBubble({ ...context(), measure: width => this.measure(width) })
    const { rect } = placement
    element.style.maxWidth = 'none'
    element.style.width = `${rect.width}px`
    element.style.height = `${rect.height}px`
    element.style.left = `${rect.x}px`
    element.style.top = `${rect.y}px`
    this.scrolls = placement.scrolls && view.offsetHeight > element.clientHeight
    if (!this.scrolls)
      view.style.transform = ''
    this.setRect(rect)
  }

  private readonly tickScroll = (): void => {
    const { element, view } = this.options
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const offset = scrollOffsetAt(performance.now() - this.shownAt, this.holdMs, view.offsetHeight, element.clientHeight, reduced)
    view.style.transform = offset > 0 ? `translateY(${-offset}px)` : ''
    this.frame = requestAnimationFrame(this.tickScroll)
  }

  private setRect(rect: Rect | undefined): void {
    this.rect = rect
    this.options.onRectChange(rect)
  }
}
