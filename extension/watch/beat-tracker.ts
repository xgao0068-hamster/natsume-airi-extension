/**
 * Follows the beat in the sound, by where `beats.swift` says that something begins in it. It does not guess
 * anew each time: how well the sound repeats
 * only proposes tempos, and a tempo is taken when the same beat was found several times in a row. From then on
 * the next beat is predicted, and the prediction is moved a little by what is heard. When the beat cannot be
 * heard it goes on for a few seconds at the last tempo, and then it stops. When the sound has a beat that is
 * not the predicted one (another song, another tempo), it stops at once. Where the hits are does not say
 * which of them are the beat, so that is asked apart (`beat-side.ts`), and nothing is told while it is not
 * clear. It runs no program, so a test can run it.
 */
import { Choice, compare, MARKS, straightness } from './beat-side'


/** What the tracker follows. `at` is the time of a strong beat, in milliseconds since 1970. */
export interface Tracked {
  at: number
  /** How far apart she moves: one beat, or two when they are close. */
  period: number
  accent: number
  size: number
}

/** The tempo is looked for in this much of the past. */
export const WINDOW_MS = 8000
/** Nothing is told of less than this. */
export const MIN_MS = 2500
export const ESTIMATE_EVERY_MS = 500
/** The same beat has to be found this often in a row before it is taken. */
export const AGREE = 3
/** A sound that repeats less clearly than `CLEAR_REPEAT` has to give the same beat this often. */
export const AGREE_UNCLEAR = 9
/** While the beat that is followed holds, the whole of the sound is searched only every this many times. */
const SEARCH_EVERY = 3
const CLEAR_REPEAT = 0.52
/** A beat that is not heard any more is carried on for this long. */
export const COAST_MS = 3500
/** A beat that was heard this recently is not one that is only carried on. */
export const FRESH_MS = 1000
/** Beats closer than this are too many to move to: she takes every second one. */
export const DOUBLE_BELOW_MS = 480

const MIN_PERIOD_MS = 320
const MAX_PERIOD_MS = 1000
/** The tempo that is most likely, about 115 beats in a minute. */
const USUAL_PERIOD_MS = 520
/** A rise of the loudness that is less than this is no hit, however regular it is. */
const HIT_RISE = 0.12
/** How clear the repeat has to be, from 0 to 1. */
const MIN_REPEAT = 0.3
/** How much higher the rise is on the beats than it is on the whole. */
const MIN_CONTRAST = 3
/** The share of the last beats that have a hit. */
const MIN_HITS = 0.66
/** How much the loudness rises on the beats at least, once a hit is sharpened. */
const MIN_STRENGTH = 0.18
/** Two findings of the beat that are this close are the same one. */
const SAME_PERIOD = 0.045
const SAME_PHASE_MS = 55
/** When she moves over to the other place, she rests for this many of her moves first. */
const REST_MOVES = 1.5
/**
 * A shorter finding is the beat rather than a longer one when its places are this much as strong, and the sound
 * repeats this much as clearly after it. Half as long: what is between the places of the longer one are beats
 * too. Two thirds as long: the longer one is a dotted rhythm, a beat and a half, and every other one of its
 * places is off the beat.
 */
const SHORTER = [1 / 2, 2 / 3]
const SHORTER_SCORE = 0.8
const SHORTER_REPEAT = 0.85
/** The other one of two beats has to be this clearly the better one to be taken. */
const PAIR_OVER = 0.15
/** A break in the pieces that is longer than this is time that was not heard. */
const GAP_MS = 120
/**
 * A hit shows most in the piece after the one in which it begins, so it is placed this many pieces from the
 * start of the piece where it shows.
 */
const ONSET_LATE = -0.65

interface Grid {
  /** The time of one beat, in milliseconds since 1970. */
  at: number
  /** From one beat to the next. */
  beat: number
}

interface Found extends Grid {
  /** The mean rise on its beats. */
  score: number
  contrast: number
  hits: number
  repeat: number
}

const mean = (list: readonly number[]): number => list.length === 0 ? 0 : list.reduce((sum, value) => sum + value, 0) / list.length
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
/** `value` moved by whole `period`s to within half of one around 0. */
const offsetOf = (value: number, period: number): number => value - Math.round(value / period) * period

