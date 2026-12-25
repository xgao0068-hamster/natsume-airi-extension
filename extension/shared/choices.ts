/**
 * The card of choices under her bubble (the card of `choice.lua`). The words of the buttons come from the one
 * who speaks the line. A pick goes back as the id only, so no word of a button is ever logged.
 */
import { array, check, integer, maxLength, maxValue, minLength, minValue, number, pipe, regex, strictObject, string } from 'valibot'

export const MAX_CHOICES = 4
export const MAX_CARD_MS = 3_600_000

export const choiceId = pipe(string(), regex(/^[a-z0-9_-]{1,32}$/))
export const choiceListSchema = pipe(
  array(strictObject({ id: choiceId, label: pipe(string(), minLength(1), maxLength(40)) })),
  minLength(1),
  maxLength(MAX_CHOICES),
  check(items => new Set(items.map(item => item.id)).size === items.length),
)
export const cardTtl = pipe(number(), integer(), minValue(500), maxValue(MAX_CARD_MS))
export const cardTicket = pipe(number(), integer(), minValue(1), maxValue(Number.MAX_SAFE_INTEGER))

export interface Choice { id: string, label: string }
export interface CardOffer { items: Choice[], ttlMs: number }
