/**
 * The screen gets darker or lighter. The port of the two sources of `watch/screen.lua` that need no private
 * interface: the light or dark appearance, and an unlock after which she says nothing. The brightness of the
 * built-in screen stays with Hammerspoon.
 */
import type { WatchContext, Watcher } from '../context'

export const AFTER_UNLOCK_SECONDS = 2

export function createScreen(ctx: WatchContext): Watcher {
  const act = (dark: boolean): void => {
    if (ctx.config().screen)
      ctx.act(dark ? 'dim' : 'bright', dark ? 'screenDim' : 'screenBright')
  }
  return {
    sense(fact) {
      if (fact.kind === 'theme')
        act(fact.dark)
    },
    unlockedQuiet() {
      ctx.time.after(AFTER_UNLOCK_SECONDS, () => act(false))
    },
  }
}
