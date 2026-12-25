/** How long the page of a hidden window gets before its frames are counted. */
export const FRAMES_SETTLE_MS = 1500
/** How long the frames are counted. */
export const FRAMES_COUNT_MS = 500

/**
 * Counts, in the page of the official character window, the animation frames that come in a short time.
 *
 * A window that the extension hid can keep a page that still takes itself for visible (AIRI 0.16.2 on macOS). Such
 * a page goes on drawing at the rate of the screen. A page that knows that it is hidden gets no frame, or about one
 * a second. The function waits `settleMs` first, then counts for `countMs`. It ends on a timer and not on a frame,
 * because a hidden page may never call one. It draws nothing and changes nothing.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 * Only a number leaves the page.
 */
export function countAnimationFrames(settleMs: number, countMs: number): Promise<number> {
  const scope = globalThis as typeof globalThis & {
    requestAnimationFrame: (callback: () => void) => number
    cancelAnimationFrame: (handle: number) => void
  }
  return new Promise((resolve) => {
    setTimeout(() => {
      let frames = 0
      let handle = scope.requestAnimationFrame(function next() {
        frames += 1
        handle = scope.requestAnimationFrame(next)
      })
      setTimeout(() => {
        scope.cancelAnimationFrame(handle)
        resolve(frames)
      }, countMs)
    }, settleMs)
  })
}