/** The rise of the loudness of the last while, and what can be asked of it. */
interface Heard {
  /** The numbers of `beats.swift` that say where something begins, sharpened the same way. */
  marks: number[][]
  /**
   * How much begins in each piece, in all bands together, with each hit sharpened and then spread over its
   * neighbors. It repeats much more clearly than the rise of the loudness, under chords that are held.
   */
  rise: number[]
  /** The same of the lowest band alone: the low drum, which keeps the beat. */
  low: number[]
  /** Whether the piece was heard. */
  there: boolean[]
  mean: number
  /** The time of the middle of the newest piece. */
  newest: number
  hop: number
}

function value(list: readonly number[], index: number): number {
  const from = Math.floor(index)
  const share = index - from
  return (list[from] ?? 0) * (1 - share) + (list[from + 1] ?? 0) * share
}

/** The mean rise on the beats of a grid, the newer ones counting more. `half`: after this long, half as much. */
function onBeats(heard: Heard, list: readonly number[], grid: Grid, half: number, step = 1): number {
  const period = grid.beat * step
  const at = grid.at + Math.floor((heard.newest - grid.at) / period) * period
  const older = 0.5 ** (period / half)
  const apart = period / heard.hop
  let weight = 0.5 ** ((heard.newest - at) / half)
  let sum = 0
  let weights = 0
  for (let index = list.length - 1 - (heard.newest - at) / heard.hop; index >= 0; index -= apart, weight *= older) {
    if (!heard.there[Math.round(index)])
      continue
    sum += weight * value(list, index)
    weights += weight
  }
  return weights === 0 ? 0 : sum / weights
}

/** The share of the beats of the last `ms` that have a hit near them. `undefined`: too few were heard. */
function hitsOf(heard: Heard, raw: readonly number[], grid: Grid, ms: number): number | undefined {
  let hits = 0
  let beats = 0
  let at = grid.at + Math.floor((heard.newest - grid.at) / grid.beat) * grid.beat
  for (; heard.newest - at < ms; at -= grid.beat) {
    const index = Math.round(raw.length - 1 - (heard.newest - at) / heard.hop)
    if (index < 0)
      break
    if (!heard.there[index])
      continue
    beats++
    if (Math.max(raw[index - 2] ?? 0, raw[index - 1] ?? 0, raw[index] ?? 0, raw[index + 1] ?? 0, raw[index + 2] ?? 0) >= HIT_RISE)
      hits++
  }
  return beats < 3 ? undefined : hits / beats
}

/** The best time of a beat and the best time from beat to beat, near the ones given. */
function fit(heard: Heard, near: Grid, spread: number, steps: number, reach: number, half: number): Grid & { score: number } {
  let best = { ...near, score: -1 }
  const look = (at: number, beat: number): void => {
    const score = onBeats(heard, heard.rise, { at, beat }, half)
    if (score > best.score)
      best = { at, beat, score }
  }
  // Coarse first, in steps that no hit falls between, and then fine around the best.
  for (let p = -steps; p <= steps; p++) {
    for (let offset = -reach; offset < reach; offset += 14)
      look(near.at + offset, near.beat * (1 + spread * p / steps))
  }
  const { at, beat } = best
  for (let p = -1; p <= 1; p++) {
    for (let offset = -10; offset <= 10; offset += 4)
      look(at + offset, beat * (1 + spread * p / steps / 2))
  }
  return best
}

/** How well the sound repeats after `lag` pieces, from -1 to 1. `undefined`: too little was heard. */
function repeats(heard: Heard): (lag: number) => number | undefined {
  const n = heard.rise.length
  const x = heard.rise.map((item, i) => heard.there[i] ? item - heard.mean : 0)
  const power = x.reduce((sum, item) => sum + item * item, 0) / Math.max(1, heard.there.filter(Boolean).length)
  const known: Array<number | undefined> = []
  return (lag) => {
    if (lag < 1 || lag > n - 16 || power <= 1e-9)
      return undefined
    if (known[lag] === undefined) {
      let sum = 0
      let count = 0
      for (let i = lag; i < n; i++) {
        if (!heard.there[i] || !heard.there[i - lag])
          continue
        sum += x[i]! * x[i - lag]!
        count++
      }
      known[lag] = count < 16 ? 0 : sum / count / power
    }
    return known[lag]
  }
}

