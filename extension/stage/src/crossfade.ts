/**
 * The change from one model of her to another: a direction or a pose.
 *
 * At most two models are on the screen. The one below is solid from the first frame to the last, and the new
 * one fades in over it. So the desktop never shows through where the old one covered it. It does not touch
 * Pixi, so a test can run it. The scene gives it the fade filter and puts the new model on top.
 */

import type { MotionState } from './pose-motion'

import { crossfadeAlpha } from './multi-angle'

/** The longest a change takes while she is thrown, in the air, caught, or lands, in milliseconds. */
export const QUICK_CROSSFADE_MS = 60
/** After such a message of the body, a change still counts as one of the throw for this long. */
export const THROW_SWITCH_MS = 250

/** Whether the change from one motion state to the next belongs to a throw. */
export function isThrowSwitch(from: MotionState, to: MotionState): boolean {
  return from === 'air' || to === 'air' || to === 'landing'
}

/** How long a change takes: the usual time of the art, or less in a throw. */
export function crossfadeDuration(usualMs: number, quick: boolean): number {
  return quick ? Math.min(usualMs, QUICK_CROSSFADE_MS) : usualMs
}

/** What the change needs of a model. */
export interface FadeLayer {
  visible: boolean
  filters: unknown
  deltaTime: number
}

/** The one filter that fades the model on top. */
export interface FadeFilter {
  opacity: number
  /** The pixels of the filter for each CSS pixel. */
  resolution: number
  destroy: () => void
}

interface Running<Layer> {
  below: Layer
  top: Layer
  fromOpacity: number
  elapsedMs: number
  durationMs: number
}

export class Crossfader<Layer extends FadeLayer> {
  private running: Running<Layer> | undefined

  constructor(private readonly filter: FadeFilter) {}

  get fading(): boolean {
    return this.running !== undefined
  }

  /** The two models of the change that runs: the solid one below, and the one that fades in on it. */
  get layers(): { below: Layer, top: Layer } | undefined {
    return this.running
  }

  /**
   * Starts to show `incoming`. `visible` are the models on the screen now. `resolution` is the one of the
   * canvas: a filter with a lower one would blur her.
   */
  start(incoming: Layer, visible: readonly Layer[], durationMs: number, resolution: number): void {
    const running = this.running
    if (running?.top === incoming)
      return

    let below = visible.findLast(layer => layer !== incoming)
    let fromOpacity = 0
    if (running) {
      const opacity = this.filter.opacity
      if (incoming === running.below) {
        // Back to the one before. The two change places, and the picture stays the same where both cover it.
        below = running.top
        fromOpacity = 1 - opacity
      }
      else {
        // A third one. The one of the two that shows more stays below it.
        below = opacity >= 0.5 ? running.top : running.below
      }
    }

    for (const layer of visible) {
      if (layer !== below && layer !== incoming)
        this.hide(layer)
    }
    // A hidden model did not update. Its first frame must not run the time that passed meanwhile.
    if (!incoming.visible)
      incoming.deltaTime = 0
    incoming.visible = true
    if (!below) {
      incoming.filters = null
      this.running = undefined
      return
    }
    below.visible = true
    below.filters = null
    this.filter.opacity = fromOpacity
    this.filter.resolution = resolution
    incoming.filters = [this.filter]
    this.running = { below, top: incoming, fromOpacity, elapsedMs: 0, durationMs }
    if (durationMs <= 0)
      this.finish()
  }

  /** One frame. It returns `true` when the change ended in it. */
  step(deltaMs: number): boolean {
    const running = this.running
    if (!running)
      return false
    running.elapsedMs += deltaMs
    const progress = crossfadeAlpha(running.elapsedMs, running.durationMs)
    this.filter.opacity = running.fromOpacity + (1 - running.fromOpacity) * progress
    if (progress < 1)
      return false
    this.finish()
    return true
  }

  /** The canvas got another resolution. */
  setResolution(resolution: number): void {
    this.filter.resolution = resolution
  }

  dispose(): void {
    if (this.running)
      this.running.top.filters = null
    this.running = undefined
    this.filter.destroy()
  }

  private finish(): void {
    const running = this.running
    if (!running)
      return
    this.running = undefined
    running.top.filters = null
    this.hide(running.below)
  }

  private hide(layer: Layer): void {
    layer.visible = false
    layer.filters = null
  }
}
