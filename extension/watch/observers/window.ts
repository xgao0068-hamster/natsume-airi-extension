/**
 * The windows. There is nothing to watch here: where she stands and goes is the body of the extension. The
 * item only tells Hammerspoon to stop the timers and taps of `watch/window.lua`, which do nothing while the
 * extension is the body.
 */
import type { Watcher } from '../context'

export function createWindow(): Watcher {
  return {}
}