/** The repeat near `lag`, which is between two pieces. */
function repeatNear(repeat: (lag: number) => number | undefined, lag: number): number | undefined {
  const at = [-1, 0, 1].flatMap(step => repeat(Math.round(lag) + step) ?? [])
  return at.length === 0 ? undefined : Math.max(...at)
}

/**
 * A beat repeats after one, after two, and after three of them. Uneven syllables of a voice may repeat by
 * chance after one of these, and seldom after all.
 */
function steadiness(repeat: (lag: number) => number | undefined, beat: number): number {
  return mean([1, 2, 3].flatMap(count => repeatNear(repeat, count * beat) ?? []).map(item => Math.max(0, item)))
}

/** The tempos at which the sound repeats best, as the length of a beat in pieces, the best first. */
function tempos(heard: Heard, repeat: (lag: number) => number | undefined): number[] {
  const list: Array<{ beat: number, score: number }> = []
  const max = Math.ceil(MAX_PERIOD_MS / heard.hop)
  for (let lag = Math.floor(MIN_PERIOD_MS / heard.hop); lag <= max; lag++) {
    const own = repeat(lag) ?? 0
    const before = repeat(lag - 1) ?? 0
    const after = repeat(lag + 1) ?? 0
    if (own <= 0 || own < before || own < after)
      continue
    // The true repeat is between two pieces.
    const curve = before - 2 * own + after
    const exact = lag + (curve < 0 ? clamp(0.5 * (before - after) / curve, -0.5, 0.5) : 0)
    const usual = Math.exp(-0.5 * Math.log2(exact * heard.hop / USUAL_PERIOD_MS) ** 2)
    list.push({ beat: exact, score: (own + 0.6 * Math.max(0, repeatNear(repeat, 2 * exact) ?? own)) * usual })
  }
  return list.sort((a, b) => b.score - a.score).slice(0, 4).map(item => item.beat)
}

/** The beats that the sound may have, the most likely first. */
function search(heard: Heard, raw: readonly number[]): Found[] {
  const found: Array<Found & { rank: number }> = []
  const repeat = repeats(heard)
  for (const lag of tempos(heard, repeat)) {
    const grid = fit(heard, { at: heard.newest, beat: lag * heard.hop }, 0.024, 2, lag * heard.hop / 2, 4000)
    const steady = steadiness(repeat, grid.beat / heard.hop)
    const usual = Math.exp(-0.5 * (Math.log2(grid.beat / USUAL_PERIOD_MS) / 1.2) ** 2)
    found.push({
      at: grid.at,
      beat: grid.beat,
      score: grid.score,
      contrast: heard.mean > 0 ? grid.score / heard.mean : 0,
      hits: hitsOf(heard, raw, grid, 5000) ?? 0,
      repeat: steady,
      rank: (grid.score + onBeats(heard, heard.low, grid, 4000)) * (0.3 + steady) * usual,
    })
  }
  return found.sort((a, b) => b.rank - a.rank)
}

const good = (found: Found): boolean => found.score >= MIN_STRENGTH && found.repeat >= MIN_REPEAT && found.contrast >= MIN_CONTRAST && found.hits >= MIN_HITS

/** How many hits of the last `ms` that are nearly as strong as the ones on the beat came between the beats. */
function between(heard: Heard, grid: Grid, strength: number, ms: number): number {
  let count = 0
  const n = heard.rise.length
  for (let i = Math.max(1, n - Math.round(ms / heard.hop)); i < n - 1; i++) {
    const item = heard.rise[i]!
    if (item < 0.7 * strength || item < heard.rise[i - 1]! || item < heard.rise[i + 1]!)
      continue
    const at = heard.newest - (n - 1 - i) * heard.hop
    // Half a beat is where the small drum of many songs is, so it does not speak against the beat.
    if (Math.abs(offsetOf(at - grid.at, grid.beat / 2)) > 75)
      count++
  }
  return count
}

/** How much of the drum and the bass, and of all, is on the beats of a grid. */
const weigh = (heard: Heard, grid: Grid, step = 1): number => onBeats(heard, heard.low, grid, 4000, step) + onBeats(heard, heard.rise, grid, 4000, step)

