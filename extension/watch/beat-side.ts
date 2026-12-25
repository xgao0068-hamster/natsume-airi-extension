/**
 * Which of two places half a beat apart is the beat. How loud the sound rises says where hits are, and in many
 * songs the loudest ones are between the beats: a strummed chord, a hat, a clap. So more is asked, of each
 * beat of the last while against the middle after it: where the kick and the notes of the bass begin, where the
 * notes of the bass change, where the top of the sound has its hits, and where one beat differs from the next
 * (a kick and a snare in turn differ, two middles seldom do). The answer is taken only when it is clear, and it
 * is checked all the time.
 *
 * In a swung or a broken rhythm neither of the two may be it. Then the other instruments are clearly at some
 * other place of the beat, and she does not move.
 */

/** The numbers of each piece, in the order of `beats.swift`: kick, body, middle, top, new note, change of notes. */
export const MARKS = 6
const [KICK, BODY, MIDDLE, TOP, NOTE, TURN] = [0, 1, 2, 3, 4, 5]
/** How many pieces after its beat each number is at its height. */
const LAG = [0, 0, 0, 0, 1, 12]
/** Less than this on a beat is as good as nothing, so two quiet places are not told apart by their noise. */
const FLOOR = [0.01, 0.01, 0.01, 0.01, 0.05, 0.02]
/** Fewer beats than this say nothing. */
const MIN_BEATS = 4

/** The beat is clear from this much on. */
export const SURE = 0.35
/** Less than this for a while, and it is not known which is which. */
export const DOUBT = 0.12
export const DOUBT_MS = 4000
/** The places of a beat, besides its start and its middle, where the other instruments are looked for. */
const ELSEWHERE = [1 / 6, 1 / 4, 1 / 3, 2 / 3, 3 / 4, 5 / 6]
/** The other instruments are this clearly elsewhere: she stops. */
export const ASKEW = -0.4
/** And they have to be this much less so before she starts again. */
export const STRAIGHT = -0.2
/** The other place has to be the clearer one this long before she moves over. */
export const OVER_MS = 2000
/** How much of the newest answer goes into what is believed. */
const TAKE = 0.25

export interface Marked {
  /** One list for each number, a value for each piece. */
  marks: readonly (readonly number[])[]
  there: readonly boolean[]
  /** The time of the newest piece. */
  newest: number
  hop: number
}

/** For one number: how much more of it is at the first places, and how much more it differs there from one to the next. */
type Part = (mark: number) => { more: number, uneven: number }

/**
 * Sets the places `at + n * step` against those `offset` after them. Each share is from -1 to 1, above 0 when
 * the first places have more. `undefined`: too few were heard.
 */
function against(heard: Marked, at: number, step: number, offset: number): Part | undefined {
  const length = heard.there.length
  const index = (time: number): number => Math.round(length - 1 - (heard.newest - time) / heard.hop)
  const near = (mark: number, from: number): number => {
    const list = heard.marks[mark]!
    let most = 0
    for (let i = from + LAG[mark]! - 2; i <= from + LAG[mark]! + 2; i++)
      most = Math.max(most, list[i] ?? 0)
    return most
  }
  // Each place: the sum of each number on the even and on the odd ones.
  const sums = Array.from({ length: 2 * MARKS }, () => [0, 0])
  let count = 0
  const first = Math.ceil((heard.newest - (length - 1) * heard.hop - at) / step)
  for (let n = first; ; n++) {
    const places = [index(at + n * step), index(at + n * step + offset)]
    // A number that is late has to be in as well.
    if (places[1]! + LAG[TURN]! > length + 3)
      break
    if (places.some(place => place < 2 || !heard.there[Math.min(place, length - 1)]))
      continue
    count++
    places.forEach((place, which) => {
      for (let mark = 0; mark < MARKS; mark++)
        sums[which * MARKS + mark]![((n % 2) + 2) % 2]! += near(mark, place)
    })
  }
  if (count < MIN_BEATS)
    return undefined

  return (mark) => {
    const [even, odd] = sums[mark]! as [number, number]
    const [otherEven, otherOdd] = sums[MARKS + mark]! as [number, number]
    const all = even + odd + otherEven + otherOdd + count * FLOOR[mark]!
    return { more: (even + odd - otherEven - otherOdd) / all, uneven: (Math.abs(even - odd) - Math.abs(otherEven - otherOdd)) / all }
  }
}

/**
 * How much more speaks for the places `at + n * step` than for those `offset` after them: above 0 for the first
 * ones. `undefined`: too few were heard.
 */
export function compare(heard: Marked, at: number, step: number, offset: number): number | undefined {
  const part = against(heard, at, step, offset)
  return part && part(KICK).more + part(NOTE).more + 0.5 * part(TURN).more + 0.5 * part(TOP).more
    + part(KICK).uneven + part(BODY).uneven + part(MIDDLE).uneven
}

/**
 * How the other instruments at the start of a beat compare with the other places of it: the lowest of those
 * comparisons, far below 0 when they are clearly somewhere else.
 */
export function straightness(heard: Marked, at: number, beat: number): number | undefined {
  const all = ELSEWHERE.flatMap((share) => {
    const part = against(heard, at, beat, beat * share)
    return part ? [part(BODY).more + part(MIDDLE).more + part(TOP).more] : []
  })
  return all.length === 0 ? undefined : Math.min(...all)
}

/**
 * What is believed about two places, from one answer after the other. `choice` is 0 or 1 for the one that is
 * the beat, and `undefined` while that is not clear.
 */
export class Choice {
  choice: 0 | 1 | undefined
  private lean: number | undefined
  /** The place that was clearly the better one at the answer before, while none is chosen. */
  private likely: 0 | 1 | undefined
  private overSince: number | undefined
  private doubtSince: number | undefined
  private straight: number | undefined
  private askew = false

  /**
   * Whether the rhythm is too uneven to move to, from the `straightness` of the place that is chosen, or that
   * would be.
   */
  uneven(straight: number | undefined): boolean {
    if (straight !== undefined) {
      this.straight = this.straight === undefined ? straight : this.straight + (straight - this.straight) * TAKE
      this.askew = this.straight < (this.askew ? STRAIGHT : ASKEW)
    }
    return this.askew
  }

  /** The place that is chosen, or the one that would be. */
  get leaning(): 0 | 1 {
    return this.choice ?? ((this.lean ?? 0) < 0 ? 1 : 0)
  }

  /** `score`: above 0 for place 0, below 0 for place 1. `now` in milliseconds. */
  take(score: number | undefined, now: number): 0 | 1 | undefined {
    if (score === undefined)
      return this.choice
    this.lean = this.lean === undefined ? score : this.lean + (score - this.lean) * TAKE
    const side = this.lean > 0 ? 0 : 1
    const clear = Math.abs(this.lean) >= SURE
    if (this.choice === undefined) {
      // Two answers in a row, each clear by itself: one answer from a few beats can be clear and wrong.
      const now = clear && Math.abs(score) >= SURE && (score > 0 ? 0 : 1) === side
      if (now && this.likely === side)
        this.choice = side
      this.likely = now ? side : undefined
      return this.choice
    }
    this.overSince = clear && side !== this.choice ? this.overSince ?? now : undefined
    this.doubtSince = Math.abs(this.lean) < DOUBT ? this.doubtSince ?? now : undefined
    if (this.overSince !== undefined && now - this.overSince >= OVER_MS) {
      this.choice = side
      this.overSince = undefined
    }
    else if (this.doubtSince !== undefined && now - this.doubtSince >= DOUBT_MS) {
      this.choice = undefined
      this.doubtSince = undefined
    }
    return this.choice
  }
}
