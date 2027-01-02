import type { Clock, TimerHandle } from './ports'
import { MAX_STEP_SCALE, MIN_STEP_SCALE } from './own-menu'

/** What one line of a mouse wheel changes. A slow notch may tell less than a line, and counts as one. */
const LINE_STEP = 0.04
const MAX_LINES = 3
/** What one point of a trackpad changes: 100 points of travel are 0.2 times. */
const POINT_STEP = 0.002
const MAX_POINTS = 60
/** The window takes a new size at most this often, in milliseconds. */
const APPLY_INTERVAL_MS = 33
/** This long without a scroll, the change is over. */
export const SCROLL_END_MS = 500

/**
 * The size after one scroll, in the range of the menu bar. A size that is outside it already, as the slider of
 * the settings can make it, is not pulled back by a scroll: it only does not go farther out. Nothing goes
 * above `max`, the largest that her display has room for.
 */
export function scrollScale(scale: number, delta: number, precise: boolean, max = Number.POSITIVE_INFINITY): number {
  if (!Number.isFinite(delta) || delta === 0)
    return scale
  const change = precise
    ? Math.max(-MAX_POINTS, Math.min(MAX_POINTS, delta)) * POINT_STEP
    : Math.sign(delta) * Math.max(1, Math.min(MAX_LINES, Math.abs(delta))) * LINE_STEP
  const next = Math.max(Math.min(MIN_STEP_SCALE, scale), Math.min(max, Math.max(MAX_STEP_SCALE, scale), scale + change))
  return Math.round(next * 1000) / 1000
}

export interface ScrollSizeOptions {
  clock: Clock
  scale: () => number
  /** The largest size that her display has room for. */
  max?: () => number
  /** Gives the window a new size. It is `false` when she cannot be resized now. */
  apply: (scale: number) => boolean
  /** A run of scrolls begins. */
  begin: () => void
  /** The run is over. `changed`: her size is another one than at its beginning. */
  end: (changed: boolean) => void
}

/** Turns the scrolls on her into sizes: one run of scrolls is one change of the size. */
export class ScrollSize {
  private active = false
  private from = 1
  private pending: number | undefined
  private appliedAt = Number.NEGATIVE_INFINITY
  private applyTimer: TimerHandle | undefined
  private endTimer: TimerHandle | undefined

  constructor(private readonly options: ScrollSizeOptions) {}

  scroll(delta: number, precise: boolean): void {
    const { clock } = this.options
    if (!this.active) {
      this.active = true
      this.options.begin()
      this.from = this.options.scale()
    }
    const now = this.pending ?? this.options.scale()
    const next = scrollScale(now, delta, precise, this.options.max?.())
    if (next !== now) {
      this.pending = next
      const wait = this.appliedAt + APPLY_INTERVAL_MS - clock.now()
      if (wait <= 0)
        this.flush()
      else
        this.applyTimer ??= clock.setTimeout(() => this.flush(), wait)
    }
    if (this.endTimer !== undefined)
      clock.clearTimeout(this.endTimer)
    this.endTimer = clock.setTimeout(() => this.finish(), SCROLL_END_MS)
  }

  /** Ends the run now: what waits is taken. */
  finish(): void {
    if (!this.active)
      return
    this.flush()
    this.stop()
    this.options.end(this.options.scale() !== this.from)
  }

  /** Forgets the run, as when the size is chosen elsewhere. */
  cancel(): void {
    if (!this.active)
      return
    this.stop()
    this.options.end(false)
  }

  /** Stops the timers, with nothing told. */
  stop(): void {
    this.active = false
    this.pending = undefined
    this.clear()
    if (this.endTimer !== undefined)
      this.options.clock.clearTimeout(this.endTimer)
    this.endTimer = undefined
  }

  private clear(): void {
    if (this.applyTimer !== undefined)
      this.options.clock.clearTimeout(this.applyTimer)
    this.applyTimer = undefined
  }

  private flush(): void {
    this.clear()
    const next = this.pending
    this.pending = undefined
    if (next !== undefined && this.options.apply(next))
      this.appliedAt = this.options.clock.now()
  }
}
