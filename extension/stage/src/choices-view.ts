/**
 * The card of choices under her bubble: the look of `choice.html`. The main layer decides when it is up. This
 * class puts it on the page; the place and the click are in `choice-layout.ts`.
 */
import type { Choice } from '../../shared/choices'
import type { CardLayoutInput } from './choice-layout'
import type { Rect } from './geometry'

import { buttonAt, CARD_MAX_WIDTH, placeCard } from './choice-layout'
import { rectsEqual } from './geometry'

export interface ChoicesViewOptions {
  element: HTMLElement
  context: () => Omit<CardLayoutInput, 'size'>
  onRectChange: () => void
}

export class ChoicesView {
  private rect: Rect | undefined
  private ticket: number | undefined
  private items: readonly Choice[] = []
  private maxWidth: number | undefined
  private placedIn: Rect | undefined

  constructor(private readonly options: ChoicesViewOptions) {}

  get currentRect(): Rect | undefined {
    return this.rect
  }

  contains(x: number, y: number): boolean {
    const rect = this.rect
    return rect !== undefined && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
  }

  show(ticket: number, items: readonly Choice[]): void {
    this.ticket = ticket
    this.items = items
    const { element } = this.options
    element.classList.remove('used')
    element.replaceChildren(...items.map((item) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = item.label
      return button
    }))
    this.layout()
  }

  hide(): void {
    this.ticket = undefined
    this.items = []
    this.rect = undefined
    this.options.element.classList.remove('shown')
    this.options.element.replaceChildren()
    this.options.onRectChange()
  }

  relayout(): void {
    if (this.ticket !== undefined)
      this.layout()
  }

  /** Called in each frame of the stage, because a window that moves gets no `resize`. */
  follow(): void {
    if (this.ticket === undefined)
      return
    const input = this.options.context()
    if (this.placedIn && !rectsEqual([input.visible], [this.placedIn]))
      this.layout(input)
  }

  /** A click on the card. A card is used one time. */
  press(x: number, y: number): { ticket: number, id: string } | undefined {
    const { element } = this.options
    if (this.ticket === undefined || element.classList.contains('used'))
      return undefined
    const buttons = [...element.children] as HTMLElement[]
    const index = buttonAt(buttons.map((button) => {
      const box = button.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height }
    }), x, y)
    const item = index === undefined ? undefined : this.items[index]
    if (index === undefined || !item)
      return undefined
    buttons[index]!.classList.add('on')
    element.classList.add('used')
    return { ticket: this.ticket, id: item.id }
  }

  private layout(input = this.options.context()): void {
    const { element } = this.options
    this.placedIn = input.visible
    const maxWidth = Math.min(CARD_MAX_WIDTH, Math.floor(input.visible.width))
    if (maxWidth !== this.maxWidth) {
      element.style.maxWidth = `${maxWidth}px`
      this.maxWidth = maxWidth
    }
    const box = element.getBoundingClientRect()
    const rect = placeCard({ ...input, size: { width: Math.ceil(box.width), height: Math.ceil(box.height) } })
    element.style.left = `${rect.x}px`
    element.style.top = `${rect.y}px`
    element.classList.add('shown')
    this.rect = rect
    this.options.onRectChange()
  }
}