/** How far apart she moves to beats this far apart. */
const every = (beat: number): number => beat < DOUBLE_BELOW_MS ? 2 : 1

/** Whether two findings put her moves at the same times. */
function same(a: Grid, b: Grid): boolean {
  const moveA = a.beat * every(a.beat)
  const moveB = b.beat * every(b.beat)
  // Close to the border of the two, one finding may take every beat of a pair that the other one takes.
  if (Math.abs(moveA - moveB) / moveA >= SAME_PERIOD)
    return false
  return Math.abs(offsetOf(a.at - b.at, Math.min(a.beat, b.beat) / 2)) < SAME_PHASE_MS
}

export class BeatTracker {
  private rise: number[] = []
  private marks: number[][] = Array.from({ length: MARKS }, () => [])
  /** Whether the beat is where the hits are (0), or half a beat after them (1). */
  private side = new Choice()
  /** The place that was told last, and until when she rests after a change of it. */
  private told: 0 | 1 | undefined
  private restUntil = 0
  /** How much speaks for the other one of two beats, when she moves on every second one. */
  private pairLean = 0
  private there: boolean[] = []
  private recent: number[] = []
  /** The loudness of the last half minute or so. */
  private usual: number | undefined
  private hop = 0
  /** The time of the start of the newest piece. */
  private newest: number | undefined
  private sinceEstimate = 0
  private heardMs = 0
  private pending: (Found & { count: number }) | undefined
  private locked: (Grid & { every: number, strong: number, goodAt: number, wrong: number, strength: number, since: number }) | undefined

  /** Whether the beat that is told was heard just now, and is not only carried on. */
  get fresh(): boolean {
    return this.locked !== undefined && this.newest !== undefined && this.newest - this.locked.goodAt < FRESH_MS
  }

  reset(): void {
    this.rise = []
    this.marks = Array.from({ length: MARKS }, () => [])
    this.restart()
    this.there = []
    this.recent = []
    this.usual = this.newest = undefined
    this.sinceEstimate = this.heardMs = 0
    this.pending = this.locked = undefined
  }

  /** `'none'`: enough was heard and it has no clear beat. `undefined`: there is nothing new to say. */
  push(t: number, hop: number, full: readonly number[], marks: readonly (readonly number[])[]): Tracked | 'none' | undefined {
    this.hop = hop
    this.clock(t)
    for (let i = 0; i < full.length; i++) {
      this.usual = this.usual === undefined ? full[i]! : this.usual + (full[i]! - this.usual) * (hop / 30_000)
      this.marks.forEach((list, k) => list.push(marks[i]?.[k] ?? 0))
      // Where something begins in the four bands: kick, body, middle, top.
      this.rise.push(this.marks.slice(0, 4).reduce((sum, list) => sum + list.at(-1)!, 0))
      this.there.push(true)
      this.recent.push(full[i]!)
    }
    this.newest = this.newest! + full.length * hop
    this.trim()
    this.recent.splice(0, Math.max(0, this.recent.length - Math.round(2000 / hop)))
    this.sinceEstimate += full.length * hop
    this.heardMs += full.length * hop
    if (this.sinceEstimate < ESTIMATE_EVERY_MS || this.heardMs < MIN_MS)
      return undefined
    this.sinceEstimate = 0
    return this.estimate()
  }

  /**
   * The time of the pieces is counted by their number, and the times of the lines only hold it in place: a line
   * that is marked late moves it little, and a break (her own speech) is time that was not heard.
   */
  private clock(t: number): void {
    const next = this.newest === undefined ? undefined : this.newest + this.hop
    if (next === undefined || t < next - 2000) {
      this.newest = t - this.hop
      return
    }
    const off = t - next
    if (off < GAP_MS) {
      this.newest! += off * (off < 0 ? 0.3 : 0.05)
      return
    }
    const missed = Math.min(Math.round(off / this.hop), Math.round(WINDOW_MS / this.hop))
    for (let i = 0; i < missed; i++) {
      this.rise.push(0)
      this.marks.forEach(list => list.push(0))
      this.there.push(false)
    }
    this.newest = t - this.hop
    if (this.locked)
      this.locked.goodAt += off
  }

