import type { Size } from './geometry'

/**
 * How sharp the canvas is: the canvas pixels for each CSS pixel. It follows the screen of the window,
 * which changes when the window goes to another screen or the scale of the screen changes.
 */

/**
 * The canvas is drawn finer than the screen, and the page scales it down. The texture is much larger than she
 * is on the screen, and one sample for each pixel loses the thin strands and the lace.
 */
const superSampling = 2
/** A higher resolution costs more memory and power, and is not seen on a body of this size. */
const maxResolution = 4

export function canvasResolution(devicePixelRatio: number): number {
  return Math.min(maxResolution, (devicePixelRatio || 1) * superSampling)
}

/** The part of the Pixi renderer that a new resolution needs. */
export interface ResizableRenderer {
  resolution: number
  resize: (width: number, height: number) => void
}

/**
 * Gives the renderer a new resolution. `resize` then makes the backing size of the canvas again and, with
 * `autoDensity`, keeps its CSS size. It returns `false`, and leaves the canvas, when the value is the same.
 */
export function applyResolution(renderer: ResizableRenderer, resolution: number, size: Size): boolean {
  if (renderer.resolution === resolution)
    return false
  renderer.resolution = resolution
  renderer.resize(size.width, size.height)
  return true
}

/** The part of a `MediaQueryList` that the watcher needs. */
export interface ResolutionQuery {
  addEventListener: (type: 'change', listener: () => void) => void
  removeEventListener: (type: 'change', listener: () => void) => void
}

export interface ResolutionSource {
  /** `window.devicePixelRatio` as it is now. */
  devicePixelRatio: () => number
  matchMedia: (query: string) => ResolutionQuery
}

export interface ResolutionWatch {
  /** Reads the ratio again, in case the query did not tell about a change. */
  check: () => void
  dispose: () => void
}

/**
 * Calls `onResolution` when the ratio of the screen changes. It also calls it once at the start, because
 * the ratio can change while the scene loads. A query matches one ratio only, so each change makes a new one.
 */
export function watchResolution(source: ResolutionSource, onResolution: (resolution: number) => void): ResolutionWatch {
  let ratio: number | undefined
  let query: ResolutionQuery | undefined
  let disposed = false

  const check = (): void => {
    if (disposed)
      return
    const next = source.devicePixelRatio()
    if (next === ratio)
      return
    ratio = next
    query?.removeEventListener('change', check)
    query = source.matchMedia(`(resolution: ${next}dppx)`)
    query.addEventListener('change', check)
    onResolution(canvasResolution(next))
  }
  check()

  return {
    check,
    dispose() {
      disposed = true
      query?.removeEventListener('change', check)
      query = undefined
    },
  }
}
