/**
 * Whether you are away from the machine. It reads only how many seconds the system has been idle, and whether
 * the screen is locked.
 */

export const AWAY_AFTER_MS = 5 * 60_000
/** A system that was idle for less than this has you back. */
export const BACK_UNDER_S = 3
/** The full wake scene plays at most this often in a day. */
export const WAKES_PER_DAY = 4
/** A greeting within this time after she woke is a part of the wake, and is not played again. */
export const GREET_MERGE_MS = 15_000

export interface IdleState {
  seconds: number
  locked: boolean
}

export class Away {
  away = false
  private seenAt: number | undefined
  private wokeAt: number | undefined
  private wakes = { day: '', count: 0 }

  /**
   * One look at the system. `wall` is the time of day in milliseconds: it goes on while the machine sleeps,
   * so a long gap between two looks is time away. It returns what changed.
   */
  tick(wall: number, idle: IdleState): 'gone' | 'back' | undefined {
    const slept = this.seenAt !== undefined && wall - this.seenAt >= AWAY_AFTER_MS
    this.seenAt = wall
    if (!this.away) {
      if (!slept && idle.seconds * 1000 < AWAY_AFTER_MS)
        return undefined
      this.away = true
      return 'gone'
    }
    if (idle.locked || idle.seconds >= BACK_UNDER_S)
      return undefined
    this.away = false
    return 'back'
  }

  /** The screen is unlocked. It returns whether you were away, so she wakes now. */
  unlocked(wall: number): boolean {
    const gone = this.away || (this.seenAt !== undefined && wall - this.seenAt >= AWAY_AFTER_MS)
    this.away = false
    this.seenAt = wall
    return gone
  }

  /** Your hand is on her: you are here, and no wake is due. */
  forget(): void {
    this.away = false
  }

  /** Counts a wake. It returns whether this one is a full one. */
  wake(wall: number): boolean {
    this.wokeAt = wall
    const day = new Date(wall).toDateString()
    if (this.wakes.day !== day)
      this.wakes = { day, count: 0 }
    this.wakes.count += 1
    return this.wakes.count <= WAKES_PER_DAY
  }

  /** The wake that was counted last did not play. */
  unwake(): void {
    this.wokeAt = undefined
    this.wakes.count = Math.max(0, this.wakes.count - 1)
  }

  /** A greeting now would be the second one: the wake has it, or is about to. */
  absorbsGreeting(wall: number): boolean {
    return this.away || (this.wokeAt !== undefined && wall - this.wokeAt < GREET_MERGE_MS)
  }
}