  private trim(): void {
    const extra = this.rise.length - Math.round(WINDOW_MS / this.hop)
    if (extra <= 0)
      return
    this.rise.splice(0, extra)
    this.marks.forEach(list => list.splice(0, extra))
    this.there.splice(0, extra)
  }

  private heard(): Heard {
    /** What stands out of the pieces around it, spread a little over its neighbors. */
    const sharpen = (list: readonly number[]): number[] => {
      const sums = [0]
      for (const item of list)
        sums.push(sums.at(-1)! + item)
      const out = list.map((item, i) => {
        const from = Math.max(0, i - 10)
        const to = Math.min(list.length, i + 11)
        return Math.max(0, item - (sums[to]! - sums[from]!) / (to - from))
      })
      return out.map((item, i) => 0.25 * (out[i - 1] ?? 0) + 0.5 * item + 0.25 * (out[i + 1] ?? 0))
    }
    const rise = sharpen(this.rise)
    // The change of the notes, the last one, is a measure of its own already.
    const marks = this.marks.map((list, k) => k < MARKS - 1 ? sharpen(list) : list)
    return {
      marks,
      rise,
      low: marks[0]!,
      there: this.there,
      mean: mean(rise.filter((_, i) => this.there[i])),
      newest: this.newest! + ONSET_LATE * this.hop,
      hop: this.hop,
    }
  }

  private estimate(): Tracked | 'none' {
    const heard = this.heard()
    let found: Found[] | undefined
    const searched = (): Found[] => found ??= search(heard, this.rise)
    if (this.locked && !this.follow(heard, searched))
      return 'none'
    if (!this.locked) {
      const first = searched().find(good)
      const best = first && this.shorter(first, searched())
      if (!best) {
        this.pending = undefined
        return 'none'
      }
      // The same beat, also when this time another one came out a little above it.
      const agrees = this.pending && [best, ...searched()].find(item => good(item) && same(item, this.pending!))
      // A longer piece of the beat that was found first does not stay when the beat itself shows.
      const longer = agrees && best.beat < agrees.beat * 0.9 && this.shorter(agrees, [best]) === best
      this.pending = longer ? { ...best, count: this.pending!.count } : agrees ? { ...agrees, count: this.pending!.count + 1 } : { ...best, count: 1 }
      if (this.pending.count < (this.pending.repeat >= CLEAR_REPEAT ? AGREE : AGREE_UNCLEAR))
        return 'none'
      this.lock(heard, this.pending)
      this.pending = undefined
    }
    return this.tell(heard)
  }

  /** The shorter beat of the sound, when `found` is a longer piece of it. */
  private shorter(found: Found, all: readonly Found[]): Found {
    return all.find(item => good(item)
      && SHORTER.some(share => Math.abs(item.beat / (found.beat * share) - 1) < SAME_PERIOD)
      && item.score >= SHORTER_SCORE * found.score
      && item.repeat >= SHORTER_REPEAT * found.repeat) ?? found
  }

  /** Nothing is known about the sides of a new beat. */
  private restart(): void {
    this.side = new Choice()
    this.told = undefined
    this.restUntil = 0
    this.pairLean = 0
  }

  private lock(heard: Heard, found: Grid): void {
    const count = every(found.beat)
    const weight = (at: number, step: number): number => weigh(heard, { at, beat: found.beat }, step)
    // Of two beats that she may move on, the stronger one.
    const at = count === 2 && weight(found.at + found.beat, 2) > weight(found.at, 2) ? found.at + found.beat : found.at
    const move = found.beat * count
    const strong = weight(at + move, count * 2) > weight(at, count * 2) ? at + move : at
    this.restart()
    this.locked = { at, beat: found.beat, every: count, strong: offsetOf(strong - at, move * 2) === 0 ? 0 : 1, goodAt: heard.newest, wrong: 0, since: 0, strength: onBeats(heard, heard.rise, { at, beat: found.beat }, 4000) }
  }

