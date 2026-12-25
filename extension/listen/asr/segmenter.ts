/**
 * Finds sentence after sentence in a recording that grows (`local_live.py`, `Ear`): loud frames in a row are
 * speech, and a pause ends a sentence. Levels are the root mean square of 30 ms frames.
 */
import { SAMPLE_RATE } from './wav'

export const FRAME = Math.floor(0.03 * SAMPLE_RATE)
/** Below this, even the quietest room, it is not speech. */
const MIN_LEVEL = 0.004
/** The loud frames of a sentence must be this long together. */
const MIN_SPEECH = 0.25
/** At least `STRONG_FRAMES` frames above this and ten times the noise: someone speaks. A key click has one. */
const STRONG = 0.02
const STRONG_FRAMES = 4
/** This far under the loudest frame of the sentence, it has stopped. */
const TAIL_DROP = 0.15
/** A piece is at most this long when the background is always loud, in seconds. */
export const MAX_SEGMENT = 4
/** A whole piece with a median above this has always sound. */
const LOUD_BACKGROUND = 0.01
const PAD = Math.floor(0.2 * SAMPLE_RATE)

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export type SegmentState = 'speaking' | 'ended' | undefined

export class Segmenter {
  private samples = new Float32Array(SAMPLE_RATE * 10)
  length = 0
  private readonly levels: number[] = []
  private readonly endFrames: number
  private readonly maxFrames: number
  /** The first and the last loud frame of the sentence. */
  private start: number | undefined
  private last: number | undefined
  /** The frames that are speech, and those that are clearly loud. */
  loud = 0
  strong = 0
  private peak = 0
  /** The frames before this one are done. */
  private doneTo = 0

  constructor(end: number, maxSegment = MAX_SEGMENT) {
    this.endFrames = Math.max(1, Math.floor(end / 0.03))
    this.maxFrames = Math.max(this.endFrames + 1, Math.floor(maxSegment / 0.03))
  }

  feed(data: Float32Array): void {
    if (this.length + data.length > this.samples.length) {
      const larger = new Float32Array(Math.max(this.samples.length * 2, this.length + data.length))
      larger.set(this.samples.subarray(0, this.length))
      this.samples = larger
    }
    this.samples.set(data, this.length)
    this.length += data.length
    while ((this.levels.length + 1) * FRAME <= this.length) {
      const at = this.levels.length * FRAME
      let sum = 0
      for (let index = at; index < at + FRAME; index++)
        sum += this.samples[index]! ** 2
      this.levels.push(Math.sqrt(sum / FRAME))
    }
  }

  /** The quietest tenth of the last 12 seconds. */
  private noise(): number {
    const levels = this.levels.slice(-400).sort((a, b) => a - b)
    return levels.length > 0 ? levels[Math.floor(levels.length / 10)]! : 0
  }

  /** Looks at the new frames. */
  step(): SegmentState {
    if (this.levels.length === 0)
      return undefined
    const threshold = Math.max(MIN_LEVEL, this.noise() * 3)
    const strong = Math.max(STRONG, threshold / 3 * 10)
    const from = Math.max(this.doneTo, this.last === undefined ? this.doneTo : this.last + 1)
    for (let index = from; index < this.levels.length; index++) {
      // Speech is loud for a while: 3 of the last 5 frames. A key or a click is not.
      const level = this.start === undefined ? threshold : Math.max(threshold, this.peak * TAIL_DROP)
      if (this.levels.slice(Math.max(0, index - 4), index + 1).filter(value => value > level).length < 3)
        continue
      this.start ??= index
      this.last = index
      this.loud++
      if (this.levels[index]! > strong)
        this.strong++
      this.peak = Math.max(this.peak, this.levels[index]!)
    }
    if (this.start === undefined) {
      const span = this.levels.slice(this.doneTo)
      // Always sound, and no speech can be told apart: the whole piece is one.
      if (span.length >= this.maxFrames && median(span) > LOUD_BACKGROUND) {
        this.start = this.doneTo
        this.last = this.levels.length - 1
        this.loud = span.length
        this.strong = span.filter(value => value > STRONG).length
        this.peak = Math.max(...span)
        return 'ended'
      }
      if (span.length === 0 || median(span.slice(-this.endFrames)) <= LOUD_BACKGROUND)
        this.doneTo = this.levels.length
      return undefined
    }
    if (this.levels.length - 1 - this.last! >= this.endFrames)
      return 'ended'
    // No pause, and the background itself is loud (music): the piece ends here.
    if (this.levels.length - this.start >= this.maxFrames && this.noise() > LOUD_BACKGROUND) {
      this.last = this.levels.length - 1
      return 'ended'
    }
    return 'speaking'
  }

  /** The sound of the sentence with a little around it, or nothing when it is too short. */
  take(toEnd = false): Float32Array | undefined {
    if (this.start === undefined)
      return undefined
    const from = Math.max(0, this.start * FRAME - PAD)
    const to = Math.min(this.length, (this.last! + 1) * FRAME + PAD)
    const enough = this.loud * FRAME >= MIN_SPEECH * SAMPLE_RATE && this.strong >= STRONG_FRAMES
    this.doneTo = toEnd ? this.levels.length : this.last! + 1
    this.start = undefined
    this.last = undefined
    this.loud = 0
    this.strong = 0
    this.peak = 0
    return enough ? this.samples.slice(from, to) : undefined
  }

  /** The sentence so far. */
  current(): Float32Array | undefined {
    return this.start === undefined ? undefined : this.samples.slice(Math.max(0, this.start * FRAME - PAD), this.length)
  }

  all(): Float32Array {
    return this.samples.slice(0, this.length)
  }
}
