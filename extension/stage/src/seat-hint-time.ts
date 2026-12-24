/** Which seat she gets: the flower swing by day, and the crescent moon for the rest of the time. */
export type SeatKind = 'day' | 'night'

/** The local hours of the day seat: from the first, and before the second. */
export const DAY_HOURS = Object.freeze({ from: 6, to: 18 })

export function seatKindAt(now: Date): SeatKind {
  const hour = now.getHours()
  return hour >= DAY_HOURS.from && hour < DAY_HOURS.to ? 'day' : 'night'
}

/**
 * The seat of the time that she sits now. It is chosen when she sits down and kept until she leaves, so it
 * never changes under her.
 */
export class SeatChoice {
  private kind: SeatKind | undefined

  /** `shown` is the kind of the see-through hint that the seat takes the place of. */
  sit(now: Date, shown?: SeatKind): SeatKind {
    this.kind ??= shown ?? seatKindAt(now)
    return this.kind
  }

  leave(): void {
    this.kind = undefined
  }
}
