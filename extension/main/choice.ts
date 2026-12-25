/**
 * The one card of choices under her bubble, whoever asked for it: a watcher of this extension, or the sender
 * (`choice.lua`). It opens only when she may be seen and clicked, and goes when that ends, when its time is
 * over, or when a new card or a new line comes. The log has no word of a button.
 */
import type { StageInbound } from '../shared'
import type { CardOffer } from '../shared/choices'
import type { Clock, TimerHandle } from './ports'

/** While a card is up, the reasons to take it away are looked at this often. */
export const CARD_TICK_MS = 300

export type CardOwner
  /** A card of a watcher, by its ticket. */
  = | { kind: 'desk', ticket: number }
  /** A card of the sender, by its number. */
    | { kind: 'sender', id: number }

export interface ChoiceOptions {
  clock: Clock
  /** She may not be seen or clicked now. */
  blocked: () => boolean
  /** Shows and hides the card on the stage. */
  stage: (message: StageInbound) => void
  /** A choice of a card of a watcher was picked. */
  pickDesk: (ticket: number, id: string) => void
  /** What became of a card of the sender: the pick, or gone without one. */
  answer: (id: number, pick?: string) => void
}

interface Card {
  ticket: number
  owner: CardOwner
  ids: ReadonlySet<string>
  until: number
}

export class Choices {
  private card: Card | undefined
  private timer: TimerHandle | undefined
  private count = 0

  constructor(private readonly options: ChoiceOptions) {}

  get open(): boolean {
    return this.card !== undefined
  }

  /** Shows the card in place of the one that is up. `false`: she is not to be clicked now. */
  show(owner: CardOwner, offer: CardOffer): boolean {
    if (this.options.blocked())
      return false
    // The new card takes the place of the old one, so the stage keeps the bubble.
    this.close(true)
    const ticket = ++this.count
    this.card = { ticket, owner, ids: new Set(offer.items.map(item => item.id)), until: this.options.clock.now() + offer.ttlMs }
    this.options.stage({ v: 1, type: 'choices.show', ticket, items: offer.items, ttlMs: offer.ttlMs })
    this.schedule()
    return true
  }

  /** You clicked a button. A card is used one time. */
  picked(ticket: number, id: string): void {
    const card = this.card
    if (!card || card.ticket !== ticket || !card.ids.has(id) || this.options.blocked())
      return
    this.forget()
    this.options.stage({ v: 1, type: 'choices.hide' })
    if (card.owner.kind === 'desk')
      this.options.pickDesk(card.owner.ticket, id)
    else
      this.options.answer(card.owner.id, id)
  }

  /** Takes the card away. `keepBubble`: the bubble belongs to a newer line. */
  close(keepBubble = false): void {
    const card = this.card
    if (!card)
      return
    this.forget()
    this.options.stage({ v: 1, type: 'choices.hide', ...(keepBubble ? { keepBubble: true } : {}) })
    if (card.owner.kind === 'sender')
      this.options.answer(card.owner.id)
  }

  /** A line of the sender takes the card of a watcher away. The sender closes its own cards itself. */
  closeDesk(): void {
    if (this.card?.owner.kind === 'desk')
      this.close(true)
  }

  /** The sender closes its card. It knows, so it gets no answer. */
  closeSender(id: number): void {
    if (this.card?.owner.kind !== 'sender' || this.card.owner.id !== id)
      return
    this.forget()
    this.options.stage({ v: 1, type: 'choices.hide' })
  }

  stop(): void {
    this.forget()
  }

  private forget(): void {
    this.card = undefined
    if (this.timer !== undefined)
      this.options.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  /** It runs only while a card is up. */
  private schedule(): void {
    this.timer = this.options.clock.setTimeout(() => {
      if (!this.card)
        return
      if (this.options.blocked() || this.options.clock.now() >= this.card.until)
        this.close()
      else
        this.schedule()
    }, CARD_TICK_MS)
  }
}