  /** Moves the predicted beat by what is heard. `false`: the beat is over. */
  private follow(heard: Heard, searched: () => Found[]): boolean {
    const grid = this.locked!
    // The beat that was predicted, brought up to now.
    const move = grid.beat * grid.every
    const passed = Math.floor((heard.newest - grid.at) / (move * 2))
    grid.at += passed * move * 2

    const hits = hitsOf(heard, this.rise, grid, 3000)
    const contrast = heard.mean > 0 ? onBeats(heard, heard.rise, grid, 2000) / heard.mean : 0
    const holds = (hits ?? 0) >= 0.6 && contrast >= MIN_CONTRAST * 0.8
    if (holds) {
      const near = fit(heard, grid, 0.012, 2, 60, 2500)
      // She moves on the whole beat of her move, and a finding is one of its beats.
      grid.at += offsetOf(near.at - grid.at, grid.beat) * 0.35
      grid.beat += (near.beat - grid.beat) * 0.3
      grid.goodAt = heard.newest
      grid.strength += (near.score - grid.strength) * 0.2
    }

    const recent = hitsOf(heard, this.rise, grid, 2000)
    // While it holds well, the rest is not searched each time.
    grid.since += 1
    const look = !holds || (recent ?? 1) < 0.6 || grid.since >= SEARCH_EVERY
    if (look)
      grid.since = 0
    // A beat that is clear in the sound and is not the one predicted: another song, or another tempo.
    const found = look ? searched() : []
    const best = found.find(good)
    const other = best && !found.some(item => good(item) && this.fits(item))
    // Or the drum is heard still, but not where it was predicted: it is faster or slower now.
    const elsewhere = (recent ?? 1) < 0.6 && between(heard, grid, grid.strength, 2500) >= 2
    if (elsewhere || (other && (!holds || (recent ?? 1) < 0.6)))
      grid.wrong += 1
    else if (look)
      grid.wrong = Math.max(0, grid.wrong - 1)

    if (grid.wrong >= 3 || heard.newest - grid.goodAt > COAST_MS) {
      this.locked = undefined
      const next = searched().find(good)
      this.pending = next ? { ...next, count: 1 } : undefined
      return false
    }
    return true
  }

  /** Whether her moves at this finding would be at the times of the beat that is predicted. */
  private fits(found: Grid): boolean {
    const grid = this.locked!
    const move = grid.beat * grid.every
    const theirs = found.beat * every(found.beat)
    // Also a finding of every second of her moves, or of twice as many, puts them at the same times.
    const near = [0.5, 1, 2].some(ratio => Math.abs(theirs - move * ratio) / (move * ratio) < SAME_PERIOD)
    // Also one half a beat off: which of the two is the beat is not asked here.
    return near && Math.abs(offsetOf(found.at - grid.at, grid.beat / 2)) < SAME_PHASE_MS * 1.3
  }

  /** `'none'`: it is not clear which hits are the beat, or she rests before she moves over. */
  private tell(heard: Heard): Tracked | 'none' {
    const grid = this.locked!
    const half = grid.beat / 2
    const side = this.side.take(compare(heard, grid.at, grid.beat, half), heard.newest)
    const uneven = this.side.uneven(straightness(heard, grid.at + this.side.leaning * half, grid.beat))
    if (side === undefined || uneven)
      return 'none'
    const move = grid.beat * grid.every
    if (this.told !== undefined && side !== this.told)
      this.restUntil = heard.newest + move * REST_MOVES
    this.told = side
    // Of two beats, the one that she moves on is checked as well.
    if (grid.every === 2) {
      const pair = compare(heard, grid.at + side * half, move, grid.beat)
      this.pairLean += ((pair ?? 0) - this.pairLean) * 0.15
      if (this.pairLean < -PAIR_OVER) {
        grid.at += grid.beat
        this.pairLean = -this.pairLean
        this.restUntil = heard.newest + move * REST_MOVES
      }
    }
    if (heard.newest < this.restUntil)
      return 'none'
    const strong = grid.at + side * half + grid.strong * move
    const at = strong + Math.floor((heard.newest - strong) / (move * 2)) * move * 2
    const one = onBeats(heard, heard.rise, { at, beat: grid.beat }, 4000, grid.every * 2)
    const two = onBeats(heard, heard.rise, { at: at + move, beat: grid.beat }, 4000, grid.every * 2)
    return {
      at,
      period: move,
      accent: one + two > 0 ? clamp((one - two) / (one + two), 0, 0.35) : 0,
      size: this.usual && this.usual > 0 ? clamp(mean(this.recent) / this.usual, 0.7, 1.4) : 1,
    }
  }
}
